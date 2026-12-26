import { world, system, EquipmentSlot } from "@minecraft/server";
import { signal, pollPlayer, onJoin } from "./questEngine.js";
import { hasSession, getSession } from "./questState.js";
import { POLL_GATHER_TICKS, POLL_ZONE_TICKS, JOIN_DELAY_TICKS, TEST_TAG } from "./questConfig.js";
import { getPointAt } from "./world/pointRegistry.js";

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

// ---------- Registered world points (never consumed) ----------
function signalPoint(player, point, held) {
    signal(player, "point.use", {
        pointId: point.id, pool: point.pool, location: { x: point.x, y: point.y, z: point.z },
        dimension: point.d, held,
    });
}

// "break" points: the block is NOT broken, breaking it gives credit instead (before event: we can cancel).
// Admins break normally (to build / fix), unless they carry the test tag.
world.beforeEvents.playerBreakBlock.subscribe(e => {
    const point = getPointAt(e.block.location, e.block.dimension.id);
    if (!point || point.m !== "break") return;
    const player = e.player;
    if (player.hasTag("admin") && !player.hasTag(TEST_TAG)) {
        system.run(() => { try { player.sendMessage(`§eEse bloque es un punto registrado (§f${point.id}§e) y ahora está roto: quítalo con la varita o restáuralo.`); } catch (err) { /* left */ } });
        return;
    }
    e.cancel = true;
    const held = e.itemStack?.typeId;
    system.run(() => {
        try { signalPoint(player, point, held); } catch (err) { console.warn(`[Quests] point signal failed: ${err}`); }
    });
});

world.afterEvents.playerInteractWithBlock.subscribe(e => {
    if (e.isFirstEvent === false) return; // the event repeats while the button is held
    const point = getPointAt(e.block.location, e.block.dimension.id);
    if (point && point.m === "use") signalPoint(e.player, point, (e.beforeItemStack ?? e.itemStack)?.typeId);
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
