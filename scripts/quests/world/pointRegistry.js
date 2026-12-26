import { world } from "@minecraft/server";

// =====================================================================
// POINT REGISTRY - shared world content that quests refer to by id.
// Registry de puntos: contenido del mundo compartido; las misiones usan el id.
//
// A point is NEVER consumed. Each player's quest state remembers which points they used.
//   { id, pool, m, d, x, y, z, t?, st?, r?, n? }
//     id   : unique id ("gadgets_3", or a chosen name for locations such as "market_gate")
//     pool : group the quests ask for ("gadgets", "warp_fragments", "levers"...)
//     m    : mode  "break" = breaking the block gives credit (the break is cancelled, the block stays)
//                  "use"   = right-clicking the block gives credit (lever, door, button)
//                  "loc"   = a named location (position + rotation), used by actions: at: "market_gate"
//     d    : dimension id, x/y/z: block coordinates (or exact position for "loc")
//     t    : block type id, st: block states (rotation / facing) so it can be recreated
//     r    : { x: pitch, y: yaw } for "loc"
//
// Storage: world dynamic properties  quest:pts:n (chunk count)  and  quest:pts:0..n-1 (JSON arrays,
// each chunk below MAX_CHUNK characters). These keys are new; nothing existing is touched.
// =====================================================================

const COUNT_KEY = "quest:pts:n";
const CHUNK_KEY = (i) => `quest:pts:${i}`;
const MAX_CHUNK = 28000;

let points = [];            // all points
const byId = new Map();     // id -> point
const byPos = new Map();    // "dim|x|y|z" -> point
let loaded = false;

const posKey = (d, x, y, z) => `${d}|${Math.floor(x)}|${Math.floor(y)}|${Math.floor(z)}`;

function index() {
    byId.clear();
    byPos.clear();
    for (const p of points) {
        byId.set(p.id, p);
        if (p.m !== "loc") byPos.set(posKey(p.d, p.x, p.y, p.z), p);
    }
}

/** Lazy load: dynamic properties are only readable after the world has loaded. */
function ensureLoaded() {
    if (loaded) return;
    loaded = true;
    try {
        const n = world.getDynamicProperty(COUNT_KEY) ?? 0;
        const all = [];
        for (let i = 0; i < n; i++) {
            const raw = world.getDynamicProperty(CHUNK_KEY(i));
            if (typeof raw === "string") all.push(...JSON.parse(raw));
        }
        points = all;
    } catch (e) {
        // Never overwrite data we could not read
        console.warn(`§c[Quests] Could not read the point registry: ${e}. Registry is READ-ONLY until fixed.`);
        readOnly = true;
        points = [];
    }
    index();
}
let readOnly = false;

function save() {
    if (readOnly) return false;
    const chunks = [];
    let cur = [], size = 2;
    for (const p of points) {
        const len = JSON.stringify(p).length + 1;
        if (size + len > MAX_CHUNK && cur.length) { chunks.push(cur); cur = []; size = 2; }
        cur.push(p);
        size += len;
    }
    if (cur.length || chunks.length === 0) chunks.push(cur);

    const oldCount = world.getDynamicProperty(COUNT_KEY) ?? 0;
    chunks.forEach((c, i) => world.setDynamicProperty(CHUNK_KEY(i), JSON.stringify(c)));
    for (let i = chunks.length; i < oldCount; i++) world.setDynamicProperty(CHUNK_KEY(i), undefined);
    world.setDynamicProperty(COUNT_KEY, chunks.length);
    return true;
}

// ---------------------------------------------------------------------
// API
// ---------------------------------------------------------------------
export function getPoint(id) {
    ensureLoaded();
    return byId.get(id);
}

export function getPointAt(location, dimensionId) {
    ensureLoaded();
    if (byPos.size === 0) return undefined;
    return byPos.get(posKey(dimensionId, location.x, location.y, location.z));
}

export function listPoints({ pool, m } = {}) {
    ensureLoaded();
    return points.filter(p => (pool === undefined || p.pool === pool) && (m === undefined || p.m === m));
}

export function listPools() {
    ensureLoaded();
    const out = new Map();
    for (const p of points) out.set(p.pool, (out.get(p.pool) ?? 0) + 1);
    return out;
}

function nextId(pool) {
    let max = 0;
    for (const p of points) {
        if (p.pool !== pool) continue;
        const n = Number(p.id.slice(pool.length + 1));
        if (Number.isInteger(n) && p.id.startsWith(pool + "_")) max = Math.max(max, n);
    }
    return `${pool}_${max + 1}`;
}

/**
 * Register a point. For "loc" the `id` is the name you give it (replaced if it exists).
 * @returns {{ok:boolean, point?:object, message?:string}}
 */
export function addPoint(p) {
    ensureLoaded();
    if (readOnly) return { ok: false, message: "§cEl registro de puntos está en solo lectura (ver consola)." };
    if (!/^[a-z0-9_]+$/.test(p.pool ?? "")) return { ok: false, message: "§cEl grupo debe usar solo a-z, 0-9 y _." };
    if (points.length >= 2000) return { ok: false, message: "§cDemasiados puntos registrados (máx. 2000)." };

    if (p.m === "loc") {
        const id = p.pool; // for locations the "pool" field is the name
        const point = { id, pool: "locations", m: "loc", d: p.d, x: round(p.x), y: round(p.y), z: round(p.z), r: p.r };
        points = points.filter(q => q.id !== id);
        points.push(point);
        index();
        save();
        return { ok: true, point };
    }

    const existing = byPos.get(posKey(p.d, p.x, p.y, p.z));
    if (existing) return { ok: false, message: `§eEse bloque ya está registrado: §f${existing.id}§e (${existing.m}).` };
    const point = { id: nextId(p.pool), pool: p.pool, m: p.m, d: p.d, x: Math.floor(p.x), y: Math.floor(p.y), z: Math.floor(p.z), t: p.t };
    if (p.st && Object.keys(p.st).length) point.st = p.st;
    points.push(point);
    index();
    save();
    return { ok: true, point };
}

export function removePoint(id) {
    ensureLoaded();
    if (readOnly || !byId.has(id)) return false;
    points = points.filter(p => p.id !== id);
    index();
    save();
    return true;
}

const round = (n) => Math.round(n * 100) / 100;

/**
 * Turn `at` into a position. `at` is a point / location id, or { x, y, z, dimension? }.
 * Block points resolve to the block centre.
 * @returns {{x:number,y:number,z:number,dimension:string,rot?:{x:number,y:number}}}
 */
export function resolveLocation(at, fallbackDimension = "minecraft:overworld") {
    if (typeof at === "string") {
        const p = getPoint(at);
        if (!p) throw new Error(`unknown point/location '${at}'`);
        return p.m === "loc"
            ? { x: p.x, y: p.y, z: p.z, dimension: p.d, rot: p.r }
            : { x: p.x + 0.5, y: p.y, z: p.z + 0.5, dimension: p.d };
    }
    if (at && typeof at.x === "number" && typeof at.y === "number" && typeof at.z === "number") {
        const d = at.dimension ?? fallbackDimension;
        return { x: at.x, y: at.y, z: at.z, dimension: d.includes(":") ? d : `minecraft:${d}`, rot: at.rot };
    }
    throw new Error("'at' must be a point id or { x, y, z }");
}
