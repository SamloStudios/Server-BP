import { world, system } from "@minecraft/server";
import { ModalFormData } from "@minecraft/server-ui";
import { showForm } from "../utils/forms.js";
import { addPoint, removePoint, getPointAt, listPoints, listPools } from "./world/pointRegistry.js";

// =====================================================================
// QUEST WAND (admin item "quests:wand")
//   Use on a block   : applies the current mode to that block
//   Use in the air   : opens the settings form (mode + group / name)
//   While held       : registered points near you glow with particles (only you see them)
// Modes:
//   break : the block gives credit when a player BREAKS it, and it is NOT destroyed (gadgets, warp fragments)
//   use   : the block gives credit when a player RIGHT-CLICKS it (levers, doors, buttons)
//   loc   : saves YOUR position and rotation under a name (arena, market gate, NPC spots)
//   remove: unregisters the block you click
// Block states (facing / rotation) are stored so the block can be rebuilt exactly.
// Varita de admin: ver arriba. Los puntos NUNCA se consumen.
// =====================================================================

const MODES = [
    { id: "break", label: "Romper da crédito (el bloque se queda)" },
    { id: "use", label: "Clic derecho da crédito (palanca, puerta)" },
    { id: "loc", label: "Ubicación con nombre (tu posición y rotación)" },
    { id: "remove", label: "Quitar punto (clic en el bloque)" },
];
const SETTINGS_KEY = "quest:wand";
const lastUse = new Map(); // player.id -> tick

function getSettings(player) {
    try {
        const raw = player.getDynamicProperty(SETTINGS_KEY);
        if (raw) return { mode: "break", pool: "", ...JSON.parse(raw) };
    } catch (e) { /* use defaults */ }
    return { mode: "break", pool: "" };
}

function saveSettings(player, s) {
    player.setDynamicProperty(SETTINGS_KEY, JSON.stringify(s));
}

async function openSettings(player) {
    const s = getSettings(player);
    const pools = [...listPools().entries()].map(([k, n]) => `${k} (${n})`).join(", ") || "ninguno";
    const form = new ModalFormData()
        .title("§dVarita de Misiones")
        .dropdown("Modo", MODES.map(m => m.label), { defaultValueIndex: Math.max(0, MODES.findIndex(m => m.id === s.mode)) })
        .textField(`Grupo (o nombre si es ubicación)\n§7Existentes: ${pools}`, "gadgets", { defaultValue: s.pool });
    const res = await showForm(player, form);
    if (res.canceled) return;
    const [modeIdx, pool] = res.formValues;
    const next = { mode: MODES[modeIdx].id, pool: String(pool ?? "").trim().toLowerCase().replace(/\s+/g, "_") };
    saveSettings(player, next);
    player.sendMessage(`§dVarita: §fmodo ${next.mode}§d, grupo/nombre §f${next.pool || "(vacío)"}`);
}

function useOn(player, block) {
    const s = getSettings(player);
    const dim = block.dimension.id;

    if (s.mode === "remove") {
        const p = getPointAt(block.location, dim);
        if (!p) return player.sendMessage("§7Ese bloque no es un punto registrado.");
        removePoint(p.id);
        return player.sendMessage(`§aPunto quitado: §f${p.id}`);
    }
    if (!s.pool) return player.sendMessage("§eElige un grupo o nombre: usa la varita en el aire.");

    if (s.mode === "loc") {
        const r = addPoint({ pool: s.pool, m: "loc", d: dim, x: player.location.x, y: player.location.y, z: player.location.z, r: { ...player.getRotation() } });
        return player.sendMessage(r.ok ? `§aUbicación guardada: §f${r.point.id} §7(${r.point.x}, ${r.point.y}, ${r.point.z})` : r.message);
    }

    let states = {};
    try { states = block.permutation.getAllStates(); } catch (e) { /* no states */ }
    const r = addPoint({ pool: s.pool, m: s.mode, d: dim, x: block.location.x, y: block.location.y, z: block.location.z, t: block.typeId, st: states });
    if (!r.ok) return player.sendMessage(r.message);
    const n = listPoints({ pool: s.pool }).length;
    player.sendMessage(`§aRegistrado §f${r.point.id} §7(${s.mode}, ${block.typeId.replace("minecraft:", "")}) §a— ${n} en el grupo.`);
}

// ---- item component ----
export const QuestWandItem = {
    onUse(event) {
        const player = event.source;
        if (!player?.hasTag("admin")) return;
        openSettings(player);
    },
    onUseOn(event) {
        const player = event.source;
        if (!player?.hasTag("admin")) return player?.sendMessage("§cSolo los administradores pueden usar esto.");
        const now = system.currentTick;
        if (now - (lastUse.get(player.id) ?? -10) < 5) return; // the event can fire twice per click
        lastUse.set(player.id, now);
        const block = event.block;
        system.run(() => {
            try { useOn(player, block); } catch (e) { console.warn(`[Quests] wand error: ${e}`); }
        });
    },
};

// ---- show nearby points to whoever holds the wand ----
const PARTICLE = { break: "minecraft:villager_happy", use: "minecraft:blue_flame_particle", loc: "minecraft:endrod" };

system.runInterval(() => {
    for (const player of world.getAllPlayers()) {
        let held;
        try { held = player.getComponent("minecraft:equippable")?.getEquipment("Mainhand")?.typeId; } catch (e) { continue; }
        if (held !== "quests:wand") continue;
        let shown = 0;
        for (const p of listPoints()) {
            if (p.d !== player.dimension.id) continue;
            if (Math.abs(p.x - player.location.x) > 24 || Math.abs(p.z - player.location.z) > 24) continue;
            if (shown++ >= 60) break;
            try {
                player.spawnParticle(PARTICLE[p.m] ?? PARTICLE.break, p.m === "loc" ? { x: p.x, y: p.y + 1, z: p.z } : { x: p.x + 0.5, y: p.y + 1.1, z: p.z + 0.5 });
            } catch (e) { /* unloaded */ }
        }
    }
}, 20);

world.afterEvents.playerLeave.subscribe(({ playerId }) => lastUse.delete(playerId));
