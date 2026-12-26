import { world } from "@minecraft/server";

// =====================================================================
// WORLD FLAGS - small booleans shared by everyone ("boss_defeated", "market_open"...).
// Banderas del mundo. Stored in ONE world property (new key): quest:wf = ["flag", ...]
// =====================================================================

const KEY = "quest:wf";
const MAX_WORLD_FLAGS = 128;
let flags;

function load() {
    if (flags) return flags;
    try {
        const raw = world.getDynamicProperty(KEY);
        flags = new Set(raw ? JSON.parse(raw) : []);
    } catch (e) {
        console.warn(`§c[Quests] Could not read world flags: ${e}`);
        flags = new Set();
    }
    return flags;
}

export function hasWorldFlag(flag) {
    return load().has(flag);
}

export function setWorldFlag(flag, value = true) {
    const set = load();
    if (value) {
        if (set.has(flag)) return;
        if (set.size >= MAX_WORLD_FLAGS) return console.warn(`[Quests] world flag limit reached: '${flag}' not stored`);
        set.add(flag);
    } else if (!set.delete(flag)) return;
    world.setDynamicProperty(KEY, JSON.stringify([...set]));
}

export function listWorldFlags() {
    return [...load()];
}
