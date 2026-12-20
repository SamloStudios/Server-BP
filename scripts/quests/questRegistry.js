import { validateDefinition } from "./questSchema.js";

// =====================================================================
// QUEST REGISTRY - all quest templates (static from code, dynamic from storage later)
// =====================================================================

const quests = new Map(); // id -> definition

/**
 * Register a definition. Invalid definitions are refused and logged (never half-loaded).
 * @returns {{ok: boolean, errors: string[], warnings: string[]}}
 */
/** Shorthand: target: "minecraft:dirt" (or an array of them) -> target: { type: ... } */
function normalizeTargets(node) {
    if (!node || typeof node !== "object") return;
    if (typeof node.target === "string" || Array.isArray(node.target)) node.target = { type: node.target };
    for (const child of node.children ?? []) normalizeTargets(child);
}

export function registerQuest(def) {
    normalizeTargets(def?.root);
    const { errors, warnings } = validateDefinition(def);
    const id = def?.id ?? "?";
    if (errors.length > 0) {
        console.warn(`§c[Quests] '${id}' REFUSED:\n  - ${errors.join("\n  - ")}`);
        return { ok: false, errors, warnings };
    }
    if (warnings.length > 0) console.warn(`§e[Quests] '${id}' warnings:\n  - ${warnings.join("\n  - ")}`);
    if (quests.has(def.id)) console.warn(`§e[Quests] '${def.id}' was already registered: replaced.`);
    quests.set(def.id, def);
    return { ok: true, errors, warnings };
}

export function unregisterQuest(id) {
    return quests.delete(id);
}

export function getQuest(id) {
    return quests.get(id);
}

export function getAllQuests() {
    return [...quests.values()];
}
