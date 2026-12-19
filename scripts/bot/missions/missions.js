import { system, world } from "@minecraft/server";
import {
    RANKS, getRank, getPlayerData, savePlayerData, addPlayerXp, modifyReputation, announceRank,
    REP_MISSIONS_PER_POINT
} from "../data/playerDataUtils.js";
import { addReward } from "./rewards.js";
import { displayActionBar } from "../../utils/displayUtils.js";

// =====================================================================
// DAILY MISSIONS / MISIONES DIARIAS
//
// Each player has ONE active mission at a time. It is saved in the player's own dynamic
// property "mission:state" (JSON), so it survives restarts and reconnects:
//   { active: { missionId, progress, assigned } | null, next: <timestamp>, last: <missionId> }
// Cada jugador tiene UNA mision activa, guardada en la propiedad "mission:state" del jugador.
//
// Mission "type" values and where progress comes from:
//   mine, mineOre, mineDiamond (break blocks) | place (place blocks) | killMob, killBoss, killPlayer (entityDie)
//   move (distance walked) | eat (finish eating) | trade (earning coins) | clanEvent (no source yet)
// =====================================================================

const STATE_KEY = "mission:state";
const MISSION_LIFETIME_MS = 24 * 60 * 60 * 1000;   // a mission expires after 24h / expira a las 24h
const NEXT_MISSION_DELAY_MS = 60 * 1000;           // delay after completing one / espera tras completar
const ABANDON_DELAY_MS = 10 * 60 * 1000;           // delay after abandoning (no mission re-rolling) / espera tras abandonar
const CHECK_INTERVAL_TICKS = 20 * 30;              // expiry + assignment check / revision de expiracion
const SAVE_INTERVAL_TICKS = 20 * 5;                // progress is flushed to the player every 5s
const MOVE_INTERVAL_TICKS = 20 * 5;

export const missions = [
    { id: 1, description: "Minar 200 bloques", type: "mine", target: 200, rewardXP: 50, rewardGold: 25, minRank: "Plebeyo" },
    { id: 2, description: "Derrotar 25 mobs", type: "killMob", target: 25, rewardXP: 75, rewardGold: 30, minRank: "Plebeyo" },
    { id: 3, description: "Caminar 5000 bloques", type: "move", target: 5000, rewardXP: 60, rewardGold: 30, minRank: "Burgués" },
    // Was "Cocinar 50 alimentos": the API has no event for taking food out of a furnace, so it is now "eat".
    { id: 4, description: "Comer 30 alimentos", type: "eat", target: 30, rewardXP: 40, rewardGold: 20, minRank: "Burgués" },
    { id: 5, description: "Minar 50 bloques de mineral (carbón, hierro, etc.)", type: "mineOre", target: 50, rewardXP: 100, rewardGold: 50, minRank: "Noble",
        rewardItems: [{ v: "minecraft:iron_ingot", c: 8 }] },
    { id: 6, description: "Derrotar un jefe (Wither o Ender Dragon)", type: "killBoss", target: 1, rewardXP: 300, rewardGold: 150, minRank: "Caballero",
        rewardItems: [{ v: "minecraft:golden_apple", c: 2 }] },
    { id: 7, description: "Comerciar 1000 Ringcoins", type: "trade", target: 1000, rewardXP: 80, rewardGold: 50, minRank: "Noble" },
    { id: 8, description: "Construir 500 bloques", type: "place", target: 500, rewardXP: 100, rewardGold: 60, minRank: "Caballero" },
    { id: 9, description: "Recolectar 20 diamantes", type: "mineDiamond", target: 20, rewardXP: 150, rewardGold: 100, minRank: "Barón",
        rewardItems: [{ v: "minecraft:emerald", c: 5 }] },
    { id: 10, description: "Matar 10 jugadores (PvP)", type: "killPlayer", target: 10, rewardXP: 200, rewardGold: 120, minRank: "Conde" },
    { id: 11, description: "Participar en 3 eventos de clan", type: "clanEvent", target: 3, rewardXP: 300, rewardGold: 200, minRank: "Príncipe" }
];

// ---------------------------------------------------------------------
// State (cache in memory, saved on the player)
// ---------------------------------------------------------------------
const states = new Map(); // player.name -> state
const dirty = new Set();  // names whose state has unsaved progress

function loadState(player) {
    let state = states.get(player.name);
    if (state) return state;

    state = { active: null, next: 0, last: 0 };
    try {
        const raw = player.getDynamicProperty(STATE_KEY);
        if (typeof raw === "string") state = { ...state, ...JSON.parse(raw) };
    } catch (e) {
        console.warn(`[Missions] Could not read ${STATE_KEY} of ${player.name}: ${e}`);
    }
    states.set(player.name, state);
    return state;
}

function saveState(player) {
    const state = states.get(player.name);
    if (!state) return;
    try {
        player.setDynamicProperty(STATE_KEY, JSON.stringify(state));
        dirty.delete(player.name);
    } catch (e) {
        // e.g. read-only mode or the player is gone: stays dirty, retried on the next flush
    }
}

function getMission(id) {
    return missions.find(m => m.id === id);
}

function rankIndex(name) {
    return RANKS.findIndex(r => r.name === name);
}

export function getAvailableMissions(player) {
    const myRank = rankIndex(getRank(player).name);
    return missions.filter(m => rankIndex(m.minRank) <= myRank);
}

function describeProgress(mission, state) {
    return `§a${mission.description} §7[§e${Math.floor(state.active.progress)}§7/§e${mission.target}§7]`;
}

// ---------------------------------------------------------------------
// Assign / abandon / complete
// ---------------------------------------------------------------------
function assignMission(player, mission, automatic) {
    const state = loadState(player);
    state.active = { missionId: mission.id, progress: 0, assigned: Date.now() };
    state.last = mission.id;
    saveState(player);
    player.sendMessage(automatic
        ? `§aNueva misión asignada: §f${mission.description}\n§7Usa §f!mission§7 para ver tu progreso.`
        : `§aHas comenzado la misión: §f${mission.description}`);
}

function autoAssign(player) {
    const state = loadState(player);
    if (state.active || Date.now() < state.next) return;

    const available = getAvailableMissions(player);
    if (available.length === 0) return;
    // Avoid giving the same mission twice in a row when there are alternatives
    const pool = available.length > 1 ? available.filter(m => m.id !== state.last) : available;
    assignMission(player, pool[Math.floor(Math.random() * pool.length)], true);
}

export function startMission(player, missionId) {
    const mission = getMission(missionId);
    if (!mission) return player.sendMessage("§cMisión no encontrada.");

    if (rankIndex(mission.minRank) > rankIndex(getRank(player).name)) {
        return player.sendMessage(`§cNo tienes el rango necesario para esta misión (${mission.minRank}).`);
    }
    const state = loadState(player);
    if (state.active) return player.sendMessage("§cYa tienes una misión activa. Usa §f!mission abandonar§c para dejarla.");
    assignMission(player, mission, false);
}

function abandonMission(player) {
    const state = loadState(player);
    if (!state.active) return player.sendMessage("§7No tienes ninguna misión activa.");
    state.active = null;
    state.next = Date.now() + ABANDON_DELAY_MS;
    saveState(player);
    player.sendMessage(`§7Misión abandonada. Recibirás una nueva en ${Math.round(ABANDON_DELAY_MS / 60000)} minutos (o elige una con §f!mission <id>§7 ahora).`);
}

function completeMission(player, mission) {
    const state = loadState(player);

    // Clear the mission FIRST and save, so a crash can't pay it twice
    state.active = null;
    state.next = Date.now() + NEXT_MISSION_DELAY_MS;
    saveState(player);

    const data = getPlayerData(player);
    data.misiones += 1;
    savePlayerData(player, data);

    player.sendMessage(`§a¡Misión completada! §7(${mission.description})`);
    // Money, xp (with level-ups) and items go through the rewards system. Items that don't
    // fit in the inventory are dropped at the player's feet.
    addReward(player, {
        reason: `Misión: ${mission.description}`,
        money: mission.rewardGold,
        xp: mission.rewardXP,
        item: mission.rewardItems,
        immediate: true,
    });

    // Reputation: +1 every REP_MISSIONS_PER_POINT missions; a bad reputation recovers faster (+1 per mission)
    const fresh = getPlayerData(player);
    if (fresh.reputation < 0 || fresh.misiones % REP_MISSIONS_PER_POINT === 0) {
        if (fresh.reputation < 3) modifyReputation(player, 1);
    }
    announceRank(player);
}

// ---------------------------------------------------------------------
// Progress
// ---------------------------------------------------------------------
export function updateMissionProgress(player, type, amount) {
    if (!player || !(amount > 0)) return;
    if (typeof player.getGameMode === "function" && player.getGameMode() === "Creative") return; // no creative farming

    const state = loadState(player);
    if (!state.active) return;
    const mission = getMission(state.active.missionId);
    if (!mission) { // mission was removed from the list: drop it
        state.active = null;
        saveState(player);
        return;
    }
    if (mission.type !== type) return;

    state.active.progress += amount;
    if (state.active.progress >= mission.target) {
        completeMission(player, mission);
        return;
    }
    dirty.add(player.name);
    displayActionBar(player, `§bMisión: ${describeProgress(mission, state)}`);
}

// ---------------------------------------------------------------------
// !mission command
// ---------------------------------------------------------------------
export function mission(player, args) {
    const sub = (args[1] ?? "").toLowerCase();
    const state = loadState(player);

    if (sub === "abandonar" || sub === "abandon" || sub === "cancel") return abandonMission(player);

    if (sub === "" || sub === "lista" || sub === "list") {
        if (state.active && sub === "") {
            const m = getMission(state.active.missionId);
            if (m) {
                const left = Math.max(0, state.active.assigned + MISSION_LIFETIME_MS - Date.now());
                player.sendMessage(`§bTu misión activa:\n  §a${m.description}\n  §aProgreso: §e${Math.floor(state.active.progress)}§7/§e${m.target}\n  §aRecompensa: §d${m.rewardXP}xp §6${m.rewardGold} Ringcoins${m.rewardItems ? " §b+ objetos" : ""}\n  §7Expira en ${Math.ceil(left / 3600000)}h §8(!mission abandonar)`);
                return;
            }
        }
        if (!state.active && sub === "" && Date.now() < state.next) {
            player.sendMessage(`§7Tu próxima misión llegará en ${Math.ceil((state.next - Date.now()) / 1000)} segundos. También puedes elegir una con §f!mission <id>§7.`);
        }
        const list = getAvailableMissions(player).map(m => `§fID ${m.id}: §7${m.description} §8(${m.minRank})`);
        player.sendMessage(`§bMisiones disponibles para ti:\n${list.join("\n")}\n§7Uso: §f!mission <id>`);
        return;
    }

    const id = parseInt(sub);
    if (isNaN(id)) return player.sendMessage("§cUso: !mission [lista | <id> | abandonar]");
    startMission(player, id);
}

// ---------------------------------------------------------------------
// Lifecycle: join, expiry, periodic save
// ---------------------------------------------------------------------
world.afterEvents.playerSpawn.subscribe(({ player, initialSpawn }) => {
    if (!initialSpawn) return;
    // Reading dynamic properties right on spawn can fail: wait a moment
    system.runTimeout(() => {
        try {
            const state = loadState(player);
            if (state.active && Date.now() - state.active.assigned > MISSION_LIFETIME_MS) {
                state.active = null;
                saveState(player);
                player.sendMessage("§cTu misión diaria expiró mientras no estabas.");
            }
            if (state.active) {
                const m = getMission(state.active.missionId);
                if (m) player.sendMessage(`§bMisión activa: ${describeProgress(m, state)}`);
            }
            autoAssign(player);
        } catch (e) { /* player left */ }
    }, 20 * 8);
});

world.beforeEvents.playerLeave?.subscribe(({ player }) => {
    // Best effort: flush progress if the API allows it here; otherwise the 5s flush covers us
    if (dirty.has(player.name)) saveState(player);
});
world.afterEvents.playerLeave.subscribe(({ playerName }) => {
    states.delete(playerName);
    dirty.delete(playerName);
    lastPos.delete(playerName);
});

system.runInterval(() => {
    for (const player of world.getAllPlayers()) {
        if (dirty.has(player.name)) saveState(player);
    }
}, SAVE_INTERVAL_TICKS);

system.runInterval(() => {
    for (const player of world.getAllPlayers()) {
        const state = states.get(player.name);
        if (!state) continue; // not loaded yet (just joined)
        if (state.active && Date.now() - state.active.assigned > MISSION_LIFETIME_MS) {
            state.active = null;
            saveState(player);
            player.sendMessage("§cTu misión diaria ha expirado.");
        }
        autoAssign(player);
    }
}, CHECK_INTERVAL_TICKS);

// ---------------------------------------------------------------------
// Sources of progress
// ---------------------------------------------------------------------

// Break blocks: mine / mineOre / mineDiamond
world.afterEvents.playerBreakBlock.subscribe(event => {
    const player = event.player;
    const block = event.brokenBlockPermutation.type.id;
    updateMissionProgress(player, "mine", 1);
    if (block.endsWith("_ore") || block === "minecraft:ancient_debris") updateMissionProgress(player, "mineOre", 1);
    if (block === "minecraft:diamond_ore" || block === "minecraft:deepslate_diamond_ore") {
        updateMissionProgress(player, "mineDiamond", 1);
    }
});

// Place blocks
world.afterEvents.playerPlaceBlock.subscribe(event => {
    updateMissionProgress(event.player, "place", 1);
});

// Eat food
world.afterEvents.itemCompleteUse.subscribe(event => {
    if (event.source?.typeId !== "minecraft:player") return;
    updateMissionProgress(event.source, "eat", 1);
});

// Kills. This is the ONLY place that counts kills (before, missions.js counted every HIT
// and stats.js crashed on a missing import, so progress was wrong or never arrived).
// Solo aqui se cuentan las muertes (antes se contaba cada golpe).
const NOT_A_MOB = new Set([
    "minecraft:armor_stand", "minecraft:item", "minecraft:xp_orb", "minecraft:minecart", "minecraft:chest_minecart",
    "minecraft:hopper_minecart", "minecraft:tnt_minecart", "minecraft:furnace_minecart", "minecraft:boat",
    "minecraft:chest_boat", "minecraft:arrow", "minecraft:snowball", "minecraft:egg", "minecraft:ender_pearl",
    "minecraft:falling_block", "minecraft:tnt", "minecraft:fishing_hook",
]);

world.afterEvents.entityDie.subscribe(event => {
    const killer = event.damageSource.damagingEntity;
    const victim = event.deadEntity;
    if (killer?.typeId !== "minecraft:player" || killer.id === victim.id) return;
    if (killer.getGameMode() === "Creative") return;

    if (victim.typeId === "minecraft:player") {
        const data = getPlayerData(killer);
        data.kills = (data.kills || 0) + 1;
        savePlayerData(killer, data);
        updateMissionProgress(killer, "killPlayer", 1);
        return;
    }
    if (NOT_A_MOB.has(victim.typeId)) return;

    updateMissionProgress(killer, "killMob", 1);
    if (victim.typeId === "minecraft:wither" || victim.typeId === "minecraft:ender_dragon") {
        updateMissionProgress(killer, "killBoss", 1);
        const data = getPlayerData(killer);
        data.events = (data.events || 0) + 1;
        savePlayerData(killer, data);
    }
    addPlayerXp(killer, 5, "derrotar un enemigo");
});

// Distance walked: sampled every 5s, teleports and long jumps are ignored.
const lastPos = new Map(); // name -> { x, z, dim, carry }
system.runInterval(() => {
    for (const player of world.getAllPlayers()) {
        const loc = player.location;
        const dim = player.dimension.id;
        const prev = lastPos.get(player.name);
        const now = { x: loc.x, z: loc.z, dim, carry: prev?.carry ?? 0 };
        lastPos.set(player.name, now);
        if (!prev || prev.dim !== dim) continue;

        const d = Math.hypot(loc.x - prev.x, loc.z - prev.z);
        if (d < 0.5 || d > 150) continue; // standing still / teleport (elytra tops out ~35 blocks in 5s)
        now.carry += d;

        if (now.carry >= 10) {
            const whole = Math.floor(now.carry);
            now.carry -= whole;
            const data = getPlayerData(player);
            data.distance = (data.distance || 0) + whole;
            savePlayerData(player, data);
            updateMissionProgress(player, "move", whole);
        }
    }
}, MOVE_INTERVAL_TICKS);
