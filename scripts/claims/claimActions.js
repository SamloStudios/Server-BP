import { world } from "@minecraft/server";
import { claimManager as manager } from "./claimManager.js";
import { charge, pay, getBalance, notifyPlayer, getMaxClaims } from "./claimEconomy.js";
import {
    COST_PER_BLOCK, REFUND_RATE, MIN_SIDE, MAX_AREA, SUBCLAIM_MIN_SIDE, SERVER_OWNER
} from "./claimConfig.js";

// Business rules for claims. Every function returns { ok, message, ... } and never
// shows forms, so it can be used from the gavel, the UI and the !claim command.
// Reglas de negocio de los claims. Devuelven { ok, message, ... }.

const MAX_SUBCLAIMS = 20;

const fail = (message) => ({ ok: false, message: `§c${message}` });

export function isAdminPlayer(player) {
    return player.hasTag("admin");
}

/** Rectangle between two block corners, max exclusive. */
export function rectOf(p1, p2) {
    return {
        xMin: Math.min(p1.x, p2.x),
        xMax: Math.max(p1.x, p2.x) + 1,
        zMin: Math.min(p1.z, p2.z),
        zMax: Math.max(p1.z, p2.z) + 1,
    };
}

export function areaOfRect(r) {
    return (r.xMax - r.xMin) * (r.zMax - r.zMin);
}

export function costOfArea(area) {
    return area * COST_PER_BLOCK;
}

/** Has the player reached the maximum number of claims? */
export function checkClaimLimit(player) {
    if (isAdminPlayer(player)) return { ok: true };
    const count = manager.getClaimsOfOwner(player.name, { type: "player", topLevelOnly: true }).length;
    const max = getMaxClaims(player);
    if (count >= max) return fail(`Has alcanzado tu límite de terrenos (${count}/${max}).`);
    return { ok: true, count, max };
}

/** Validate a rectangle for a new PLAYER claim. */
export function validatePlayerClaim(player, p1, p2, dimensionId) {
    const rect = rectOf(p1, p2);
    const w = rect.xMax - rect.xMin;
    const d = rect.zMax - rect.zMin;
    const area = areaOfRect(rect);
    const admin = isAdminPlayer(player);

    if (!admin) {
        if (w < MIN_SIDE || d < MIN_SIDE) return fail(`El terreno debe medir al menos ${MIN_SIDE}x${MIN_SIDE} (el tuyo: ${w}x${d}).`);
        if (area > MAX_AREA) return fail(`El terreno es demasiado grande (${area} / ${MAX_AREA} bloques).`);
    }

    const overlaps = manager.getClaimsInArea(p1, p2, dimensionId);
    if (overlaps.length > 0) return fail("Esa zona se superpone con otro terreno.");

    return { ok: true, rect, area, cost: admin ? 0 : costOfArea(area) };
}

/** Charge and create a player claim. */
export function createPlayerClaim(player, p1, p2, dimensionId) {
    const limit = checkClaimLimit(player);
    if (!limit.ok) return limit;
    const v = validatePlayerClaim(player, p1, p2, dimensionId);
    if (!v.ok) return v;

    if (v.cost > 0 && !charge(player.name, v.cost)) {
        return fail(`No tienes suficientes Ringcoins (necesitas ${v.cost}, tienes ${getBalance(player.name)}).`);
    }

    const claim = manager.createClaim(player.name, p1, p2, dimensionId, {
        type: "player",
        name: `Terreno de ${player.name}`,
        cost: v.cost,
    });
    return { ok: true, claim, cost: v.cost, message: `§a¡Terreno creado! Costó §g${v.cost} Ringcoins§a.` };
}

/** Validate a subclaim rectangle inside `parent`. */
export function validateSubclaim(player, parent, p1, p2, dimensionId) {
    if (parent.isSubclaim() || parent.isMarker()) return fail("No se pueden crear subclaims aquí.");
    if (parent.getDimension() !== dimensionId) return fail("Estás en otra dimensión.");

    const rect = rectOf(p1, p2);
    if (rect.xMax - rect.xMin < SUBCLAIM_MIN_SIDE || rect.zMax - rect.zMin < SUBCLAIM_MIN_SIDE) {
        return fail(`El subclaim debe medir al menos ${SUBCLAIM_MIN_SIDE}x${SUBCLAIM_MIN_SIDE}.`);
    }
    if (!parent.containsBounds(rect)) return fail("El subclaim debe quedar completamente dentro del terreno.");

    const siblings = manager.getSubclaims(parent.getId());
    if (siblings.length >= MAX_SUBCLAIMS) return fail(`Máximo ${MAX_SUBCLAIMS} subclaims por terreno.`);
    for (const s of siblings) {
        const b = s.getBounds();
        if (rect.xMin < b.xMax && rect.xMax > b.xMin && rect.zMin < b.zMax && rect.zMax > b.zMin) {
            return fail(`Se superpone con el subclaim "${s.getName() || s.getId()}".`);
        }
    }
    return { ok: true, rect };
}

/** Create a subclaim that starts with a copy of the parent's rules. */
export function createSubclaim(player, parent, p1, p2, dimensionId, name) {
    const v = validateSubclaim(player, parent, p1, p2, dimensionId);
    if (!v.ok) return v;

    const sub = manager.createClaim(parent.getOwner(), p1, p2, dimensionId, {
        type: parent.getType(),
        name: name || `Subclaim de ${parent.getName() || parent.getOwner()}`,
        parent: parent.getId(),
        permissions: parent.getData().permissions,
    });
    sub.getData().whitelist_permissions = { ...parent.getData().whitelist_permissions };
    sub.save();
    return { ok: true, claim: sub, message: "§a¡Subclaim creado! Hereda las reglas del terreno; puedes cambiarlas en su menú." };
}

/** Delete a claim (cascades to subclaims) and refund the owner of top-level player claims. */
export function deleteClaimWithRefund(claim) {
    const owner = claim.getOwner();
    const refundable = claim.getType() === "player" && !claim.isSubclaim() && owner !== SERVER_OWNER;
    const refund = refundable ? Math.floor(claim.getCost() * REFUND_RATE) : 0;
    const removed = manager.deleteClaim(claim.getId());
    if (removed.length === 0) return fail("No se pudo eliminar el terreno.");

    if (refund > 0) {
        pay(owner, refund);
        notifyPlayer(owner, `§aSe te reembolsaron §g${refund} Ringcoins§a por el terreno eliminado.`);
    }
    return { ok: true, refund, removed: removed.length };
}

/** Buy a claim that is on sale. */
export function buyClaim(buyer, claim) {
    if (!claim.isOnSale() || claim.getType() !== "player" || claim.isSubclaim()) return fail("Este terreno no está en venta.");
    const seller = claim.getOwner();
    if (seller.toLowerCase() === buyer.name.toLowerCase()) return fail("Ya eres el dueño de este terreno.");

    const limit = checkClaimLimit(buyer);
    if (!limit.ok) return limit;

    const price = claim.getSalePrice();
    if (!charge(buyer.name, price)) {
        return fail(`No tienes suficientes Ringcoins (necesitas ${price}, tienes ${getBalance(buyer.name)}).`);
    }
    if (!pay(seller, price)) {
        pay(buyer.name, price); // seller has no account: give the money back
        return fail("No se pudo pagar al vendedor. Compra cancelada.");
    }

    manager.transferClaim(claim, buyer.name);
    const fresh = manager.getClaimById(claim.getId());
    fresh.setCost(price);
    fresh.save();

    notifyPlayer(seller, `§a${buyer.name} compró tu terreno "${claim.getName()}" por §g${price} Ringcoins§a.`);
    return { ok: true, claim: fresh, message: `§a¡Ahora eres dueño de "${claim.getName()}"! Pagaste §g${price} Ringcoins§a.` };
}

/** Find a player's real name (case-insensitive) among online players or saved data. */
export function findKnownPlayerName(input) {
    const lower = input.trim().toLowerCase();
    if (!lower) return undefined;
    const online = world.getAllPlayers().find(p => p.name.toLowerCase() === lower);
    if (online) return online.name;
    for (const id of world.getDynamicPropertyIds()) {
        if (id.startsWith("playerData:") && id.slice(11).toLowerCase() === lower) return id.slice(11);
    }
    return undefined;
}
