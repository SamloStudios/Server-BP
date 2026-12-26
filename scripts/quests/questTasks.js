import { TZ_OFFSET_HOURS } from "./questConfig.js";

// =====================================================================
// TASK TYPES + FILTERS
// A task type only says WHICH signal it listens to (or which poller feeds it).
// Everything about "what exactly counts" is a generic filter on the node:
//   target : { type, nameTag, tag, family, at:{x,y,z} }   what was hit / broken / placed / killed
//   hold   : { item, none }                                item in the main hand ("with a specific item")
//   area   : { x1,x2,z1,z2,y1?,y2? } | { x,y,z,radius }    where it happened
//   dimension : "overworld" | [..]
//   pool   : (collect_point / use_point) group of registered points. collect_point counts each point ONCE per player.
// Un tipo de tarea solo dice a que senal escucha. Lo demas son filtros genericos.
// =====================================================================

export const TASK_TYPES = {
    break_block:     { trigger: "block.break" },
    place_block:     { trigger: "block.place" },
    interact_block:  { trigger: "block.interact", validate: n => (!n.target || !(n.target.type || n.target.at)) ? ["interact_block needs target.type or target.at"] : [] },
    interact_entity: { trigger: "entity.interact" },
    feed:            { trigger: "entity.interact", alias: "interact_entity", validate: n => (!n.hold || !n.hold.item) ? ["feed needs hold.item (the food)"] : [] },
    kill:            { trigger: "entity.kill" },
    hunt:            { trigger: "entity.kill", alias: "kill" },
    talk:            { trigger: "npc.talk", validate: n => [...(typeof n.npc !== "string" ? ["talk needs npc"] : []), ...(n.lines !== undefined && !(Array.isArray(n.lines) && n.lines.every(l => typeof l === "string")) ? ["talk: 'lines' must be an array of strings"] : [])] },
    deliver:         { trigger: "npc.deliver", validate: n => [
        ...(typeof n.npc !== "string" ? ["deliver needs npc"] : []),
        ...(!n.target || !n.target.type ? ["deliver needs target.type (the item)"] : []),
    ] },
    // Registered world points (questWand / pointRegistry). Nothing is consumed; credit is per player.
    collect_point:   { trigger: "point.use", validate: n => [...pointPool(n), ...(n.item !== undefined && !Array.isArray(n.item) ? ["collect_point: 'item' must be an array [{v, c}]"] : [])] },
    use_point:       { trigger: "point.use", validate: n => pointPool(n) },
    custom:          { trigger: "custom", validate: n => typeof n.name !== "string" ? ["custom needs name"] : [] },
    gather:          { poll: "gather", validate: n => (!n.target || !n.target.type) ? ["gather needs target.type (the item)"] : [] },
    explore:         { poll: "zone", validate: n => validateArea(n.area) },
    event:           { instant: true }, // completes by itself as soon as it becomes active
};

const pointPool = (n) => typeof n.pool !== "string" ? [`${n.type} needs 'pool' (the group of registered points)`] : [];

export function validateArea(a) {
    if (!a || typeof a !== "object") return ["explore needs area"];
    const nums = (...keys) => keys.every(k => typeof a[k] === "number");
    if (nums("x", "z", "radius")) return [];
    if (nums("x1", "x2", "z1", "z2")) return [];
    return ["area must be {x1,x2,z1,z2,[y1,y2]} or {x,[y],z,radius}"];
}

// ---------------------------------------------------------------------
// Matching helpers
// ---------------------------------------------------------------------

/** "minecraft:*_ore" style match. pattern may be a string or an array (any). */
export function globMatch(pattern, value) {
    if (value === undefined || value === null) return false;
    if (Array.isArray(pattern)) return pattern.some(p => globMatch(p, value));
    if (typeof pattern !== "string") return false;
    if (!pattern.includes("*")) return pattern === value;
    const re = new RegExp("^" + pattern.split("*").map(s => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*") + "$");
    return re.test(value);
}

function normDim(d) {
    if (!d) return d;
    return d.includes(":") ? d : `minecraft:${d}`;
}

export function inArea(area, loc) {
    if (!area || !loc) return false;
    if (typeof area.radius === "number") {
        const dy = typeof area.y === "number" ? loc.y - area.y : 0;
        return Math.hypot(loc.x - area.x, dy, loc.z - area.z) <= area.radius;
    }
    const inX = loc.x >= Math.min(area.x1, area.x2) && loc.x <= Math.max(area.x1, area.x2) + 1;
    const inZ = loc.z >= Math.min(area.z1, area.z2) && loc.z <= Math.max(area.z1, area.z2) + 1;
    const inY = typeof area.y1 !== "number" || (loc.y >= Math.min(area.y1, area.y2 ?? area.y1) && loc.y <= Math.max(area.y1, area.y2 ?? area.y1) + 1);
    return inX && inZ && inY;
}

function hasFamily(entity, family) {
    try { return !!entity.getComponent("minecraft:type_family")?.hasTypeFamily(family); } catch (e) { return false; }
}

/**
 * Does this signal satisfy the node's filters?
 * data = { type, nameTag, tags[], entity?, location?, dimension?, held?, name?, npc? }
 */
export function matchesFilters(node, data) {
    if (node.dimension && !globMatch(Array.isArray(node.dimension) ? node.dimension.map(normDim) : normDim(node.dimension), data.dimension)) return false;

    const t = node.target;
    if (t) {
        if (t.type !== undefined && !globMatch(t.type, data.type)) return false;
        if (t.nameTag !== undefined && t.nameTag !== data.nameTag) return false;
        if (t.tag !== undefined && !(data.tags ?? []).includes(t.tag)) return false;
        if (t.family !== undefined && !(data.entity && hasFamily(data.entity, t.family))) return false;
        if (t.at !== undefined) {
            const l = data.location;
            if (!l || Math.floor(l.x) !== t.at.x || Math.floor(l.y) !== t.at.y || Math.floor(l.z) !== t.at.z) return false;
        }
    }

    const h = node.hold;
    if (h) {
        if (h.none && data.held) return false;
        if (h.item !== undefined && !globMatch(h.item, data.held)) return false;
    }

    if (node.area && !inArea(node.area, data.location)) return false;
    if (node.type === "talk" || node.type === "deliver") { if (node.npc !== data.npc) return false; }
    if (node.type === "custom" && node.name !== data.name) return false;
    if ((node.type === "collect_point" || node.type === "use_point") && !globMatch(node.pool, data.pool)) return false;
    return true;
}

// ---------------------------------------------------------------------
// Inventory helpers (gather / deliver)
// ---------------------------------------------------------------------

function slots(player) {
    const container = player.getComponent("minecraft:inventory")?.container;
    return container ? { container, size: container.size } : undefined;
}

/** How many items matching `pattern` the player carries. */
export function countItems(player, pattern) {
    const inv = slots(player);
    if (!inv) return 0;
    let total = 0;
    for (let i = 0; i < inv.size; i++) {
        const item = inv.container.getItem(i);
        if (item && globMatch(pattern, item.typeId)) total += item.amount;
    }
    return total;
}

/** Remove `count` matching items. Returns false (and removes nothing) if the player doesn't have them. */
export function consumeItems(player, pattern, count) {
    if (countItems(player, pattern) < count) return false;
    const inv = slots(player);
    let left = count;
    for (let i = 0; i < inv.size && left > 0; i++) {
        const item = inv.container.getItem(i);
        if (!item || !globMatch(pattern, item.typeId)) continue;
        if (item.amount <= left) {
            left -= item.amount;
            inv.container.setItem(i, undefined);
        } else {
            item.amount -= left;
            inv.container.setItem(i, item);
            left = 0;
        }
    }
    return true;
}

// ---------------------------------------------------------------------
// Pollers: return the ABSOLUTE progress of the task right now
// ---------------------------------------------------------------------
export function pollTask(node, player) {
    if (node.type === "gather") return Math.min(countItems(player, node.target.type), node.count ?? 1);
    if (node.type === "explore") {
        const dim = node.dimension ? globMatch(Array.isArray(node.dimension) ? node.dimension.map(normDim) : normDim(node.dimension), player.dimension.id) : true;
        return dim && inArea(node.area, player.location) ? 1 : 0;
    }
    return 0;
}

export function taskTrigger(type) {
    return TASK_TYPES[type]?.trigger;
}

/** Parse "2026-12-01T00:00-06:00" or without offset (then the server timezone). */
export function parseDate(str) {
    if (typeof str !== "string") return NaN;
    if (/[zZ]|[+-]\d\d:?\d\d$/.test(str)) return Date.parse(str);
    const m = str.match(/^(\d{4})-(\d\d)-(\d\d)(?:[T ](\d\d):(\d\d)(?::(\d\d))?)?$/);
    if (!m) return NaN;
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)) - TZ_OFFSET_HOURS * 3600000;
}
