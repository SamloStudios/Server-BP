import { world, system } from "@minecraft/server";
import { claimManager as manager } from "./claimManager.js";
import { checkClaimAction } from "./claimProtection.js";
import { displayActionBar } from "../utils/displayUtils.js";
import { BREAKABLE_ENTITIES } from "./claimConfig.js";

// =====================================================================
// ENTITY GUARD - armor stands, minecarts, boats, paintings... have no health,
// so beforeEvents.entityHurt can't cancel the hit. We can't cancel the removal either
// (beforeEvents.entityRemove has no cancel), so we UNDO it:
//   1. afterEvents.entityHitEntity / projectileHitEntity  -> who hit what, and when
//   2. beforeEvents.entityRemove                           -> snapshot of the entity being removed
//   3. a few ticks later: if a player without permission hit it, respawn it from the snapshot
//      and delete the item drops that appeared around it.
//
// GUARDIA DE ENTIDADES - estas entidades no tienen vida, asi que entityHurt no sirve.
// No se puede cancelar la eliminacion, asi que se DESHACE: se guarda una copia al
// eliminarse, y si un jugador sin permiso la golpeo, se vuelve a crear y se borran los drops.
//
// Known limits: the restored entity has a NEW id; boat wood type and armor stand pose are not kept.
// =====================================================================

const RESOLVE_DELAY = 3;        // ticks to wait so the hit AND the removal events have both arrived
const MATCH_TICKS = 10;          // a hit and a removal this close in time belong together
const FALLBACK_RADIUS = 8;      // hit target already invalid: match by the attacker's position instead
const DROP_RADIUS = 4;

const hits = [];                // { tick, targetId, attackerId, attacker, attackerLoc, dim }
const removals = [];            // { tick, snap }
const recentItems = [];         // { tick, entity } item entities spawned lately
let resolving = false;

const isPlayer = (e) => e?.typeId === "minecraft:player";
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

function tryGet(fn, fallback) {
    try { return fn(); } catch (e) { return fallback; }
}

// ---------------------------------------------------------------------
// 1. Hits
// ---------------------------------------------------------------------
function recordHit(attacker, target) {
    if (!isPlayer(attacker) || !target) return;
    const typeId = tryGet(() => target.typeId);
    if (typeId !== undefined && !BREAKABLE_ENTITIES.includes(typeId)) return;
    hits.push({
        tick: system.currentTick,
        targetId: tryGet(() => target.id),
        attacker,
        attackerLoc: tryGet(() => ({ ...attacker.location })),
        dim: tryGet(() => attacker.dimension.id),
    });
    schedule();
}

world.afterEvents.entityHitEntity.subscribe((e) => recordHit(e.damagingEntity, e.hitEntity));

world.afterEvents.projectileHitEntity.subscribe((e) => {
    const hit = tryGet(() => e.getEntityHit()?.entity);
    recordHit(e.source, hit);
});

// ---------------------------------------------------------------------
// 2. Removals (snapshot while the entity is still readable)
// ---------------------------------------------------------------------
function snapshot(entity) {
    const snap = {
        id: entity.id,
        typeId: entity.typeId,
        dim: entity.dimension.id,
        loc: { ...entity.location },
        rot: tryGet(() => ({ ...entity.getRotation() })),
        nameTag: tryGet(() => entity.nameTag, ""),
        tags: tryGet(() => entity.getTags(), []),
        props: {},
        equipment: {},
        items: [],
    };
    for (const key of tryGet(() => entity.getDynamicPropertyIds(), [])) {
        const v = tryGet(() => entity.getDynamicProperty(key));
        if (v !== undefined && typeof v !== "object") snap.props[key] = v;
    }
    const eq = tryGet(() => entity.getComponent("minecraft:equippable"));
    if (eq) {
        for (const slot of ["Head", "Chest", "Legs", "Feet", "Mainhand", "Offhand"]) {
            const item = tryGet(() => eq.getEquipment(slot));
            if (item) snap.equipment[slot] = item.clone();
        }
    }
    const inv = tryGet(() => entity.getComponent("minecraft:inventory")?.container);
    if (inv) {
        for (let i = 0; i < inv.size; i++) {
            const item = tryGet(() => inv.getItem(i));
            if (item) snap.items.push({ slot: i, item: item.clone() });
        }
    }
    return snap;
}

world.beforeEvents.entityRemove.subscribe((e) => {
    const entity = e.removedEntity;
    const typeId = tryGet(() => entity.typeId);
    if (!typeId || !BREAKABLE_ENTITIES.includes(typeId)) return;
    // A hit needs a player within reach; unloads / despawns / commands with nobody nearby are ignored.
    // (The hit event can arrive before or after this one, so we can't require it to exist yet.)
    const loc = tryGet(() => entity.location);
    const dimId = tryGet(() => entity.dimension.id);
    if (!loc || !world.getAllPlayers().some(p => p.dimension.id === dimId && dist(p.location, loc) <= FALLBACK_RADIUS)) return;
    try {
        removals.push({ tick: system.currentTick, snap: snapshot(entity) });
        schedule();
    } catch (err) {
        console.warn(`[ClaimGuard] snapshot failed for ${typeId}: ${err}`);
    }
});

// ---------------------------------------------------------------------
// Item drops that appear right after the removal
// ---------------------------------------------------------------------
world.afterEvents.entitySpawn.subscribe((e) => {
    if (e.entity?.typeId !== "minecraft:item") return;
    recentItems.push({ tick: system.currentTick, entity: e.entity });
});

// ---------------------------------------------------------------------
// 3. Resolve
// ---------------------------------------------------------------------
function schedule() {
    if (resolving) return;
    resolving = true;
    system.runTimeout(() => {
        resolving = false;
        try { resolve(); } catch (e) { console.warn(`[ClaimGuard] resolve failed: ${e}`); }
    }, RESOLVE_DELAY);
}

function findHit(snap, tick) {
    let best;
    for (const h of hits) {
        if (Math.abs(h.tick - tick) > MATCH_TICKS) continue;
        if (h.targetId !== undefined) {
            if (h.targetId === snap.id) return h;
            continue;
        }
        if (h.dim === snap.dim && h.attackerLoc && dist(h.attackerLoc, snap.loc) <= FALLBACK_RADIUS) best = h;
    }
    return best;
}

function expectedDrop(typeId, snap) {
    if (/(boat|minecart|armor_stand|painting|item_frame)$/.test(typeId)) return true;
    if (Object.values(snap.equipment).some(i => i.typeId === typeId)) return true;
    return snap.items.some(e => e.item.typeId === typeId);
}

function restore(snap, culprit) {
    const dimension = world.getDimension(snap.dim);

    // Remove the drops of the destroyed entity first
    for (const { entity } of recentItems) {
        const ok = tryGet(() => entity.isValid, false);
        if (!ok) continue;
        if (entity.dimension.id !== snap.dim || dist(entity.location, snap.loc) > DROP_RADIUS) continue;
        const typeId = tryGet(() => entity.getComponent("minecraft:item")?.itemStack?.typeId);
        if (typeId && expectedDrop(typeId, snap)) tryGet(() => entity.remove());
    }

    const entity = dimension.spawnEntity(snap.typeId, snap.loc);
    if (snap.rot) tryGet(() => entity.setRotation(snap.rot));
    if (snap.nameTag) tryGet(() => { entity.nameTag = snap.nameTag; });
    for (const tag of snap.tags) tryGet(() => entity.addTag(tag));
    for (const [k, v] of Object.entries(snap.props)) tryGet(() => entity.setDynamicProperty(k, v));
    const eq = tryGet(() => entity.getComponent("minecraft:equippable"));
    if (eq) for (const [slot, item] of Object.entries(snap.equipment)) tryGet(() => eq.setEquipment(slot, item));
    const inv = tryGet(() => entity.getComponent("minecraft:inventory")?.container);
    if (inv) for (const { slot, item } of snap.items) tryGet(() => inv.setItem(slot, item));

    if (tryGet(() => culprit.isValid, false)) displayActionBar(culprit, "§cEsta zona está protegida: no puedes romper esto.");
}

function resolve() {
    const now = system.currentTick;
    const pendingRemovals = removals.splice(0);

    for (const { tick, snap } of pendingRemovals) {
        const hit = findHit(snap, tick);
        if (!hit) continue;
        const attacker = hit.attacker;
        if (!tryGet(() => attacker.isValid, false)) continue;
        if (attacker.hasTag("admin")) continue;
        if (!manager.hasClaims()) continue;

        // Same rule as breaking a block in that spot
        const allowed = checkClaimAction(attacker, snap.loc, snap.dim, "break_blocks", true);
        if (allowed) continue;
        try {
            restore(snap, attacker);
        } catch (e) {
            console.warn(`[ClaimGuard] could not restore ${snap.typeId}: ${e}`);
        }
    }

    // Prune old records
    for (const list of [hits, recentItems]) {
        while (list.length && now - list[0].tick > 50) list.shift();
    }
}
