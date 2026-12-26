import { system, world, ItemStack } from "@minecraft/server";
import { openJournal } from "./questJournal.js";
import {
    getActiveQuests, getQuestView, setTracked, toggleHud, abandonQuest, acceptQuest, failQuest,
    finishQuest, completeNode, resetQuest, getHistory, evaluate
} from "./questEngine.js";
import { getAllQuests, getQuest } from "./questRegistry.js";
import { validateDefinition } from "./questSchema.js";
import { getSession } from "./questState.js";
import { signalCustom } from "./questTriggers.js";
import { forceGiveItem } from "../utils/itemUtils.js";
import { TEST_TAG, MAX_ACTIVE_QUESTS } from "./questConfig.js";
import { listPoints, listPools, getPoint, removePoint } from "./world/pointRegistry.js";
import { listWorldFlags, setWorldFlag } from "./world/worldState.js";
import { getGates } from "./world/gates.js";
import { hasFlag, setFlag } from "./questEngine.js";

// =====================================================================
// !quest COMMAND
//  !quest                      open the journal
//  !quest list                 your active quests
//  !quest track <id>           follow a quest on screen
//  !quest hud                  show / hide the on-screen tracker
//  !quest abandon <id>         abandon a quest
//  !quest book                 get the journal book
// Admin:
//  !quest admin list [kind]                list every registered quest
//  !quest admin validate                   re-validate all definitions
//  !quest admin inspect <player>           raw state of a player
//  !quest admin assign <player> <id>       start a quest (ignores requirements)
//  !quest admin complete <player> <id> [node]   complete a quest or one node/branch
//  !quest admin fail <player> <id>
//  !quest admin reset <player> <id|all>    wipe state AND history
//  !quest admin signal <name>              fire a custom signal as yourself
//  !quest admin test                       toggle testing mode (progress in Creative)
// =====================================================================

export function questCommand(player, args) {
    system.run(() => {  // chat handlers are read-only: do the work next tick
        try {
            run(player, args);
        } catch (e) {
            console.warn(`[Quests] command error: ${e}\n${e?.stack ?? ""}`);
            player.sendMessage("§cError en el comando de misiones. Avisa a un administrador.");
        }
    });
}

const findPlayer = (name) => world.getAllPlayers().find(p => p.name.toLowerCase() === (name ?? "").toLowerCase());

function resolveQuestId(input) {
    if (!input) return undefined;
    const lower = input.toLowerCase();
    return getAllQuests().find(d => d.id === lower)?.id;
}

function run(player, args) {
    const sub = (args[1] ?? "").toLowerCase();
    switch (sub) {
        case "":
        case "menu":
        case "diario":
            return openJournal(player);
        case "list":
        case "lista": {
            const active = getActiveQuests(player);
            if (active.length === 0) return player.sendMessage("§7No tienes misiones activas. Usa §f!quest§7 para ver las disponibles.");
            return player.sendMessage([`§6Misiones activas (${active.length}/${MAX_ACTIVE_QUESTS}):`,
                ...active.map(({ def, q }) => `§7- §f${def.title} §8[${def.id}]${q.r ? " §a(lista para entregar)" : ""}`)].join("\n"));
        }
        case "track":
        case "seguir": {
            const id = resolveQuestId(args[2]);
            if (!id || !setTracked(player, id)) return player.sendMessage("§cUso: !quest track <id>  §7(mira los ids con !quest list)");
            return player.sendMessage(`§aSiguiendo: §f${getQuest(id).title}`);
        }
        case "hud":
            return player.sendMessage(toggleHud(player) ? "§aSeguimiento de misión activado." : "§7Seguimiento de misión oculto.");
        case "abandon":
        case "abandonar": {
            const id = resolveQuestId(args[2]);
            if (!id) return player.sendMessage("§cUso: !quest abandon <id>  §7(mira los ids con !quest list)");
            return player.sendMessage(abandonQuest(player, id).message);
        }
        case "book":
        case "libro": {
            const has = (() => {
                const c = player.getComponent("minecraft:inventory")?.container;
                for (let i = 0; c && i < c.size; i++) if (c.getItem(i)?.typeId === "quests:journal") return true;
                return false;
            })();
            if (has) return player.sendMessage("§7Ya tienes un Diario de Misiones en el inventario.");
            forceGiveItem(player, new ItemStack("quests:journal", 1));
            return player.sendMessage("§aRecibiste el §6Diario de Misiones§a. Úsalo para abrirlo.");
        }
        case "help":
        case "ayuda":
            return player.sendMessage([
                "§6Comandos de misiones:",
                "§f!quest §7- abre el diario (o usa el Diario de Misiones)",
                "§f!quest list §7- tus misiones activas",
                "§f!quest track <id> §7- seguir una misión en pantalla",
                "§f!quest hud §7- mostrar / ocultar el seguimiento",
                "§f!quest abandon <id> §7- abandonar una misión",
                "§f!quest book §7- obtener el Diario de Misiones",
            ].join("\n"));
        case "admin":
            if (!player.hasTag("admin")) return player.sendMessage("§cNo tienes permiso para este comando.");
            return adminCommand(player, args);
        default:
            return player.sendMessage("§cSubcomando desconocido. Usa §f!quest help");
    }
}

function adminCommand(player, args) {
    const action = (args[2] ?? "").toLowerCase();
    switch (action) {
        case "list": {
            const kind = (args[3] ?? "").toLowerCase();
            const defs = getAllQuests().filter(d => !kind || d.kind === kind);
            return player.sendMessage([`§6Misiones registradas (${defs.length}):`,
                ...defs.map(d => `§8${d.id} §7v${d.v} §f${d.title} §8[${d.kind}${d.repeat ? "/" + d.repeat.mode : ""}]`)].join("\n"));
        }
        case "validate": {
            let bad = 0;
            const out = [];
            for (const d of getAllQuests()) {
                const { errors, warnings } = validateDefinition(d);
                if (errors.length || warnings.length) bad++;
                for (const m of errors) out.push(`§c${d.id}: ${m}`);
                for (const m of warnings) out.push(`§e${d.id}: ${m}`);
            }
            return player.sendMessage(`§6Validación: §f${getAllQuests().length}§6 misiones, §f${bad}§6 con avisos.${out.length ? "\n" + out.join("\n") : ""}`);
        }
        case "signal": {
            if (!args[3]) return player.sendMessage("§cUso: !quest admin signal <nombre>");
            signalCustom(player, args[3]);
            return player.sendMessage(`§7Señal '${args[3]}' enviada.`);
        }
        case "test": {
            if (player.hasTag(TEST_TAG)) { player.removeTag(TEST_TAG); return player.sendMessage("§7Modo de pruebas: §cOFF"); }
            player.addTag(TEST_TAG);
            return player.sendMessage("§7Modo de pruebas: §aON §7(el progreso cuenta en Creativo)");
        }
        case "wand": {
            forceGiveItem(player, new ItemStack("quests:wand", 1));
            return player.sendMessage("§dRecibiste la Varita de Misiones. Úsala en el aire para elegir modo y grupo.");
        }
        case "points": {
            const pool = (args[3] ?? "").toLowerCase();
            if (!pool) {
                const pools = [...listPools().entries()];
                return player.sendMessage(pools.length ? `§6Grupos de puntos:\n${pools.map(([k, n]) => `§7- §f${k} §8(${n})`).join("\n")}` : "§7No hay puntos registrados.");
            }
            const pts = listPoints({ pool });
            return player.sendMessage(`§6${pool}: ${pts.length}\n${pts.map(p => `§8${p.id} §7${p.m} §f${p.x},${p.y},${p.z}`).join("\n")}`);
        }
        case "point": {
            const sub = (args[3] ?? "").toLowerCase(), id = args[4];
            const p = id && getPoint(id);
            if (!p) return player.sendMessage("§cUso: !quest admin point <remove|tp> <id>");
            if (sub === "remove") return player.sendMessage(removePoint(id) ? "§aPunto quitado." : "§cNo se pudo quitar.");
            if (sub === "tp") { player.teleport({ x: p.x + 0.5, y: p.y + 1, z: p.z + 0.5 }, { dimension: world.getDimension(p.d) }); return player.sendMessage(`§7Teletransportado a ${id}.`); }
            return player.sendMessage("§cUso: !quest admin point <remove|tp> <id>");
        }
        case "wflag": {
            const sub = (args[3] ?? "list").toLowerCase();
            if (sub === "list") return player.sendMessage(`§6Banderas del mundo: §f${listWorldFlags().join(", ") || "-"}`);
            if (!args[4]) return player.sendMessage("§cUso: !quest admin wflag <list|set|clear> [bandera]");
            setWorldFlag(args[4], sub === "set");
            return player.sendMessage(`§7Bandera '${args[4]}': ${sub === "set" ? "§aON" : "§cOFF"}`);
        }
        case "gates":
            return player.sendMessage(`§6Barreras de zona (${getGates().length}):\n${getGates().map(g => `§8${g.id} §7requiere §f${(g.flags ?? [g.flag]).join("+")}`).join("\n")}`);
    }

    // The rest target an online player
    const target = findPlayer(args[3]);
    if (!target) return player.sendMessage("§cUso: !quest admin <inspect|assign|complete|fail|reset> <jugador> ...  §7(el jugador debe estar conectado)");
    const id = resolveQuestId(args[4]);

    switch (action) {
        case "flag": {
            if (!args[4]) return player.sendMessage("§cUso: !quest admin flag <jugador> <bandera> [off]");
            const off = (args[5] ?? "").toLowerCase() === "off";
            setFlag(target, args[4], !off);
            return player.sendMessage(`§7Bandera '${args[4]}' de ${target.name}: ${off ? "§cOFF" : "§aON"}`);
        }
        case "inspect": {
            const s = getSession(target);
            const done = getHistory(target).map(h => `${h.id}×${h.times}${h.fails ? `/✖${h.fails}` : ""}${h.skipped ? "/skip" : ""}`);
            return player.sendMessage(`§6${target.name}§7${s.locked ? " §c[DATOS ILEGIBLES: solo lectura]" : ""}\n§7Activas: §f${JSON.stringify(s.state.a)}\n§7Seguida: §f${s.state.t ?? "-"} §7Flags: §f${(s.state.f ?? []).join(",") || "-"}\n§7Historial: §f${done.join(", ") || "-"}`);
        }
        case "assign": {
            if (!id) return player.sendMessage("§cMisión no encontrada. Usa §f!quest admin list");
            const r = acceptQuest(target, id, { force: true });
            return player.sendMessage(r.ok ? `§aMisión asignada a ${target.name}.` : r.message);
        }
        case "complete": {
            if (!id) return player.sendMessage("§cMisión no encontrada.");
            const node = args[5];
            if (node) return player.sendMessage(completeNode(target, id, node) ? `§aNodo '${node}' completado.` : "§cNodo o misión no encontrados (el jugador debe tenerla activa).");
            const view = getQuestView(target, id);
            if (!view) return player.sendMessage("§cEl jugador no tiene esa misión activa.");
            completeNode(target, id, view.def.root.id);
            if (getSession(target).state.a[id]?.r) finishQuest(target, id); // skip the NPC turn-in
            return player.sendMessage(`§aMisión '${id}' completada para ${target.name}.`);
        }
        case "fail":
            if (!id) return player.sendMessage("§cMisión no encontrada.");
            return player.sendMessage(failQuest(target, id, "admin") ? "§aMisión cancelada." : "§cEl jugador no la tiene activa.");
        case "reset": {
            if ((args[4] ?? "").toLowerCase() === "all") {
                let n = 0;
                for (const def of getAllQuests()) if (resetQuest(target, def.id)) n++;
                return player.sendMessage(`§aReiniciadas ${n} misiones de ${target.name}.`);
            }
            if (!id) return player.sendMessage("§cMisión no encontrada.");
            return player.sendMessage(resetQuest(target, id) ? "§aMisión reiniciada (estado e historial)." : "§7No había nada que reiniciar.");
        }
        default:
            return player.sendMessage("§cUso: !quest admin <list|validate|inspect|assign|complete|fail|reset|signal|test>");
    }
}
