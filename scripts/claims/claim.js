import {
    DEFAULT_PERMISSIONS, DEFAULT_TRUSTED_PERMISSIONS, TRUSTED_PERMISSION_KEYS, MAX_TRUSTED, SERVER_OWNER
} from "./claimConfig.js";

export class ClaimManagerError extends Error {
    constructor(message) {
        super(message);
    }
}

/**
 * A claim. Wraps the raw JSON object that is stored in the world dynamic properties.
 * Un claim. Envuelve el objeto JSON crudo guardado en las dynamic properties del mundo.
 *
 * Bounds convention (unchanged from the old version / igual que antes):
 *   xMin, zMin are INCLUSIVE; xMax, zMax are EXCLUSIVE (already +1).
 *   A block (bx, bz) is inside when xMin <= bx < xMax and zMin <= bz < zMax.
 *
 * Types: marker | mission | area | player. A claim with `parent` set is a SUBCLAIM
 * and follows its parent's owner (so selling the parent moves the subclaims too).
 */
export class Claim {
    claimManager = undefined;
    data = Claim.defaults();

    static defaults() {
        return {
            data_block: undefined,   // legacy / informational only (no longer used for storage)
            id: undefined,
            owner: undefined,
            name: "",
            bounds: { xMin: 0, xMax: 0, zMin: 0, zMax: 0 },

            dimension: "minecraft:overworld",
            type: "player",
            cost: 0,                 // what was paid (used for refunds) / lo pagado (para reembolso)
            on_sale: false,
            sale_price: 0,
            permissions: { ...DEFAULT_PERMISSIONS },
            whitelist: [],           // trusted player names / nombres de jugadores de confianza
            whitelist_permissions: { ...DEFAULT_TRUSTED_PERMISSIONS },
            subclaims: [],           // ids of subclaims / ids de subclaims
            parent: undefined,       // id of parent claim if this is a subclaim
            marker: { color: "§f", enter_subtitle: "", leave_subtitle: "" }, // only for markers
            expires: 0,              // timestamp (ms) for mission claims, 0 = never
            created: 0,
        };
    }

    constructor(manager) {
        this.claimManager = manager;
    }

    /** Load raw data (deep-copied and normalized) / Carga datos crudos (copia profunda) */
    init(data) {
        const clean = JSON.parse(JSON.stringify(data));
        const base = Claim.defaults();
        this.data = { ...base, ...clean };

        // Normalize nested objects so old claims keep working
        this.data.permissions = { ...DEFAULT_PERMISSIONS, ...(clean.permissions ?? {}) };
        this.data.marker = { ...base.marker, ...(clean.marker ?? {}) };
        // Old versions stored `whitelist_permissions` as an array (unused) -> object
        const wp = clean.whitelist_permissions;
        this.data.whitelist_permissions = (wp && !Array.isArray(wp))
            ? { ...DEFAULT_TRUSTED_PERMISSIONS, ...wp }
            : { ...DEFAULT_TRUSTED_PERMISSIONS };
        if (!Array.isArray(this.data.whitelist)) this.data.whitelist = [];
        if (!Array.isArray(this.data.subclaims)) this.data.subclaims = [];
        return this;
    }

    getData() { return this.data; }
    setData(data) { this.data = data; }

    getDataBlock() { return this.data.data_block; }
    setDataBlock(number) { this.data.data_block = number; }

    save() {
        if (!this.claimManager) throw new ClaimManagerError("Manager no definido");
        this.claimManager.saveClaim(this);
    }

    delete() {
        if (!this.claimManager) throw new ClaimManagerError("Manager no definido");
        return this.claimManager.deleteClaim(this.data.id);
    }

    // --- Basic getters / setters ---

    getId() { return this.data.id; }
    setId(id) { this.data.id = id; }

    getName() { return this.data.name || ""; }
    setName(name) { this.data.name = String(name).slice(0, 40); }

    getType() { return this.data.type; }
    setType(type) { this.data.type = type; }

    isMarker() { return this.data.type === "marker"; }
    isSubclaim() { return this.data.parent !== undefined && this.data.parent !== null; }
    getParentId() { return this.data.parent; }
    getParent() { return this.isSubclaim() ? this.claimManager.getClaimById(this.data.parent) : undefined; }
    getSubclaimIds() { return this.data.subclaims; }

    /** Owner. Subclaims always follow the owner of their parent (sold claims keep working). */
    getOwner() {
        if (this.isSubclaim()) {
            const parent = this.getParent();
            if (parent) return parent.getOwner();
        }
        return this.data.owner;
    }
    setOwner(ownerName) { this.data.owner = ownerName; }
    isServerOwned() { return this.getOwner() === SERVER_OWNER; }

    getBounds() { return this.data.bounds; }
    setBounds({ xMin, xMax, zMin, zMax }) {
        this.data.bounds = {
            xMin: Math.floor(xMin),
            xMax: Math.floor(xMax),
            zMin: Math.floor(zMin),
            zMax: Math.floor(zMax),
        };
    }

    getArea() {
        const b = this.data.bounds;
        return (b.xMax - b.xMin) * (b.zMax - b.zMin);
    }

    getDimension() { return this.data.dimension; }
    setDimension(dimId) { this.data.dimension = dimId; }

    getCost() { return this.data.cost ?? 0; }
    setCost(n) { this.data.cost = Math.max(0, Math.floor(n)); }

    isOnSale() { return !!this.data.on_sale; }
    getSalePrice() { return this.data.sale_price ?? 0; }
    setSale(onSale, price = 0) {
        this.data.on_sale = !!onSale;
        this.data.sale_price = onSale ? Math.max(0, Math.floor(price)) : 0;
    }

    getExpires() { return this.data.expires ?? 0; }
    setExpires(ts) { this.data.expires = ts; }
    isExpired(now = Date.now()) { return this.data.expires > 0 && now >= this.data.expires; }

    getMarker() { return this.data.marker; }
    setMarker(obj) { this.data.marker = { ...this.data.marker, ...obj }; }

    // --- Geometry ---

    /** Is block column (x, z) inside? / Esta la columna (x,z) dentro? */
    containsPoint(x, z) {
        const b = this.data.bounds;
        const bx = Math.floor(x), bz = Math.floor(z);
        return bx >= b.xMin && bx < b.xMax && bz >= b.zMin && bz < b.zMax;
    }

    /** Is the whole other bounds object inside this claim? */
    containsBounds(o) {
        const b = this.data.bounds;
        return o.xMin >= b.xMin && o.xMax <= b.xMax && o.zMin >= b.zMin && o.zMax <= b.zMax;
    }

    // --- Permissions ---

    setPermission(key, value) {
        if (key in this.data.permissions) this.data.permissions[key] = !!value;
    }
    getPermission(key) {
        return this.data.permissions[key] ?? false;
    }
    setPermissions(obj) {
        for (const k of Object.keys(this.data.permissions)) {
            if (k in obj) this.data.permissions[k] = !!obj[k];
        }
    }

    getTrustedPermission(key) { return !!this.data.whitelist_permissions[key]; }
    setTrustedPermission(key, value) {
        if (TRUSTED_PERMISSION_KEYS.includes(key)) this.data.whitelist_permissions[key] = !!value;
    }

    // --- Whitelist (trusted players) ---

    addPlayer(playerName) {
        if (this.data.whitelist.length >= MAX_TRUSTED) return false;
        if (this.isWhitelisted(playerName)) return false;
        this.data.whitelist.push(playerName);
        return true;
    }
    removePlayer(playerName) {
        const lower = playerName.toLowerCase();
        const before = this.data.whitelist.length;
        this.data.whitelist = this.data.whitelist.filter(p => p.toLowerCase() !== lower);
        return this.data.whitelist.length !== before;
    }
    clearWhitelist() {
        this.data.whitelist = [];
        this.data.whitelist_permissions = { ...DEFAULT_TRUSTED_PERMISSIONS };
    }
    getWhitelist() { return this.data.whitelist; }

    /** Owner or trusted (case-insensitive) */
    isWhitelisted(playerName) {
        const lower = playerName.toLowerCase();
        return this.data.whitelist.some(p => p.toLowerCase() === lower) || this.isOwner(playerName);
    }
    isOwner(playerName) {
        const owner = this.getOwner();
        return !!owner && owner.toLowerCase() === playerName.toLowerCase();
    }

    /**
     * Role of a player in this claim.
     * @returns {"admin"|"owner"|"trusted"|"visitor"}
     */
    getRole(player) {
        if (player.hasTag("admin")) return "admin";
        if (this.isOwner(player.name)) return "owner";
        if (this.data.whitelist.some(p => p.toLowerCase() === player.name.toLowerCase())) return "trusted";
        return "visitor";
    }

    /** Can this player do `perm` in this claim? / Puede este jugador hacer `perm`? */
    isAllowed(player, perm) {
        const role = this.getRole(player);
        if (role === "admin" || role === "owner") return true;
        if (role === "trusted" && TRUSTED_PERMISSION_KEYS.includes(perm)) {
            return this.getTrustedPermission(perm) || this.getPermission(perm);
        }
        return this.getPermission(perm);
    }
}
