import { world, system } from "@minecraft/server";
import { flashActionBar } from "../utils/hud.js";
import { addDinero, addPlayerXp, modifyReputation } from "../bot/data/playerDataUtils.js";
import { giveItems } from "../bot/missions/rewards.js";
import { resolveLocation } from "./world/pointRegistry.js";
import { WORLD_ACTIONS } from "./questWorldActions.js";

// =====================================================================
// ACTIONS ("events" of the quest tree)
// A node has onStart / onComplete / onFail lists: [{ do: "message", text: "..." }, ...]
// Only actions registered here can run (no raw commands: see plan decision 9).
// Acciones permitidas por nodo. No se permiten comandos arbitrarios.
//
// ctx = { player, engine, questId, nodeId }
// =====================================================================

const str = (a, k) => typeof a[k] !== "string" ? [`${a.do}: '${k}' must be a string`] : [];
const num = (a, k) => typeof a[k] !== "number" ? [`${a.do}: '${k}' must be a number`] : [];

export const ACTIONS = {
    message:   { validate: a => str(a, "text"), run: (ctx, a) => ctx.player.sendMessage(a.text) },
    actionbar: { validate: a => str(a, "text"), run: (ctx, a) => flashActionBar(ctx.player, a.text, a.ticks ?? 60) },
    title:     { validate: a => str(a, "text"), run: (ctx, a) => ctx.player.onScreenDisplay.setTitle(a.text, { subtitle: a.subtitle, fadeInDuration: 10, stayDuration: a.stay ?? 60, fadeOutDuration: 20 }) },
    sound:     { validate: a => str(a, "name"), run: (ctx, a) => ctx.player.playSound(a.name, { volume: a.volume ?? 1, pitch: a.pitch ?? 1 }) },
    teleport:  { validate: a => typeof a.point === "string" ? [] : [...num(a, "x"), ...num(a, "y"), ...num(a, "z")],
                 run: (ctx, a) => {
                     const l = typeof a.point === "string" ? resolveLocation(a.point) : { x: a.x, y: a.y, z: a.z, dimension: a.dimension ?? ctx.player.dimension.id };
                     ctx.player.teleport({ x: l.x, y: l.y, z: l.z }, { dimension: world.getDimension(l.dimension), rotation: l.rot });
                 } },
    give_item: { validate: a => Array.isArray(a.item) ? [] : ["give_item: 'item' must be an array"], run: (ctx, a) => giveItems(ctx.player, a.item) },
    money:     { validate: a => num(a, "amount"), run: (ctx, a) => addDinero(ctx.player, a.amount) },
    xp:        { validate: a => num(a, "amount"), run: (ctx, a) => addPlayerXp(ctx.player, a.amount, a.reason ?? "una misión") },
    rep:       { validate: a => num(a, "amount"), run: (ctx, a) => modifyReputation(ctx.player, a.amount) },
    set_flag:  { validate: a => str(a, "flag"), run: (ctx, a) => ctx.engine.setFlag(ctx.player, a.flag, true) },
    clear_flag:{ validate: a => str(a, "flag"), run: (ctx, a) => ctx.engine.setFlag(ctx.player, a.flag, false) },
    start_quest:   { validate: a => str(a, "quest"), run: (ctx, a) => { const r = ctx.engine.acceptQuest(ctx.player, a.quest, { force: !!a.force }); if (!r.ok) ctx.player.sendMessage(r.message); } },
    fail_quest:    { validate: () => [], run: (ctx, a) => ctx.engine.failQuest(ctx.player, a.quest ?? ctx.questId, "action") },
    complete_node: { validate: a => str(a, "node"), run: (ctx, a) => ctx.engine.completeNode(ctx.player, a.quest ?? ctx.questId, a.node) },
    script:        { validate: a => str(a, "name"), run: (ctx, a) => { const fn = scriptHooks.get(a.name); if (!fn) throw new Error(`script hook '${a.name}' is not registered`); fn(ctx, a); } },
};

// Actions that change the shared world (spawn, blocks, structures, particles...)
Object.assign(ACTIONS, WORLD_ACTIONS);

// delay: run other actions later. { do: "delay", ticks: 100, then: [ ...actions ] }
ACTIONS.delay = {
    validate: a => [
        ...num(a, "ticks"),
        ...(Array.isArray(a.then) ? a.then.flatMap(x => validateAction(x)) : ["delay: 'then' must be an array of actions"]),
    ],
    run: (ctx, a) => { system.runTimeout(() => runActions(ctx, a.then), Math.max(1, a.ticks)); },
};

const scriptHooks = new Map();
/** Code-defined hooks callable from definitions: { do: "script", name: "myHook" }. */
export function registerScriptHook(name, fn) {
    scriptHooks.set(name, fn);
}

export function validateAction(a) {
    if (!a || typeof a !== "object") return ["action must be an object"];
    const def = ACTIONS[a.do];
    if (!def) return [`unknown action '${a.do}' (available: ${Object.keys(ACTIONS).join(", ")})`];
    return def.validate(a);
}

/** Run a list of actions. One failing action never stops the others or the engine. */
export function runActions(ctx, list) {
    if (!Array.isArray(list)) return;
    for (const a of list) {
        try {
            ACTIONS[a.do].run(ctx, a);
        } catch (e) {
            console.warn(`[Quests] action '${a?.do}' failed in ${ctx.questId}/${ctx.nodeId}: ${e}`);
        }
    }
}
