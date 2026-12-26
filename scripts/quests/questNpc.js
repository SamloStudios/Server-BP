import { world, system } from "@minecraft/server";
import { ActionFormData, MessageFormData } from "@minecraft/server-ui";
import { showForm } from "../utils/forms.js";
import { getAllQuests, getQuest } from "./questRegistry.js";
import { getSession } from "./questState.js";
import { checkAvailability, acceptQuest, turnIn, signal } from "./questEngine.js";
import { NPC_TAG_PREFIX } from "./questConfig.js";

// =====================================================================
// NPC CONNECTOR
// The quest system never touches NPC internals; NPCs only talk to this API.
// El sistema de quests no toca los NPC; los NPC solo usan esta API.
//
//   getNpcView(player, npcId)      what this NPC can do for this player right now
//   openNpcDialogue(player, npcId) default form-based dialogue (works today, no dialogue.json)
//   signalNpcTalk / signalNpcDeliver   for the future NPC module
//
// Default adapter: any entity tagged "npc:<id>" opens the dialogue when a player interacts.
// When the new NPC system arrives it just calls the functions above instead of this adapter.
// =====================================================================

export function signalNpcTalk(player, npcId) {
    signal(player, "npc.talk", { npc: npcId });
}

export function signalNpcDeliver(player, npcId) {
    signal(player, "npc.deliver", { npc: npcId });
}

/**
 * @returns {{ turnIns: object[], deliveries: {def,node}[], offers: object[], inProgress: object[] }}
 */
export function getNpcView(player, npcId) {
    const session = getSession(player);
    const view = { turnIns: [], deliveries: [], offers: [], inProgress: [] };

    for (const [qid, q] of Object.entries(session.state.a)) {
        const def = getQuest(qid);
        if (!def) continue;
        if (q.r && def.turnIn?.npc === npcId) view.turnIns.push(def);
        else if (!q.r && def.giver?.npc === npcId) view.inProgress.push(def);
    }
    for (const { questId, node } of session.tasks) {
        if (node.type === "deliver" && node.npc === npcId) view.deliveries.push({ def: getQuest(questId), node });
    }
    for (const def of getAllQuests()) {
        if (def.giver?.npc === npcId && checkAvailability(player, def, session).ok) view.offers.push(def);
    }
    return view;
}

const lines = (arr) => Array.isArray(arr) && arr.length ? arr.join("\n\n") : undefined;

function describeRewards(rewards) {
    const parts = [];
    for (const r of rewards ?? []) {
        if (r.money) parts.push(`§6${r.money} Ringcoins`);
        if (r.xp) parts.push(`§d${r.xp} XP`);
        if (r.item?.length) parts.push("§bobjetos");
        if (r.rep) parts.push(`§a${r.rep > 0 ? "+" : ""}${r.rep} reputación`);
    }
    return parts.length ? parts.join("§7, ") : "§7—";
}

async function openOffer(player, def, npcName) {
    const form = new MessageFormData()
        .title(def.title)
        .body(`${lines(def.dialogue?.offer) ?? def.summary ?? ""}\n\n§7Recompensa: ${describeRewards(def.rewards)}`)
        .button1("§cRechazar")
        .button2("§aAceptar");
    const res = await showForm(player, form);
    if (res.canceled || res.selection !== 1) {
        const refuse = lines(def.dialogue?.refuse);
        if (refuse && !res.canceled) player.sendMessage(`§7${npcName}: §f${refuse}`);
        return;
    }
    const r = acceptQuest(player, def.id);
    if (!r.ok) player.sendMessage(r.message);
}

/** Default dialogue. Also counts as "talking" to the NPC for `talk` tasks. */
export async function openNpcDialogue(player, npcId, npcName = npcId) {
    // Lines of the `talk` task that is active for this NPC (shown first, before the task completes)
    const talkLines = getSession(player).tasks.find(t => t.node.type === "talk" && t.node.npc === npcId)?.node.lines;
    signalNpcTalk(player, npcId); // may complete a `talk` task, which can unlock deliveries / turn-ins below
    const view = getNpcView(player, npcId);

    const body = [];
    if (lines(talkLines)) body.push(lines(talkLines));
    else if (view.turnIns[0]) body.push(lines(view.turnIns[0].dialogue?.complete) ?? "¡Buen trabajo! Aquí tienes lo que te prometí.");
    else if (view.deliveries[0]) body.push("§7¿Traes lo que te pedí?");
    else if (view.inProgress[0]) body.push(lines(view.inProgress[0].dialogue?.progress) ?? "§7¿Cómo va eso que te pedí?");
    else if (view.offers[0]) body.push("Tengo trabajo para alguien como tú.");
    else body.push("§7(No tiene nada que decirte por ahora.)");

    const form = new ActionFormData().title(npcName).body(body.join("\n\n"));
    const actions = [];
    for (const def of view.turnIns) {
        form.button(`§aEntregar: ${def.title}`);
        actions.push(() => { const r = turnIn(player, def.id, npcId); if (!r.ok) player.sendMessage(r.message); });
    }
    for (const { node } of view.deliveries) {
        form.button(`§bEntregar: ${node.text ?? node.target.type}`);
        actions.push(() => signalNpcDeliver(player, npcId));
    }
    for (const def of view.offers) {
        form.button(`§6Misión: ${def.title}`);
        actions.push(() => openOffer(player, def, npcName));
    }
    form.button("Cerrar");
    actions.push(() => { });

    const res = await showForm(player, form);
    if (res.canceled) return;
    actions[res.selection]?.();
}

// ---- Default adapter: entity tagged "npc:<id>" ----
const lastTalk = new Map(); // player.id -> tick

world.afterEvents.playerInteractWithEntity.subscribe(({ player, target }) => {
    let npcId;
    try {
        npcId = target.getTags().find(t => t.startsWith(NPC_TAG_PREFIX))?.slice(NPC_TAG_PREFIX.length);
    } catch (e) { return; }
    if (!npcId) return;

    const now = system.currentTick;
    if (now - (lastTalk.get(player.id) ?? -100) < 10) return;
    lastTalk.set(player.id, now);

    openNpcDialogue(player, npcId, target.nameTag || npcId);
});

world.afterEvents.playerLeave.subscribe(({ playerId }) => lastTalk.delete(playerId));
