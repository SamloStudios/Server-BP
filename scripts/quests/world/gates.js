import { world, system } from "@minecraft/server";
import { inArea } from "../questTasks.js";
import { hasFlag } from "../questEngine.js";
import { resolveLocation } from "./pointRegistry.js";
import { flashActionBar } from "../../utils/hud.js";

// =====================================================================
// ZONE GATES - an area that only opens for players who have a quest flag.
// Barreras de zona: el area solo se abre para quien tiene la bandera. Es POR JUGADOR
// (un muro de bloques seria igual para todos). Quien entra sin permiso vuelve al punto de salida.
//
//   registerGate({
//     id: "lair_inner",
//     area: { x1, x2, z1, z2, y1?, y2? } | { x, y?, z, radius },
//     dimension: "overworld",
//     flag: "christmas26_crystals_done"  (or flags: [..] = all of them),
//     exit: "lair_gate"   // point / location id where they are sent back, or { x, y, z }
//     message: "§cUna fuerza te impide avanzar..."
//   })
// Admins (tag "admin") pass freely. Checked every 10 ticks, only for players near a gate's area.
// =====================================================================

const gates = new Map();
const lastNotice = new Map(); // player.id -> tick

export function registerGate(gate) {
    if (!gate?.id || !gate.area || !(gate.flag || gate.flags) || !gate.exit) {
        return console.warn(`[Quests] gate '${gate?.id}' needs id, area, flag(s) and exit`);
    }
    gates.set(gate.id, gate);
}

export function getGates() {
    return [...gates.values()];
}

const dimOf = (g) => !g.dimension ? "minecraft:overworld" : g.dimension.includes(":") ? g.dimension : `minecraft:${g.dimension}`;

system.runInterval(() => {
    if (gates.size === 0) return;
    for (const player of world.getAllPlayers()) {
        if (player.hasTag("admin")) continue;
        for (const g of gates.values()) {
            if (player.dimension.id !== dimOf(g) || !inArea(g.area, player.location)) continue;
            const needed = g.flags ?? [g.flag];
            if (needed.every(f => hasFlag(player, f))) continue;
            try {
                const l = resolveLocation(g.exit, dimOf(g));
                player.teleport({ x: l.x, y: l.y, z: l.z }, { dimension: world.getDimension(l.dimension) });
                const now = system.currentTick;
                if (now - (lastNotice.get(player.id) ?? -100) > 40) {
                    lastNotice.set(player.id, now);
                    flashActionBar(player, g.message ?? "§cAún no puedes pasar por aquí.", 60);
                }
            } catch (e) {
                console.warn(`[Quests] gate '${g.id}' could not move ${player.name}: ${e}`);
            }
        }
    }
}, 10);

world.afterEvents.playerLeave.subscribe(({ playerId }) => lastNotice.delete(playerId));
