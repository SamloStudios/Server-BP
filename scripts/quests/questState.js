import { system, world } from "@minecraft/server";
import {
    STATE_KEY, DONE_KEY, MAX_DONE_BYTES, SAVE_INTERVAL_TICKS
} from "./questConfig.js";
import { getQuest } from "./questRegistry.js";

// =====================================================================
// PLAYER RUNTIME STATE (what is stored on the player)
//
//  quest:state = { a: { <questId>: { v, s, x?, d?:[leafIds], c?:{taskId:n}, r?:1 } }, t?: "<tracked>", f?: ["flag"], h?: 1 }
//     v = definition version, s = started (minutes), x = expires (minutes), d = completed leaf ids,
//     c = counters of tasks in progress, u = { taskId: [pointIds already used] }, r = ready to turn in, t = tracked quest, f = flags, h = hud hidden
//  quest:done  = { <questId>: [timesDone, lastDoneMinute, timesFailed, skipped(0|1)] }
//
// Pending / Active are NOT stored: they are computed from the definition tree + `d`.
// Pending / Active NO se guardan: se calculan del arbol + `d`.
// =====================================================================

/**
 * session = { state, done, dirty, doneDirty, locked, eval, tasks, pollGather, pollZone }
 *   eval  : questId -> { complete:Set, active:Set }   (filled by the engine)
 *   tasks : [{ questId, node }]                       active leaf tasks that listen to something
 */
const sessions = new Map(); // player.id -> session

function readJson(player, key, fallback) {
    const raw = player.getDynamicProperty(key);
    if (raw === undefined) return { value: fallback, ok: true };
    try {
        return { value: JSON.parse(raw), ok: true };
    } catch (e) {
        console.warn(`§c[Quests] Could not parse ${key} of ${player.name}: ${e}. Quest data of this player is READ-ONLY to protect it.`);
        return { value: fallback, ok: false };
    }
}

export function getSession(player) {
    let s = sessions.get(player.id);
    if (s) return s;

    const st = readJson(player, STATE_KEY, { a: {} });
    const dn = readJson(player, DONE_KEY, {});
    s = {
        state: { a: {}, ...st.value },
        done: dn.value && typeof dn.value === "object" ? dn.value : {},
        dirty: false, doneDirty: false,
        locked: !(st.ok && dn.ok),
        eval: {}, tasks: [], pollGather: false, pollZone: false,
    };
    if (!s.state.a) s.state.a = {};
    sessions.set(player.id, s);
    return s;
}

export function hasSession(player) {
    return sessions.has(player.id);
}

export function dropSession(playerId) {
    sessions.delete(playerId);
}

export function markDirty(session) { session.dirty = true; }
export function markDoneDirty(session) { session.doneDirty = true; }

/** Write to the player right now (structural changes: accept, complete, fail...). */
export function saveSession(player, session = getSession(player)) {
    if (session.locked) return false;
    try {
        if (session.dirty || session.doneDirty) {
            if (session.dirty) {
                player.setDynamicProperty(STATE_KEY, JSON.stringify(compactState(session.state)));
                session.dirty = false;
            }
            if (session.doneDirty) {
                pruneDone(session);
                player.setDynamicProperty(DONE_KEY, JSON.stringify(session.done));
                session.doneDirty = false;
            }
        }
        return true;
    } catch (e) {
        console.warn(`[Quests] Could not save ${player.name}: ${e}`); // stays dirty, retried by the interval
        return false;
    }
}

/** Drop empty fields so the stored JSON stays small. */
function compactState(state) {
    const out = { a: {} };
    for (const [id, q] of Object.entries(state.a)) {
        const c = { v: q.v, s: q.s };
        if (q.x) c.x = q.x;
        if (q.d && q.d.length) c.d = q.d;
        if (q.c && Object.keys(q.c).length) c.c = q.c;
        if (q.u && Object.keys(q.u).length) c.u = q.u;
        if (q.r) c.r = 1;
        out.a[id] = c;
    }
    if (state.t && state.a[state.t]) out.t = state.t;
    if (state.f && state.f.length) out.f = state.f;
    if (state.h) out.h = 1;
    return out;
}

/** History of quests that no longer exist is dropped first if the key gets big. */
function pruneDone(session) {
    let json = JSON.stringify(session.done);
    if (json.length <= MAX_DONE_BYTES) return;
    for (const id of Object.keys(session.done)) {
        if (!getQuest(id)) delete session.done[id];
    }
    json = JSON.stringify(session.done);
    if (json.length > MAX_DONE_BYTES) console.warn(`§e[Quests] quest:done is ${json.length} bytes (limit 32767). Time to archive old history.`);
}

// Progress counters are flushed every few seconds instead of on every kill / block.
system.runInterval(() => {
    for (const player of world.getAllPlayers()) {
        const s = sessions.get(player.id);
        if (s && (s.dirty || s.doneDirty)) saveSession(player, s);
    }
}, SAVE_INTERVAL_TICKS);

world.beforeEvents.playerLeave?.subscribe(({ player }) => {
    const s = sessions.get(player.id);
    if (s && (s.dirty || s.doneDirty)) saveSession(player, s); // best effort (may be refused in this context)
});
world.afterEvents.playerLeave.subscribe(({ playerId }) => sessions.delete(playerId));
