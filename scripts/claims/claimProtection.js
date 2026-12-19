import { world, system } from "@minecraft/server";
import { claimManager as manager } from "./claimManager.js";
import { displayActionBar } from "../utils/displayUtils.js";
import { modifyReputation, REP_PLAYER_KILL_PENALTY } from "../bot/data/playerDataUtils.js";
import {
    CONTAINER_PATTERNS, CONTAINER_EXCLUDE, INTERACT_PATTERNS, MAGIC_BLOCKS,
    PLACE_ITEM_PATTERNS, PROTECTED_ENTITIES, SERVER_OWNER
} from "./claimConfig.js";

// =====================================================================
// PROTECTION - everything that decides "can this player do this here?"
// Admins (tag "admin") bypass everything. Creative mode no longer bypasses.
// PROTECCION - todo lo que decide "puede este jugador hacer esto aqui?"
// Los admins (tag "admin") se saltan todo. Creativo YA NO se salta los claims.
// =====================================================================

const VERBS = {
    break_blocks: "romper bloques",
    place_blocks: "colocar bloques",
    interact: "usar esto",
    open_chest: "abrir contenedores",
    magic: "usar magia",
    kill_neutral: "dañar animales",
    kill_hostiles: "dañar mobs",
};

/** "oak_door" matches "door", "bedrock" does NOT match "bed". */
function matches(typeId, patterns) {
    const name = typeId.includes(":") ? typeId.split(":").pop() : typeId;
    return patterns.some(p => name === p || name.endsWith("_" + p));
}

/** Which claim permission does right-clicking this block need? (null = none) */
export function getBlockInteractionPermission(typeId) {
    if (MAGIC_BLOCKS.includes(typeId)) return "magic";
    if (CONTAINER_EXCLUDE.includes(typeId)) return null;
    if (matches(typeId, CONTAINER_PATTERNS)) return "open_chest";
    if (matches(typeId, INTERACT_PATTERNS)) return "interact";
    return null;
}

/** Items that place something (buckets, spawn eggs...) count as "place_blocks". */
export function isPlacingItem(typeId) {
    return !!typeId && matches(typeId, PLACE_ITEM_PATTERNS);
}

export function isGavelItem(typeId) {
    return typeId === "claims:gavel" || typeId === "claims:admin_gavel";
}

function denyText(claim, perm) {
    const owner = claim.getOwner();
    const who = (!owner || owner === SERVER_OWNER) ? "Esta zona está protegida" : `Terreno de ${owner}`;
    return `§c${who}: no puedes ${VERBS[perm] ?? "hacer eso"}.`;
}

/**
 * Check a player action at a location. Shows an action bar message when denied.
 * @returns {boolean} true = allowed
 */
export function checkClaimAction(player, location, dimensionId, perm, silent = false) {
    if (player.hasTag("admin")) return true;
    const claim = manager.getEffectiveClaim(location, dimensionId);
    if (!claim) return true;
    if (claim.isAllowed(player, perm)) return true;
    if (!silent) displayActionBar(player, denyText(claim, perm));
    return false;
}

/** For explosions: may blocks at this location be destroyed? */
export function canExplodeAt(location, dimensionId) {
    const claim = manager.getEffectiveClaim(location, dimensionId);
    return !claim || claim.getPermission("explosions");
}

// =====================================================================
// INTERACTION WITH PROTECTED ENTITIES (armor stands, item frames...)
// =====================================================================
if (world.beforeEvents.playerInteractWithEntity) {
    world.beforeEvents.playerInteractWithEntity.subscribe((event) => {
        const { player, target } = event;
        if (!PROTECTED_ENTITIES.includes(target.typeId)) return;
        if (!checkClaimAction(player, target.location, target.dimension.id, "interact")) event.cancel = true;
    });
}

// =====================================================================
// COMBAT: kill_players / kill_hostiles / kill_neutral
// =====================================================================

function isPlayer(entity) {
    return entity?.typeId === "minecraft:player";
}

function isHostile(entity) {
    try {
        return !!entity.getComponent("minecraft:type_family")?.hasTypeFamily("monster");
    } catch (e) {
        return false;
    }
}

/**
 * Decide whether `attacker` may hurt `victim`.
 * @returns {string|undefined} a message if it must be blocked, otherwise undefined
 */
function evaluateHurt(attacker, victim) {
    if (!isPlayer(attacker) || attacker.hasTag("admin")) return undefined;
    if (attacker.id === victim.id) return undefined;

    if (isPlayer(victim)) {
        // PvP: it is blocked if EITHER position is inside a claim that forbids it.
        for (const entity of [victim, attacker]) {
            const claim = manager.getEffectiveClaim(entity.location, entity.dimension.id);
            if (claim && !claim.getPermission("kill_players")) {
                return "§cEl combate entre jugadores está desactivado en esta zona.";
            }
        }
        return undefined;
    }

    const claim = manager.getEffectiveClaim(victim.location, victim.dimension.id);
    if (!claim) return undefined;

    if (PROTECTED_ENTITIES.includes(victim.typeId)) {
        return claim.isAllowed(attacker, "break_blocks") ? undefined : denyText(claim, "break_blocks");
    }

    const perm = isHostile(victim) ? "kill_hostiles" : "kill_neutral";
    return claim.isAllowed(attacker, perm) ? undefined : denyText(claim, perm);
}

if (world.beforeEvents.entityHurt) {
    // Preferred: cancel the damage before it happens.
    world.beforeEvents.entityHurt.subscribe((event) => {
        if (!manager.hasClaims()) return;
        const attacker = event.damageSource.damagingEntity;
        if (!attacker) return;
        const message = evaluateHurt(attacker, event.hurtEntity);
        if (message) {
            event.cancel = true;
            displayActionBar(attacker, message);
        }
    });
} else {
    // Fallback for API versions without beforeEvents.entityHurt: heal the damage back.
    world.afterEvents.entityHurt.subscribe((event) => {
        if (!manager.hasClaims()) return;
        const attacker = event.damageSource.damagingEntity;
        if (!attacker) return;
        const message = evaluateHurt(attacker, event.hurtEntity);
        if (!message) return;
        try {
            const health = event.hurtEntity.getComponent("minecraft:health");
            health.setCurrentValue(Math.min(health.effectiveMax, health.currentValue + event.damage));
        } catch (e) { /* entity died or has no health */ }
        displayActionBar(attacker, message);
    });
}

// =====================================================================
// REPUTATION: killing a player in the overworld costs reputation,
// unless the claim where it happened allows PvP (kill_players = true).
// REPUTACION: matar jugadores en el overworld baja la reputacion,
// salvo que el claim lo permita.
// =====================================================================
world.afterEvents.entityDie.subscribe((event) => {
    const { deadEntity, damageSource } = event;
    if (!isPlayer(deadEntity)) return;
    const killer = damageSource.damagingEntity;
    if (!isPlayer(killer) || killer.id === deadEntity.id) return;
    if (deadEntity.dimension.id !== "minecraft:overworld") return;
    if (killer.hasTag("admin")) return;

    const claim = manager.getEffectiveClaim(deadEntity.location, deadEntity.dimension.id);
    if (claim && claim.getPermission("kill_players")) return;

    killer.sendMessage("§cHas asesinado a otro jugador. Tu reputación baja.");
    modifyReputation(killer, REP_PLAYER_KILL_PENALTY);
});

// =====================================================================
// TRESPASS / ELYTRA: push visitors out of claims that forbid it.
// Runs every 5 ticks. (Elytra can't be disabled through the API, so
// gliding players are moved out of the claim and get slow falling.)
// =====================================================================
const lastSafe = new Map(); // player.id -> { x, y, z, dim }

function exitPoint(claim, loc, dimensionId) {
    const b = claim.getBounds();
    const options = [
        { d: loc.x - b.xMin, x: b.xMin - 1.5, z: loc.z },
        { d: b.xMax - loc.x, x: b.xMax + 1.5, z: loc.z },
        { d: loc.z - b.zMin, x: loc.x, z: b.zMin - 1.5 },
        { d: b.zMax - loc.z, x: loc.x, z: b.zMax + 1.5 },
    ];
    options.sort((a, b) => a.d - b.d);
    const best = options[0];
    let y = loc.y;
    if (dimensionId !== "minecraft:nether") {
        try {
            const top = world.getDimension(dimensionId).getTopmostBlock({ x: Math.floor(best.x), z: Math.floor(best.z) });
            if (top && Math.abs(top.location.y + 1 - loc.y) <= 10) y = top.location.y + 1;
        } catch (e) { /* chunk not loaded, keep y */ }
    }
    return { x: best.x, y, z: best.z };
}

system.runInterval(() => {
    if (!manager.isReady() || !manager.hasClaims()) return;

    for (const player of world.getAllPlayers()) {
        if (player.hasTag("admin")) continue;

        const dim = player.dimension.id;
        const loc = player.location;
        const claim = manager.getEffectiveClaim(loc, dim);

        let reason;
        if (claim && claim.getRole(player) === "visitor") {
            if (!claim.getPermission("trespass")) reason = "trespass";
            else if (!claim.getPermission("elytra") && player.isGliding) reason = "elytra";
        }

        if (!reason) {
            lastSafe.set(player.id, { x: loc.x, y: loc.y, z: loc.z, dim });
            continue;
        }

        const safe = lastSafe.get(player.id);
        const dest = (safe && safe.dim === dim && !claim.containsPoint(safe.x, safe.z))
            ? { x: safe.x, y: safe.y, z: safe.z }
            : exitPoint(claim, loc, dim);

        try {
            player.teleport(dest, { dimension: world.getDimension(dim) });
            if (reason === "elytra") player.addEffect("slow_falling", 100, { showParticles: false });
        } catch (e) { /* teleport failed, try again next interval */ }

        displayActionBar(player, reason === "trespass"
            ? "§cEntrada prohibida: esta zona es privada."
            : "§cNo se permiten elytras en esta zona.");
    }
}, 5);

world.afterEvents.playerLeave.subscribe(({ playerId }) => lastSafe.delete(playerId));
