import { system, world } from "@minecraft/server";
import { Claim, ClaimManagerError } from "./claim.js";
import { MAX_BLOCK_BYTES, DB_KEY_PREFIX, TYPE_PRIORITY, SERVER_OWNER } from "./claimConfig.js";
import { adjustClaimCount } from "./claimEconomy.js";

// ---------------------------------------------------------------------
// Shared state. There is ONE manager for the whole pack (singleton):
// `new ClaimManager()` always returns that same instance, so every file
// sees the same cache. (Before, each file had its own counters and could
// overwrite claimData blocks.)
// Estado compartido. Hay UN solo manager (singleton).
// ---------------------------------------------------------------------
let instance = null;
let claim_data = [];     // cache of raw claim objects / cache de claims crudos
let written = [];        // last string written to each claimData:N / ultimo string escrito
let ready = false;
let loadFailed = false;  // if a block could not be parsed we NEVER write, to avoid data loss
let lastId = 0;

/** UTF-8 byte length (dynamic property limit is in BYTES, and "§" takes 2). */
function byteLength(str) {
    let bytes = 0;
    for (let i = 0; i < str.length; i++) {
        const c = str.charCodeAt(i);
        if (c < 0x80) bytes += 1;
        else if (c < 0x800) bytes += 2;
        else if (c >= 0xD800 && c <= 0xDBFF) { bytes += 4; i++; }
        else bytes += 3;
    }
    return bytes;
}

function serialize(raw) {
    const { data_block, ...rest } = raw; // data_block is only informational
    return JSON.stringify(rest);
}

function priorityOf(raw) {
    if (raw.parent !== undefined && raw.parent !== null) return 0; // subclaims win
    return TYPE_PRIORITY[raw.type] ?? 9;
}

function areaOf(raw) {
    const b = raw.bounds;
    return (b.xMax - b.xMin) * (b.zMax - b.zMin);
}

export class ClaimManager {
    constructor() {
        if (instance) return instance;
        instance = this;

        // World dynamic properties can't be read during early execution -> next tick.
        system.run(() => this.fetchClaimData());
        // Remove expired mission claims / quitar claims de mision caducados
        system.runInterval(() => this.removeExpired(), 20 * 30);
    }

    isReady() { return ready; }

    // =================================================================
    // CREATE / SAVE / DELETE
    // =================================================================

    nextId() {
        lastId = Math.max(Date.now(), lastId + 1);
        return lastId;
    }

    /**
     * Create a claim. p1/p2 are BLOCK positions (inclusive corners).
     * @param {string} ownerName
     * @param {{x:number,z:number}} p1
     * @param {{x:number,z:number}} p2
     * @param {string} dimensionId
     * @param {object} [options] { type, name, cost, permissions, parent, marker, expires }
     */
    createClaim(ownerName, p1, p2, dimensionId, options = {}) {
        if (!ready) throw new ClaimManagerError("Claim database not ready");

        const claim = new Claim(this);
        claim.setOwner(ownerName);
        claim.setDimension(dimensionId);
        claim.setType(options.type ?? "player");
        claim.setName(options.name ?? "");
        claim.setCost(options.cost ?? 0);
        if (options.permissions) claim.setPermissions(options.permissions);
        if (options.marker) claim.setMarker(options.marker);
        if (options.expires) claim.setExpires(options.expires);
        if (options.parent !== undefined) claim.getData().parent = options.parent;
        claim.getData().created = Date.now();

        claim.setBounds({
            xMin: Math.min(p1.x, p2.x),
            xMax: Math.max(p1.x, p2.x) + 1,
            zMin: Math.min(p1.z, p2.z),
            zMax: Math.max(p1.z, p2.z) + 1,
        });

        this.saveClaim(claim, false);

        if (claim.isSubclaim()) {
            const parentRaw = claim_data.find(c => c.id === claim.getParentId());
            if (parentRaw && !parentRaw.subclaims.includes(claim.getId())) parentRaw.subclaims.push(claim.getId());
        } else if (claim.getType() === "player" && ownerName !== SERVER_OWNER) {
            adjustClaimCount(ownerName, 1);
        }

        this.persist();
        return claim;
    }

    /** Save (insert or update) a claim. */
    saveClaim(claim, persistNow = true) {
        if (!ready) return false;

        if (!claim.getId()) claim.setId(this.nextId());

        const snapshot = JSON.parse(JSON.stringify(claim.getData()));
        const idx = claim_data.findIndex(c => c.id === snapshot.id);
        if (idx !== -1) {
            // `subclaims` is managed only by createClaim/deleteClaim: a stale Claim object
            // must never overwrite it. / Solo el manager modifica `subclaims`.
            snapshot.subclaims = claim_data[idx].subclaims;
            claim_data[idx] = snapshot;
        }
        else claim_data.push(snapshot);

        if (persistNow) this.persist();
        return true;
    }

    /**
     * Delete a claim and all its subclaims.
     * @returns {Claim[]} the removed claims (first is the requested one)
     */
    deleteClaim(claimId) {
        if (!ready) return [];

        const target = claim_data.find(c => c.id === claimId);
        if (!target) {
            console.warn(`Claim ${claimId} not found`);
            return [];
        }

        // Collect target + all descendants
        const ids = new Set([claimId]);
        const queue = [target];
        while (queue.length) {
            const cur = queue.pop();
            for (const subId of cur.subclaims ?? []) {
                if (ids.has(subId)) continue;
                ids.add(subId);
                const sub = claim_data.find(c => c.id === subId);
                if (sub) queue.push(sub);
            }
        }

        const removed = claim_data.filter(c => ids.has(c.id));
        claim_data = claim_data.filter(c => !ids.has(c.id));

        // Detach from parent
        if (target.parent !== undefined && target.parent !== null) {
            const parent = claim_data.find(c => c.id === target.parent);
            if (parent) parent.subclaims = parent.subclaims.filter(id => id !== claimId);
        } else if (target.type === "player" && target.owner !== SERVER_OWNER) {
            adjustClaimCount(target.owner, -1);
        }

        this.persist();
        return removed.map(raw => new Claim(this).init(raw));
    }

    /**
     * Change the owner of a claim (sale / admin). Subclaims follow automatically because
     * they read the owner from their parent. Trusted lists are reset.
     */
    transferClaim(claim, newOwner) {
        const oldOwner = claim.getOwner();
        claim.setOwner(newOwner);
        claim.clearWhitelist();
        claim.setSale(false);
        this.saveClaim(claim, false);

        for (const sub of this.getSubclaims(claim.getId())) {
            sub.clearWhitelist();
            this.saveClaim(sub, false);
        }
        this.persist();

        if (claim.getType() === "player" && !claim.isSubclaim()) {
            if (oldOwner && oldOwner !== SERVER_OWNER) adjustClaimCount(oldOwner, -1);
            if (newOwner !== SERVER_OWNER) adjustClaimCount(newOwner, 1);
        }
    }

    // =================================================================
    // QUERIES
    // =================================================================

    /** Raw claims covering a block column. */
    _rawAt(bx, bz, dimensionId, markers) {
        const out = [];
        for (const c of claim_data) {
            if (c.dimension !== dimensionId) continue;
            if ((c.type === "marker") !== markers) continue;
            const b = c.bounds;
            if (bx >= b.xMin && bx < b.xMax && bz >= b.zMin && bz < b.zMax) out.push(c);
        }
        return out;
    }

    /** All non-marker claims at a location (markers only if options.includeMarkers). */
    getClaimsAtLocation(location, dimensionId, options = {}) {
        if (!dimensionId) throw new ClaimManagerError("You must specify the dimensionId");
        const bx = Math.floor(location.x), bz = Math.floor(location.z);
        let raws = this._rawAt(bx, bz, dimensionId, false);
        if (options.includeMarkers) raws = raws.concat(this._rawAt(bx, bz, dimensionId, true));
        return raws.map(raw => new Claim(this).init(raw));
    }

    /** The claim whose rules apply at a location (subclaim > mission > area > player). */
    getEffectiveClaim(location, dimensionId) {
        if (!dimensionId) throw new ClaimManagerError("You must specify the dimensionId");
        if (!ready || claim_data.length === 0) return undefined;
        const raws = this._rawAt(Math.floor(location.x), Math.floor(location.z), dimensionId, false);
        if (raws.length === 0) return undefined;
        raws.sort((a, b) => (priorityOf(a) - priorityOf(b)) || (areaOf(a) - areaOf(b)));
        return new Claim(this).init(raws[0]);
    }

    /** Markers at a location, smallest first. */
    getMarkersAtLocation(location, dimensionId) {
        if (!ready) return [];
        const raws = this._rawAt(Math.floor(location.x), Math.floor(location.z), dimensionId, true);
        raws.sort((a, b) => areaOf(a) - areaOf(b));
        return raws.map(raw => new Claim(this).init(raw));
    }

    /**
     * Claims overlapping the rectangle between two BLOCK corners (inclusive).
     * @param {object} [options] { includeMarkers, excludeSubclaims, ignoreIds }
     */
    getClaimsInArea(p1, p2, dimensionId, options = {}) {
        if (!p1 || !p2 || !dimensionId) throw new ClaimManagerError("Unable to pinpoint claims");
        const { includeMarkers = false, excludeSubclaims = false, ignoreIds = [] } = options;

        const a = {
            xMin: Math.floor(Math.min(p1.x, p2.x)),
            xMax: Math.floor(Math.max(p1.x, p2.x)) + 1,
            zMin: Math.floor(Math.min(p1.z, p2.z)),
            zMax: Math.floor(Math.max(p1.z, p2.z)) + 1,
        };

        const hits = claim_data.filter(c => {
            if (c.dimension !== dimensionId) return false;
            if (c.type === "marker" && !includeMarkers) return false;
            if (excludeSubclaims && c.parent !== undefined && c.parent !== null) return false;
            if (ignoreIds.includes(c.id)) return false;
            const b = c.bounds;
            return a.xMin < b.xMax && a.xMax > b.xMin && a.zMin < b.zMax && a.zMax > b.zMin;
        });
        return hits.map(raw => new Claim(this).init(raw));
    }

    getClaimById(id) {
        const raw = claim_data.find(c => c.id === id);
        return raw ? new Claim(this).init(raw) : undefined;
    }

    getSubclaims(parentId) {
        return claim_data
            .filter(c => c.parent === parentId)
            .map(raw => new Claim(this).init(raw));
    }

    /** Claims owned by a player (case-insensitive). */
    getClaimsOfOwner(ownerName, options = {}) {
        const { type, topLevelOnly = false } = options;
        const lower = ownerName.toLowerCase();
        return claim_data
            .filter(c => {
                const isSub = c.parent !== undefined && c.parent !== null;
                if (topLevelOnly && isSub) return false;
                if (type && c.type !== type) return false;
                return (c.owner ?? "").toLowerCase() === lower;
            })
            .map(raw => new Claim(this).init(raw));
    }

    getAll() { return claim_data.map(raw => new Claim(this).init(raw)); }
    getCount() { return claim_data.length; }
    hasClaims() { return claim_data.length > 0; }

    /** Mission claims can expire. Called every 30s. */
    removeExpired() {
        if (!ready) return;
        const now = Date.now();
        const expired = claim_data.filter(c => c.expires > 0 && now >= c.expires);
        for (const raw of expired) {
            if (claim_data.some(c => c.id === raw.id)) {
                this.deleteClaim(raw.id);
                console.warn(`Claim ${raw.id} (${raw.name}) expired and was removed.`);
            }
        }
    }

    // =================================================================
    // PERSISTENCE (claimData:N keys, format unchanged: array of claims)
    // =================================================================

    fetchClaimData() {
        claim_data = [];
        written = [];
        loadFailed = false;

        let index = 0;
        while (true) {
            const raw = world.getDynamicProperty(`${DB_KEY_PREFIX}${index}`);
            if (raw === undefined) break;
            written.push(raw);

            try {
                const arr = JSON.parse(raw);
                for (const c of arr) {
                    c.data_block = index;
                    if (typeof c.id === "number") lastId = Math.max(lastId, c.id);
                    claim_data.push(c);
                }
            } catch (e) {
                // Never overwrite something we could not read.
                loadFailed = true;
                console.warn(`§c[Claims] Could not parse ${DB_KEY_PREFIX}${index}: ${e}. Writing is DISABLED to protect data.`);
            }
            index++;
        }

        ready = true;
        console.warn(`§a[Claims] Loaded ${claim_data.length} claims from ${index} data blocks.`);
    }

    /**
     * Pack the cache into blocks that never exceed MAX_BLOCK_BYTES and write only the
     * blocks that changed. Old trailing blocks are removed AFTER the new ones are written.
     */
    persist() {
        if (!ready) return false;
        if (loadFailed) {
            console.warn("§c[Claims] Not saving: database failed to load. Fix claimData first.");
            return false;
        }

        // 1. Pack
        const blocks = [];
        let current = [];
        let bytes = 2; // []
        for (const raw of claim_data) {
            const str = serialize(raw);
            const size = byteLength(str) + 1; // + comma
            if (current.length > 0 && bytes + size > MAX_BLOCK_BYTES) {
                blocks.push(current);
                current = [];
                bytes = 2;
            }
            current.push(str);
            bytes += size;
        }
        if (current.length > 0) blocks.push(current);
        const strings = blocks.map(b => `[${b.join(",")}]`);

        // 2. Write changed blocks
        for (let i = 0; i < strings.length; i++) {
            if (written[i] !== strings[i]) {
                world.setDynamicProperty(`${DB_KEY_PREFIX}${i}`, strings[i]);
                written[i] = strings[i];
            }
        }

        // 3. Remove leftovers
        for (let i = strings.length; i < written.length; i++) {
            world.setDynamicProperty(`${DB_KEY_PREFIX}${i}`, undefined);
        }
        written.length = strings.length;
        return true;
    }
}

/** The shared manager. Import this instead of creating new ones. */
export const claimManager = new ClaimManager();
