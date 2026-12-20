import { TASK_TYPES, parseDate } from "./questTasks.js";
import { validateAction } from "./questActions.js";

// =====================================================================
// DEFINITION VALIDATOR + TREE HELPERS
// A quest definition is plain data (static in code, dynamic as JSON). Nothing runs unless
// it passes validateDefinition(): bad definitions are refused with readable errors.
// =====================================================================

const ID_RE = /^[a-z0-9_]+$/;
export const GROUP_TYPES = ["all", "sequence", "any"];
const KINDS = ["seasonal", "permanent", "dynamic"];
const REPEAT_MODES = ["once", "daily", "cooldown", "unlimited"];
const HOOKS = ["onStart", "onComplete", "onFail"];
const REWARD_KEYS = ["money", "xp", "item", "rep", "flag", "message"];

export function isGroup(node) {
    return GROUP_TYPES.includes(node.type);
}

/** Visit every node (parents first). */
export function walk(node, fn, parent = null, depth = 0) {
    fn(node, parent, depth);
    if (node.children) for (const child of node.children) walk(child, fn, node, depth + 1);
}

const indexCache = new WeakMap();
/** Map nodeId -> { node, parent, depth }. Cached per definition object. */
export function indexNodes(def) {
    let idx = indexCache.get(def);
    if (!idx) {
        idx = new Map();
        walk(def.root, (node, parent, depth) => idx.set(node.id, { node, parent, depth }));
        indexCache.set(def, idx);
    }
    return idx;
}

export function validateRewards(list, where, err) {
    if (list === undefined) return;
    if (!Array.isArray(list)) return err(`${where}: rewards must be an array`);
    list.forEach((r, i) => {
        if (!r || typeof r !== "object") return err(`${where}: rewards[${i}] must be an object`);
        for (const k of Object.keys(r)) if (!REWARD_KEYS.includes(k)) err(`${where}: rewards[${i}] unknown key '${k}'`);
        if (r.item !== undefined && !Array.isArray(r.item)) err(`${where}: rewards[${i}].item must be an array`);
    });
}

/**
 * @returns {{errors: string[], warnings: string[]}}
 */
export function validateDefinition(def) {
    const errors = [], warnings = [];
    const err = m => errors.push(m);
    const warn = m => warnings.push(m);

    if (!def || typeof def !== "object") return { errors: ["definition is not an object"], warnings };

    if (typeof def.id !== "string" || !ID_RE.test(def.id)) err("id must match [a-z0-9_]+");
    if (!Number.isInteger(def.v) || def.v < 1) err("v (version) must be an integer >= 1");
    if (typeof def.title !== "string" || !def.title) err("title is required");
    if (!KINDS.includes(def.kind)) err(`kind must be one of ${KINDS.join(", ")}`);
    if (def.scope !== undefined && def.scope !== "player") err("only scope 'player' is supported in this version");

    if (def.repeat) {
        if (!REPEAT_MODES.includes(def.repeat.mode)) err(`repeat.mode must be one of ${REPEAT_MODES.join(", ")}`);
        if (def.repeat.mode === "cooldown" && !(def.repeat.cooldownMin > 0)) err("repeat.cooldownMin must be > 0");
    }
    if (def.window) {
        const s = parseDate(def.window.start), e = parseDate(def.window.end);
        if (def.window.start !== undefined && isNaN(s)) err("window.start is not a valid date");
        if (def.window.end !== undefined && isNaN(e)) err("window.end is not a valid date");
        if (!isNaN(s) && !isNaN(e) && s >= e) err("window.start must be before window.end");
    }
    if (def.timeLimitMin !== undefined && !(def.timeLimitMin >= 0)) err("timeLimitMin must be >= 0");
    if (def.requires && typeof def.requires !== "object") err("requires must be an object");
    if (def.turnIn !== undefined && (typeof def.turnIn !== "object" || (def.turnIn.npc !== undefined && typeof def.turnIn.npc !== "string"))) err("turnIn must be { npc: 'id' }");
    if (def.giver !== undefined && (typeof def.giver !== "object" || typeof def.giver.npc !== "string")) err("giver must be { npc: 'id' }");
    validateRewards(def.rewards, "quest", err);
    for (const hook of ["onComplete", "onFail"]) {
        if (def[hook] === undefined) continue;
        if (!Array.isArray(def[hook])) { err(`${hook} must be an array of actions`); continue; }
        def[hook].forEach(a => validateAction(a).forEach(m => err(`quest.${hook}: ${m}`)));
    }

    if (!def.root || typeof def.root !== "object") {
        err("root node is required");
        return { errors, warnings };
    }
    if (!isGroup(def.root)) err("root must be a group node (all / sequence / any)");

    const seen = new Set();
    let leaves = 0;
    walk(def.root, (node) => {
        const where = `node '${node.id}'`;
        if (typeof node.id !== "string" || !ID_RE.test(node.id)) return err(`${where}: id must match [a-z0-9_]+`);
        if (seen.has(node.id)) err(`${where}: duplicate id (ids must be unique inside a quest)`);
        seen.add(node.id);

        for (const hook of HOOKS) {
            if (node[hook] === undefined) continue;
            if (!Array.isArray(node[hook])) { err(`${where}: ${hook} must be an array`); continue; }
            node[hook].forEach(a => validateAction(a).forEach(m => err(`${where}.${hook}: ${m}`)));
        }
        validateRewards(node.rewards, where, err);

        if (isGroup(node)) {
            if (!Array.isArray(node.children) || node.children.length === 0) return err(`${where}: group needs at least one child`);
            if (node.type === "any") {
                const need = node.need ?? 1;
                if (!Number.isInteger(need) || need < 1 || need > node.children.length) err(`${where}: any.need must be 1..${node.children.length}`);
            }
            return;
        }

        const type = TASK_TYPES[node.type];
        if (!type) return err(`${where}: unknown type '${node.type}' (available: ${[...GROUP_TYPES, ...Object.keys(TASK_TYPES)].join(", ")})`);
        if (node.children) err(`${where}: only groups can have children`);
        leaves++;
        if (node.count !== undefined && (!Number.isInteger(node.count) || node.count < 1)) err(`${where}: count must be an integer >= 1`);
        if (!type.instant && typeof node.text !== "string") warn(`${where}: has no 'text' (players will see a generic description)`);
        for (const m of type.validate?.(node) ?? []) err(`${where}: ${m}`);
    });

    if (leaves === 0) err("quest has no tasks");
    return { errors, warnings };
}
