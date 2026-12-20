import { ActionFormData, MessageFormData } from "@minecraft/server-ui";
import { showForm } from "../utils/forms.js";
import {
    getActiveQuests, getAvailableQuests, getHistory, getQuestView, isTracked, setTracked,
    toggleHud, abandonQuest, acceptQuest
} from "./questEngine.js";
import { getQuest } from "./questRegistry.js";
import { MAX_ACTIVE_QUESTS } from "./questConfig.js";
import { signalCustom } from "./questTriggers.js";

// =====================================================================
// JOURNAL (forms) - opened with !quest or the quest book item
// =====================================================================

export function describeRewards(rewards) {
    const parts = [];
    for (const r of rewards ?? []) {
        if (r.money) parts.push(`§6${r.money} Ringcoins`);
        if (r.xp) parts.push(`§d${r.xp} XP`);
        if (r.item?.length) parts.push(`§b${r.item.map(i => `${i.c ?? 1}× ${i.n ?? i.v.split(":").pop().replace(/_/g, " ")}`).join(", ")}`);
        if (r.rep) parts.push(`§a${r.rep > 0 ? "+" : ""}${r.rep} reputación`);
    }
    return parts.length ? parts.join("§7, ") : "§7—";
}

const SYMBOL = { done: "§a✔", active: "§e➤", pending: "§8○" };

function objectiveLines(view) {
    return view.lines.map(l => {
        const pad = "  ".repeat(Math.max(0, l.depth - 1));
        if (l.kind === "group") return `${pad}§7${l.text}:`;
        const color = l.state === "done" ? "§7§o" : l.state === "active" ? "§f" : "§8";
        const prog = l.count > 1 && l.state !== "pending" ? ` §7(${l.progress}/${l.count})` : "";
        return `${pad}${SYMBOL[l.state]} ${color}${l.text}${prog}`;
    }).join("\n");
}

export function openJournal(player) {
    return openJournalInner(player).catch(e => console.warn(`[Quests] journal error: ${e}`));
}

async function openJournalInner(player) {
    signalCustom(player, "journal.open"); // tutorial step

    const active = getActiveQuests(player);
    const available = getAvailableQuests(player);
    const history = getHistory(player);

    const form = new ActionFormData()
        .title("§6Diario de Misiones")
        .body(`§7Misiones activas: §f${active.length}§7/${MAX_ACTIVE_QUESTS}`);
    const actions = [];
    const add = (text, fn) => { form.button(text); actions.push(fn); };

    for (const { def, q } of active) {
        add(`${isTracked(player, def.id) ? "§e★ " : ""}§l${def.title}§r${q.r ? " §a(lista)" : ""}`, () => openQuestDetails(player, def.id));
    }
    if (available.length > 0) add(`§2Misiones disponibles §7(${available.length})`, () => openAvailable(player));
    if (history.length > 0) add(`§8Historial §7(${history.length})`, () => openHistory(player));
    add("Seguimiento en pantalla: " + "§7(activar/desactivar)", () => {
        player.sendMessage(toggleHud(player) ? "§aSeguimiento de misión activado." : "§7Seguimiento de misión oculto.");
    });
    add("Cerrar", () => { });

    if (active.length === 0) form.body("§7No tienes misiones activas.\n§7Habla con los personajes del reino o mira las misiones disponibles.");

    const res = await showForm(player, form);
    if (res.canceled) return;
    actions[res.selection]?.();
}

export async function openQuestDetails(player, questId) {
    const view = getQuestView(player, questId);
    if (!view) return player.sendMessage("§cYa no tienes esa misión.");
    const { def, q } = view;

    let body = `§7${def.summary ?? ""}\n\n`;
    body += view.ready ? `§a¡Objetivos completados!${def.turnIn?.npc ? ` Habla con §f${def.turnIn.npc}§a para entregarla.` : ""}\n` : `${objectiveLines(view)}\n`;
    body += `\n§7Recompensa: ${describeRewards(def.rewards)}`;
    if (q.x) {
        const mins = Math.max(0, q.x - Math.floor(Date.now() / 60000));
        body += `\n§7Tiempo restante: §f${mins >= 120 ? `${Math.ceil(mins / 60)} h` : `${mins} min`}`;
    }

    const form = new ActionFormData().title(`§6${def.title}`).body(body);
    const tracked = isTracked(player, questId);
    form.button(tracked ? "Ya la estás siguiendo" : "Seguir en pantalla");
    form.button(def.noAbandon ? "§8No se puede abandonar" : "§cAbandonar");
    form.button("« Volver");

    const res = await showForm(player, form);
    if (res.canceled) return;
    if (res.selection === 0 && !tracked) { setTracked(player, questId); player.sendMessage(`§aSiguiendo: §f${def.title}`); }
    else if (res.selection === 1 && !def.noAbandon) confirmAbandon(player, def);
    else if (res.selection === 2) openJournal(player);
}

async function confirmAbandon(player, def) {
    const form = new MessageFormData()
        .title("§cAbandonar misión")
        .body(`¿Seguro que quieres abandonar «${def.title}»?\n§7Perderás tu progreso.`)
        .button1("Cancelar")
        .button2("§cAbandonar");
    const res = await showForm(player, form);
    if (res.canceled || res.selection !== 1) return;
    player.sendMessage(abandonQuest(player, def.id).message);
}

async function openAvailable(player) {
    const list = getAvailableQuests(player);
    const form = new ActionFormData().title("§2Misiones disponibles").body("§7Elige una para ver los detalles:");
    for (const def of list) form.button(def.title);
    form.button("« Volver");
    const res = await showForm(player, form);
    if (res.canceled) return;
    if (res.selection === list.length) return openJournal(player);

    const def = list[res.selection];
    const detail = new MessageFormData()
        .title(`§6${def.title}`)
        .body(`${def.summary ?? ""}\n\n§7Recompensa: ${describeRewards(def.rewards)}${def.timeLimitMin ? `\n§7Tiempo límite: §f${def.timeLimitMin} min` : ""}`)
        .button1("Volver")
        .button2("§aAceptar");
    const r2 = await showForm(player, detail);
    if (r2.canceled) return;
    if (r2.selection === 1) {
        const r = acceptQuest(player, def.id);
        if (!r.ok) player.sendMessage(r.message);
    } else openAvailable(player);
}

async function openHistory(player) {
    const history = getHistory(player);
    const lines = history.map(h => {
        const title = h.def?.title ?? h.id;
        const bits = [];
        if (h.times > 0) bits.push(`§a✔ ×${h.times}`);
        if (h.fails > 0) bits.push(`§c✖ ×${h.fails}`);
        if (h.skipped) bits.push("§7(omitida)");
        return `§f${title} ${bits.join(" ")}`;
    });
    const form = new ActionFormData().title("§8Historial").body(lines.join("\n") || "§7Nada todavía.").button("« Volver");
    const res = await showForm(player, form);
    if (!res.canceled) openJournal(player);
}
