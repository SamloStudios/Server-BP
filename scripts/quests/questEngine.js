import { system, world } from "@minecraft/server";
import { MAX_ACTIVE_QUESTS, MAX_FLAGS, TEST_TAG, nowMin, dayOf } from "./questConfig.js";
import { getQuest, getAllQuests } from "./questRegistry.js";
import { indexNodes, isGroup, walk } from "./questSchema.js";
import { TASK_TYPES, pollTask, matchesFilters, consumeItems, parseDate } from "./questTasks.js";
import { runActions } from "./questActions.js";
import { getSession, saveSession, markDirty, markDoneDirty } from "./questState.js";
import { getPlayerData, getRank, RANKS, modifyReputation } from "../bot/data/playerDataUtils.js";
import { addReward, giveItems } from "../bot/missions/rewards.js";
import { flashActionBar, setPersistent } from "../utils/hud.js";

// =====================================================================
// QUEST ENGINE = Dispatcher + Active Task Manager
//  - acceptQuest / abandonQuest / failQuest / finishQuest   (lifecycle)
//  - signal()                                               (a trigger arrived: update ACTIVE tasks only)
//  - evaluate()                                             (tree -> which nodes are complete / active)
// =====================================================================

const HUD_CHANNEL = "quest";

// ---------------------------------------------------------------------
// TREE EVALUATION (Composite pattern)
//   all      : complete when every child is complete (children active in parallel)
//   sequence : complete when every child is complete (children activate one by one, in order)
//   any      : complete when `need` children are complete (default 1)
//   leaf     : complete when its id is in the stored `d` list
// A node is ACTIVE when its parent is active, it isn't complete and (in a sequence) every
// previous sibling is complete. Everything else is PENDING (nothing is stored for it).
// ---------------------------------------------------------------------
export function evaluate(def, doneSet) {
    const memo = new Map();
    const complete = (node) => {
        if (memo.has(node.id)) return memo.get(node.id);
        let c;
        if (!node.children) c = doneSet.has(node.id);
        else if (node.type === "any") c = node.children.filter(complete).length >= (node.need ?? 1);
        else c = node.children.every(complete);
        memo.set(node.id, c);
        return c;
    };
    const out = { complete: new Set(), active: new Set() };
    const mark = (node, active) => {
        const c = complete(node);
        if (c) out.complete.add(node.id);
        else if (active) out.active.add(node.id);
        if (!node.children) return;
        if (node.type === "sequence") {
            let gate = active && !c;
            for (const child of node.children) {
                mark(child, gate);
                if (!complete(child)) gate = false;
            }
        } else {
            for (const child of node.children) mark(child, active && !c);
        }
    };
    mark(def.root, true);
    return out;
}

function leavesOf(node) {
    const out = [];
    walk(node, n => { if (!n.children) out.push(n); });
    return out;
}

const isTask = (n) => !isGroup(n) && n.type !== "event";
const isVisible = (n) => isTask(n) && !n.hidden;
const countOf = (n) => n.count ?? 1;

function ctxOf(player, qid, nodeId) {
    return { player, engine, questId: qid, nodeId };
}

// ---------------------------------------------------------------------
// Session helpers
// ---------------------------------------------------------------------
function activeIds(session) {
    return Object.keys(session.state.a);
}

/** Recompute which tasks are listening, then redraw the tracker. */
function refresh(player, session) {
    session.tasks = [];
    session.eval = {};
    session.pollGather = false;
    session.pollZone = false;

    for (const [qid, q] of Object.entries(session.state.a)) {
        const def = getQuest(qid);
        if (!def) continue;
        const ev = evaluate(def, new Set(q.d ?? []));
        session.eval[qid] = ev;
        if (q.r) continue; // all objectives done, waiting for turn-in
        const idx = indexNodes(def);
        for (const id of ev.active) {
            const node = idx.get(id).node;
            if (!isTask(node)) continue;
            session.tasks.push({ questId: qid, node });
            const poll = TASK_TYPES[node.type].poll;
            if (poll === "gather") session.pollGather = true;
            if (poll === "zone") session.pollZone = true;
        }
    }
    updateTracker(player, session);
}

export function updateTracker(player, session = getSession(player)) {
    const qid = session.state.t;
    const q = qid && session.state.a[qid];
    const def = q && getQuest(qid);
    if (!def || session.state.h) return setPersistent(player, HUD_CHANNEL, undefined);

    if (q.r) {
        const npc = def.turnIn?.npc;
        return setPersistent(player, HUD_CHANNEL, `§6${def.title} §7» §aMisión lista${npc ? `: habla con §f${npc}` : ""}`);
    }
    const mine = session.tasks.filter(t => t.questId === qid && isVisible(t.node));
    if (mine.length === 0) return setPersistent(player, HUD_CHANNEL, `§6${def.title}`);
    const first = mine[0].node;
    const cnt = countOf(first);
    const progress = cnt > 1 ? ` §7(${q.c?.[first.id] ?? 0}/${cnt})` : "";
    const more = mine.length > 1 ? ` §8+${mine.length - 1}` : "";
    setPersistent(player, HUD_CHANNEL, `§6${def.title} §7» §f${first.text ?? first.type}${progress}${more}`);
}

function trackFallback(session) {
    const t = session.state.t;
    if (t && session.state.a[t]) return;
    session.state.t = Object.keys(session.state.a)[0];
}

// ---------------------------------------------------------------------
// Rewards
// ---------------------------------------------------------------------
function grant(player, rewards, reason) {
    if (!Array.isArray(rewards)) return;
    for (const r of rewards) {
        try {
            if (r.money || r.xp || r.item) addReward(player, { reason, money: r.money, xp: r.xp, item: r.item, immediate: true });
            if (r.rep) modifyReputation(player, r.rep);
            if (r.flag) setFlag(player, r.flag, true);
            if (r.message) player.sendMessage(r.message);
        } catch (e) {
            console.warn(`[Quests] reward failed for ${player.name}: ${e}`);
        }
    }
}

// ---------------------------------------------------------------------
// Flags (small booleans stored on the player, usable in `requires.flags`)
// ---------------------------------------------------------------------
export function hasFlag(player, flag) {
    return (getSession(player).state.f ?? []).includes(flag);
}

export function setFlag(player, flag, value) {
    const s = getSession(player);
    const flags = s.state.f ?? (s.state.f = []);
    const i = flags.indexOf(flag);
    if (value && i === -1) {
        if (flags.length >= MAX_FLAGS) return console.warn(`[Quests] ${player.name} reached ${MAX_FLAGS} flags: '${flag}' not stored`);
        flags.push(flag);
    } else if (!value && i !== -1) flags.splice(i, 1);
    else return;
    markDirty(s);
    saveSession(player, s);
}

// ---------------------------------------------------------------------
// Availability (can this player accept this quest?)
// ---------------------------------------------------------------------
export function checkAvailability(player, def, session = getSession(player), { ignoreLimit = false } = {}) {
    const no = (code, message) => ({ ok: false, code, message: `§c${message}` });
    const st = session.state;
    const now = Date.now();

    if (st.a[def.id]) return no("active", "Ya tienes esta misión.");
    if (def.window) {
        const start = parseDate(def.window.start), end = parseDate(def.window.end);
        if (!isNaN(start) && now < start) return no("not_yet", "Esta misión aún no está disponible.");
        if (!isNaN(end) && now >= end) return no("ended", "Esta misión ya terminó.");
    }

    const entry = session.done[def.id];
    const mode = def.repeat?.mode ?? "once";
    if (entry && entry[0] > 0) {
        if (mode === "once") return no("done", "Ya completaste esta misión.");
        if (mode === "daily" && dayOf(entry[1]) === dayOf(nowMin())) return no("daily", "Ya la completaste hoy. Vuelve mañana.");
        if (mode === "cooldown") {
            const left = (def.repeat.cooldownMin ?? 0) - (nowMin() - entry[1]);
            if (left > 0) return no("cooldown", `Podrás repetirla en ${left} minuto(s).`);
        }
    }

    const req = def.requires;
    if (req) {
        const data = getPlayerData(player);
        if (req.rank) {
            const need = RANKS.findIndex(r => r.name === req.rank);
            if (need === -1) console.warn(`[Quests] ${def.id}: unknown rank '${req.rank}'`);
            if (need > RANKS.findIndex(r => r.name === getRank(player).name)) return no("rank", `Necesitas el rango ${req.rank}.`);
        }
        if (req.level !== undefined && data.level < req.level) return no("level", `Necesitas nivel ${req.level}.`);
        if (req.rep !== undefined && data.reputation < req.rep) return no("rep", "Tu reputación es demasiado baja.");
        for (const q of req.quests ?? []) {
            if (!(session.done[q]?.[0] > 0)) return no("quest", `Primero debes completar: ${getQuest(q)?.title ?? q}.`);
        }
        for (const f of req.flags ?? []) {
            if (!(st.f ?? []).includes(f)) return no("flag", "Aún no cumples los requisitos.");
        }
    }

    if (!ignoreLimit && Object.keys(st.a).length >= MAX_ACTIVE_QUESTS) {
        return no("limit", `Ya tienes ${MAX_ACTIVE_QUESTS} misiones activas. Abandona o completa una.`);
    }
    return { ok: true, code: "ok", message: "" };
}

// ---------------------------------------------------------------------
// Lifecycle
// ---------------------------------------------------------------------
export function acceptQuest(player, questId, { force = false, silent = false } = {}) {
    const def = getQuest(questId);
    if (!def) return { ok: false, message: "§cEsa misión no existe." };
    const session = getSession(player);
    if (session.locked) return { ok: false, message: "§cNo se pudieron leer tus datos de misiones. Avisa a un administrador." };
    if (session.state.a[questId]) return { ok: false, message: "§cYa tienes esta misión." };

    if (!force) {
        const check = checkAvailability(player, def, session);
        if (!check.ok) return check;
    }

    const start = nowMin();
    const q = { v: def.v, s: start, d: [], c: {} };
    const limits = [];
    if (def.timeLimitMin > 0) limits.push(start + def.timeLimitMin);
    const end = def.window ? Math.floor(parseDate(def.window.end) / 60000) : NaN;
    if (!isNaN(end)) limits.push(end);
    if (limits.length) q.x = Math.min(...limits);

    session.state.a[questId] = q;
    if (!session.state.t || !session.state.a[session.state.t]) session.state.t = questId;
    delete session.state.h; // a new quest turns the tracker back on
    markDirty(session);

    if (!silent) {
        player.sendMessage(`§6✦ Nueva misión: §f${def.title}${def.summary ? `\n§7${def.summary}` : ""}`);
        try { player.playSound("random.orb", { volume: 0.7 }); } catch (e) { /* ignore */ }
    }
    advance(player, session, questId, [], { initial: true });
    return { ok: true, message: "" };
}

/**
 * Mark leaves as complete and run everything that follows.
 * Order matters: the state is SAVED first, only then do rewards / actions run,
 * so a crash or a repeated signal can never pay twice.
 */
function advance(player, session, qid, addIds, { initial = false } = {}) {
    const def = getQuest(qid);
    const q = session.state.a[qid];
    if (!def || !q) return;
    const idx = indexNodes(def);
    q.d ??= [];

    let before = initial ? { complete: new Set(), active: new Set() } : evaluate(def, new Set(q.d));
    for (const id of addIds) {
        if (!q.d.includes(id)) q.d.push(id);
        if (q.c) delete q.c[id];
        if (q.u) delete q.u[id];
    }

    // 1) Compute every step (event nodes complete themselves as soon as they become active)
    const steps = [];
    for (let guard = 0; guard < 50; guard++) {
        const after = evaluate(def, new Set(q.d));
        steps.push({ before, after });
        before = after;
        const events = [...after.active].filter(id => idx.get(id).node.type === "event");
        if (events.length === 0) break;
        q.d.push(...events);
    }
    const final = steps[steps.length - 1].after;
    const rootDone = final.complete.has(def.root.id);
    if (rootDone && def.turnIn?.npc && !q.r) q.r = 1;

    markDirty(session);
    saveSession(player, session);
    refresh(player, session);

    // 2) Side effects (state is already safe)
    const completedLeaves = [], startedLeaves = [];
    for (const { before: b, after: a } of steps) {
        for (const id of a.complete) {
            if (b.complete.has(id)) continue;
            const node = idx.get(id).node;
            runActions(ctxOf(player, qid, id), node.onComplete);
            if (node.rewards) grant(player, node.rewards, `Misión: ${def.title}`);
            if (isVisible(node)) completedLeaves.push(node);
        }
        for (const id of a.active) {
            if (b.active.has(id)) continue;
            const node = idx.get(id).node;
            runActions(ctxOf(player, qid, id), node.onStart);
            if (isVisible(node)) startedLeaves.push(node);
        }
    }

    // 3) Feedback
    if (!initial && completedLeaves.length > 0) {
        flashActionBar(player, `§a✔ ${completedLeaves[completedLeaves.length - 1].text ?? "Objetivo completado"}`, 40);
        try { player.playSound("random.orb", { volume: 0.6, pitch: 1.3 }); } catch (e) { /* ignore */ }
    }
    if (startedLeaves.length > 0 && !rootDone) {
        const text = startedLeaves[0].text ?? "Nuevo objetivo";
        system.runTimeout(() => flashActionBar(player, `§e➤ ${text}`, 60), initial ? 5 : 45);
    }

    // 4) Quest end
    if (rootDone) {
        if (q.r) {
            player.sendMessage(`§a¡Objetivos completados! §7Habla con §f${def.turnIn.npc}§7 para entregar la misión «${def.title}».`);
        } else {
            finishQuest(player, qid);
        }
    }
}

function removeActive(session, qid) {
    delete session.state.a[qid];
    trackFallback(session);
}

export function finishQuest(player, qid) {
    const session = getSession(player);
    const def = getQuest(qid);
    if (!def || !session.state.a[qid]) return false;

    removeActive(session, qid);
    const prev = session.done[qid] ?? [0, 0, 0, 0];
    session.done[qid] = [prev[0] + 1, nowMin(), prev[2], 0];
    markDirty(session);
    markDoneDirty(session);
    saveSession(player, session);   // saved BEFORE paying
    refresh(player, session);

    try {
        player.onScreenDisplay.setTitle("§6§l¡Misión completada!", { subtitle: `§e${def.title}`, fadeInDuration: 10, stayDuration: 70, fadeOutDuration: 20 });
        player.playSound("random.levelup", { volume: 0.8 });
    } catch (e) { /* ignore */ }
    grant(player, def.rewards, `Misión: ${def.title}`);
    runActions(ctxOf(player, qid, "quest"), def.onComplete);
    return true;
}

export function failQuest(player, qid, reason = "admin") {
    const session = getSession(player);
    const def = getQuest(qid);
    const q = session.state.a[qid];
    if (!q) return false;

    removeActive(session, qid);
    const prev = session.done[qid] ?? [0, 0, 0, 0];
    // Only real failures count: expired / failed by the quest itself
    session.done[qid] = [prev[0], prev[1], prev[2] + (reason === "expired" || reason === "action" ? 1 : 0), prev[3]];
    markDirty(session);
    markDoneDirty(session);
    saveSession(player, session);
    refresh(player, session);

    const why = { expired: "se acabó el tiempo", action: "has fallado", admin: "fue cancelada por un administrador" }[reason] ?? "terminó";
    player.sendMessage(`§c✖ Misión fallida: §f${def?.title ?? qid} §7(${why})`);
    if (def) runActions(ctxOf(player, qid, "quest"), def.onFail);
    return true;
}

export function abandonQuest(player, qid) {
    const session = getSession(player);
    const def = getQuest(qid);
    if (!session.state.a[qid]) return { ok: false, message: "§cNo tienes esa misión." };
    if (def?.noAbandon) return { ok: false, message: "§cEsta misión no se puede abandonar." };

    removeActive(session, qid);
    // Auto-started quests (tutorial) must not restart by themselves after being skipped
    if (def?.auto?.onJoin) {
        const prev = session.done[qid] ?? [0, 0, 0, 0];
        session.done[qid] = [prev[0], prev[1] || nowMin(), prev[2], 1];
        markDoneDirty(session);
    }
    markDirty(session);
    saveSession(player, session);
    refresh(player, session);
    return { ok: true, message: `§7Misión abandonada: §f${def?.title ?? qid}` };
}

/** Admin: wipe a quest completely (active state AND history). */
export function resetQuest(player, qid) {
    const session = getSession(player);
    let changed = false;
    if (session.state.a[qid]) { removeActive(session, qid); markDirty(session); changed = true; }
    if (session.done[qid]) { delete session.done[qid]; markDoneDirty(session); changed = true; }
    if (changed) { saveSession(player, session); refresh(player, session); }
    return changed;
}

export function setTracked(player, qid) {
    const session = getSession(player);
    if (!session.state.a[qid]) return false;
    session.state.t = qid;
    delete session.state.h;
    markDirty(session);
    saveSession(player, session);
    updateTracker(player, session);
    return true;
}

export function toggleHud(player) {
    const session = getSession(player);
    if (session.state.h) delete session.state.h; else session.state.h = 1;
    markDirty(session);
    saveSession(player, session);
    updateTracker(player, session);
    return !session.state.h;
}

/** NPC hands in a finished quest. */
export function turnIn(player, qid, npcId) {
    const session = getSession(player);
    const q = session.state.a[qid];
    const def = getQuest(qid);
    if (!q || !def) return { ok: false, message: "§cNo tienes esa misión." };
    if (!q.r) return { ok: false, message: "§cAún no has terminado los objetivos." };
    if (npcId && def.turnIn?.npc !== npcId) return { ok: false, message: "§cEsa misión no se entrega aquí." };
    finishQuest(player, qid);
    return { ok: true, message: "" };
}

// ---------------------------------------------------------------------
// Progress
// ---------------------------------------------------------------------
function completeTask(player, session, qid, node) {
    advance(player, session, qid, [node.id]);
}

function addProgress(player, session, qid, node, amount, absolute = false) {
    const q = session.state.a[qid];
    if (!q) return;
    q.c ??= {};
    const cnt = countOf(node);
    const value = Math.min(cnt, absolute ? amount : (q.c[node.id] ?? 0) + amount);

    if (value >= cnt) {
        if (node.consume && node.type === "gather" && !consumeItems(player, node.target.type, cnt)) return; // dropped the items meanwhile
        return completeTask(player, session, qid, node);
    }
    if (value === (q.c[node.id] ?? 0)) return;
    q.c[node.id] = value;
    markDirty(session);
    if (!isVisible(node) || cnt === 1) return;
    flashActionBar(player, `§b${node.text ?? node.type} §7(${value}/${cnt})`, 30);
    updateTracker(player, session);
}

function canProgress(player, trigger) {
    if (!trigger.startsWith("block.") && !trigger.startsWith("entity.") && !trigger.startsWith("point.")) return true;
    try {
        return player.getGameMode() !== "Creative" || player.hasTag(TEST_TAG);
    } catch (e) {
        return true;
    }
}

/**
 * A trigger happened. Only ACTIVE tasks of this player are looked at; pending tasks ignore it.
 * @param {string} trigger "block.break" | "block.place" | "block.interact" | "entity.interact" | "entity.kill" | "npc.talk" | "npc.deliver" | "custom"
 * @param {object} data    { type, nameTag, tags, entity, location, dimension, held, name, npc, amount }
 */
export function signal(player, trigger, data = {}) {
    const session = getSession(player);
    if (session.locked || session.tasks.length === 0) return;
    if (!canProgress(player, trigger)) return;
    checkExpiry(player, session);

    for (const { questId, node } of [...session.tasks]) {
        if (TASK_TYPES[node.type].trigger !== trigger) continue;
        if (!session.eval[questId]?.active.has(node.id)) continue; // changed while we were iterating
        if (!session.state.a[questId]) continue;
        if (!matchesFilters(node, data)) continue;

        let amount = data.amount ?? 1;
        if (node.type === "collect_point") {
            // each registered point counts ONCE per player; the world object stays for everyone else
            const q = session.state.a[questId];
            const used = ((q.u ??= {})[node.id] ??= []);
            if (used.includes(data.pointId)) {
                flashActionBar(player, "§7Ya revisaste esto.", 30);
                continue;
            }
            used.push(data.pointId);
            markDirty(session);
            if (node.item) giveItems(player, node.item);
            try { player.playSound(node.sound ?? "random.orb", { volume: 0.6, pitch: 1.1 }); } catch (e) { /* ignore */ }
        }
        if (node.type === "deliver") {
            const need = countOf(node);
            if (!consumeItems(player, node.target.type, need)) {
                player.sendMessage(`§cNo tienes lo necesario: §f${node.text ?? node.target.type}`);
                continue;
            }
            amount = need;
        }
        addProgress(player, session, questId, node, amount);
    }
}

/** Pollers: inventory (gather) and zones (explore). Only called for players that have such tasks. */
export function pollPlayer(player, kind) {
    const session = getSession(player);
    if (session.locked) return;
    for (const { questId, node } of [...session.tasks]) {
        if (TASK_TYPES[node.type].poll !== kind) continue;
        if (!session.eval[questId]?.active.has(node.id)) continue;
        const q = session.state.a[questId];
        if (!q) continue;
        const value = pollTask(node, player);
        if (value !== (q.c?.[node.id] ?? 0)) addProgress(player, session, questId, node, value, true);
    }
}

/** Admin / action: complete a node (a group completes all the tasks below it). */
export function completeNode(player, qid, nodeId) {
    const session = getSession(player);
    const def = getQuest(qid);
    const q = session.state.a[qid];
    const entry = def && indexNodes(def).get(nodeId);
    if (!q || !entry) return false;
    advance(player, session, qid, leavesOf(entry.node).map(n => n.id));
    return true;
}

// ---------------------------------------------------------------------
// Expiry / join
// ---------------------------------------------------------------------
export function checkExpiry(player, session = getSession(player)) {
    const now = nowMin();
    for (const [qid, q] of Object.entries(session.state.a)) {
        if (q.x && now >= q.x) failQuest(player, qid, "expired");
    }
}

/**
 * Clean the stored state against the current definitions (deleted quests, edited quests)
 * and start auto-quests (tutorial). Called a few seconds after joining.
 */
export function onJoin(player) {
    const session = getSession(player);
    if (session.locked) return;
    let changed = false;

    for (const [qid, q] of Object.entries(session.state.a)) {
        const def = getQuest(qid);
        if (!def) { // quest was removed from the pack
            console.warn(`[Quests] ${player.name}: '${qid}' no longer exists, removed from their active list.`);
            delete session.state.a[qid];
            changed = true;
            continue;
        }
        const idx = indexNodes(def);
        const valid = (q.d ?? []).filter(id => idx.has(id) && !isGroup(idx.get(id).node));
        if (valid.length !== (q.d ?? []).length) { q.d = valid; changed = true; }
        if (q.v !== def.v) {
            // Edited quest: keep progress only if everything stored still exists (it does, we filtered). Else reset.
            if (def.migrate === "reset") { q.d = []; q.c = {}; q.u = {}; q.r = 0; }
            q.v = def.v;
            changed = true;
        }
        for (const id of Object.keys(q.c ?? {})) if (!idx.has(id)) { delete q.c[id]; changed = true; }
        for (const id of Object.keys(q.u ?? {})) if (!idx.has(id)) { delete q.u[id]; changed = true; }
    }
    if (changed) { trackFallback(session); markDirty(session); saveSession(player, session); }

    checkExpiry(player, session);
    refresh(player, session);

    // Auto quests (tutorial): once per player, unless skipped / done
    for (const def of getAllQuests()) {
        if (!def.auto?.onJoin) continue;
        if (session.done[def.id] || session.state.a[def.id]) continue;
        if (!checkAvailability(player, def, session).ok) continue;
        system.runTimeout(() => {
            try { acceptQuest(player, def.id); } catch (e) { /* player left */ }
        }, 60);
    }
}

// ---------------------------------------------------------------------
// Read-only views (journal, NPCs, commands)
// ---------------------------------------------------------------------
export function getActiveQuests(player) {
    const session = getSession(player);
    return activeIds(session).map(id => ({ def: getQuest(id), q: session.state.a[id] })).filter(e => e.def);
}

export function getAvailableQuests(player) {
    const session = getSession(player);
    return getAllQuests().filter(def => !def.giver && checkAvailability(player, def, session, { ignoreLimit: true }).ok);
}

export function getHistory(player) {
    const session = getSession(player);
    return Object.entries(session.done)
        .map(([id, e]) => ({ id, def: getQuest(id), times: e[0], last: e[1], fails: e[2], skipped: !!e[3] }))
        .filter(h => h.times > 0 || h.fails > 0 || h.skipped);
}

/** Flat list of objectives for the journal. */
export function getQuestView(player, qid) {
    const session = getSession(player);
    const def = getQuest(qid);
    const q = session.state.a[qid];
    if (!def || !q) return undefined;
    const ev = session.eval[qid] ?? evaluate(def, new Set(q.d ?? []));
    const lines = [];
    walk(def.root, (node, parent, depth) => {
        if (isGroup(node)) {
            const label = node.label ?? (node.type === "any" ? `Elige ${node.need ?? 1} de ${node.children.length}` : undefined);
            if (label && node !== def.root) lines.push({ kind: "group", text: label, depth });
            return;
        }
        if (node.type === "event") return;
        const state = ev.complete.has(node.id) ? "done" : ev.active.has(node.id) ? "active" : "pending";
        if (node.hidden && state !== "done") return;
        lines.push({ kind: "task", text: node.text ?? node.type, state, depth, count: countOf(node), progress: state === "done" ? countOf(node) : (q.c?.[node.id] ?? 0) });
    });
    return { def, q, lines, ready: !!q.r };
}

export function isTracked(player, qid) {
    return getSession(player).state.t === qid;
}

// What actions receive as ctx.engine
export const engine = {
    acceptQuest, failQuest, abandonQuest, finishQuest, completeNode, setFlag, hasFlag, turnIn, signal,
};

// Expiry sweep (also catches seasonal windows closing)
system.runInterval(() => {
    for (const player of world.getAllPlayers()) {
        try { checkExpiry(player); } catch (e) { console.warn(`[Quests] expiry check failed: ${e}`); }
    }
}, 600);
