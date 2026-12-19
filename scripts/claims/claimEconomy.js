import { world } from "@minecraft/server";
import { getPlayerData, savePlayerData, getRank } from "../bot/data/playerDataUtils.js";
import { MAX_CLAIMS_BASE, RANK_CLAIM_BONUS } from "./claimConfig.js";

// Money helpers that work with online AND offline players (by name).
// They write straight to playerData (balance) without triggering the 'trade' mission
// progress, so buying/refunding claims can't be abused to complete missions.
// Ayudas de dinero para jugadores conectados y desconectados (por nombre).

function findOnline(name) {
    const lower = name.toLowerCase();
    return world.getAllPlayers().find(p => p.name.toLowerCase() === lower);
}

/** Returns { holder, data } or undefined if the player has never been registered. */
function resolve(name) {
    const online = findOnline(name);
    if (online) return { holder: online, data: getPlayerData(online) };
    if (world.getDynamicProperty(`playerData:${name}`) === undefined) return undefined;
    const stub = { name, hasTag: () => false };
    return { holder: stub, data: getPlayerData(stub) };
}

export function getBalance(name) {
    return resolve(name)?.data.balance ?? 0;
}

/** Take money. Returns false (and takes nothing) if not enough. */
export function charge(name, amount) {
    amount = Math.floor(amount);
    if (amount <= 0) return true;
    const r = resolve(name);
    if (!r || r.data.balance < amount) return false;
    r.data.balance -= amount;
    savePlayerData(r.holder, r.data);
    return true;
}

/** Give money. Returns false if the player has no data. */
export function pay(name, amount) {
    amount = Math.floor(amount);
    if (amount <= 0) return true;
    const r = resolve(name);
    if (!r) return false;
    r.data.balance += amount;
    savePlayerData(r.holder, r.data);
    return true;
}

/** Keeps playerData.claims (used by the Barón rank) in sync. */
export function adjustClaimCount(name, delta) {
    const r = resolve(name);
    if (!r) return;
    r.data.claims = Math.max(0, (r.data.claims ?? 0) + delta);
    savePlayerData(r.holder, r.data);
}

/** Message a player if they are online. */
export function notifyPlayer(name, message) {
    findOnline(name)?.sendMessage(message);
}

/** How many top-level player claims may this player own? */
export function getMaxClaims(player) {
    let max = MAX_CLAIMS_BASE;
    try {
        max += RANK_CLAIM_BONUS[getRank(player).name] ?? 0;
    } catch (e) { /* rank not available, use base */ }
    return max;
}
