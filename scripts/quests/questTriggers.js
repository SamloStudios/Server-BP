import { world, system, EquipmentSlot } from "@minecraft/server";
import { signal, pollPlayer, onJoin } from "./questEngine.js";
import { hasSession, getSession } from "./questState.js";
import { POLL_GATHER_TICKS, POLL_ZONE_TICKS, JOIN_DELAY_TICKS } from "./questConfig.js";

// =====================================================================
// TRIGGER SOURCES
// One subscription per Minecraft event; each one is translated into a normalized signal
// and sent to quest engine, which only looks at the player's ACTIVE tasks.
// Una suscripcion por evento; se traduce a una senal normalizada para el motor.
//   Entity-bound : entity.interact, entity.kill
//   Block-bound  : block.break, block.place, block.interact
//   Process-bound: zone / inventory pollers, timers, custom script calls, NPC connector
// All of them are AFTER events, so saving quest data is always allowed.
// =====================================================================

function heldItem(player) {
    try {
        return player.getComponent("minecraft:equippable")?.getEquipmentSlot(EquipmentSlot.Mainhand)?.getItem()?.typeId;
    } catch (e) {
        return undefined;
    }
}

function safeTags(entity) {
    try { return entity.getTags(); } catch (e) { return []; }
}

// ---------- Block-bound ----------
world.afterEvents.playerBreakBlock.subscribe(e => {
    signal(e.player, "block.break", {
        type: e.brokenBlockPermutation.type.id,
        location: e.block.location,
        dimension: e.dimension.id,
        held: e.itemStackBeforeBreak?.typeId,
    });
});

world.afterEvents.playerPlaceBlock.subscribe(e => {
    signal(e.player, "block.place", {
        type: e.block.typeId,
        location: e.block.location,
        dimension: e.dimension.id,
        held: e.block.typeId,
    });
});

world.afterEvents.playerInteractWithBlock.subscribe(e => {
    if (e.isFirstEvent === false) return; // the event repeats while the button is held
    signal(e.player, "block.interact", {
        type: e.block.typeId,
        location: e.block.location,
        dimension: e.block.dimension.id,
        held: (e.beforeItemStack ?? e.itemStack)?.typeId,
    });
});

// ---------- Entity-bound ----------
world.afterEvents.playerInteractWithEntity.subscribe(e => {
    const t = e.target;
    signal(e.player, "entity.interact", {
        type: t.typeId,
        nameTag: t.nameTag,
        tags: safeTags(t),
        entity: t,
        location: t.location,
        dimension: t.dimension.id,
        held: (e.beforeItemStack ?? e.itemStack)?.typeId,
    });
});

world.afterEvents.entityDie.subscribe(e => {
    const killer = e.damageSource.damagingEntity;
    if (killer?.typeId !== "minecraft:player" || killer.id === e.deadEntity.id) return;
    const dead = e.deadEntity;
    let data;
    try {
        data = {
            type: dead.typeId,
            nameTag: dead.nameTag,
            tags: safeTags(dead),
            entity: dead,
            location: dead.location,
            dimension: dead.dimension.id,
            held: heldItem(killer),
        };
    } catch (err) {
        return; // entity already gone
    }
    signal(killer, "entity.kill", data);
});

// ---------- Process / script-bound ----------

/**
 * Custom signal from code:   signalCustom(player, "bank_alarm")
 * or from a command block:   /execute as @a[x=..,y=..,z=..,r=5] run scriptevent quest:signal bank_alarm
 */
export function signalCustom(player, name, extra = {}) {
    signal(player, "custom", { name, location: player.location, dimension: player.dimension.id, ...extra });
}

system.afterEvents.scriptEventReceive.subscribe(e => {
    if (e.id !== "quest:signal") return;
    const player = e.sourceEntity?.typeId === "minecraft:player" ? e.sourceEntity : undefined;
    if (!player) return console.warn("[Quests] quest:signal must run AS a player: /execute as @a run scriptevent quest:signal <name>");
    signalCustom(player, e.message.trim());
});

// Pollers: they only do work for players that actually have such a task active.
system.runInterval(() => {
    for (const player of world.getAllPlayers()) {
        if (hasSession(player) && getSession(player).pollGather) {
            try { pollPlayer(player, "gather"); } catch (e) { console.warn(`[Quests] gather poll failed: ${e}`); }
        }
    }
}, POLL_GATHER_TICKS);

system.runInterval(() => {
    for (const player of world.getAllPlayers()) {
        if (hasSession(player) && getSession(player).pollZone) {
            try { pollPlayer(player, "zone"); } catch (e) { console.warn(`[Quests] zone poll failed: ${e}`); }
        }
    }
}, POLL_ZONE_TICKS);

// Join: validate stored state against the current definitions, start the tutorial.
world.afterEvents.playerSpawn.subscribe(({ player, initialSpawn }) => {
    if (!initialSpawn) return;
    system.runTimeout(() => {
        try { onJoin(player); } catch (e) { console.warn(`[Quests] onJoin failed for ${player?.name}: ${e}`); }
    }, JOIN_DELAY_TICKS);
});
