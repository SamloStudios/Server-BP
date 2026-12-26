import { hasFlag } from "./questEngine.js";
import { signalCustom } from "./questTriggers.js";

// =====================================================================
// QUEST API for other modules (warp stone UI, NPC rework, items...).
// API para otros modulos. Import from "quests/questApi.js" (bare imports work like the rest of the pack).
// =====================================================================

export { hasFlag, setFlag } from "./questEngine.js";
export { signalCustom } from "./questTriggers.js";
export { hasWorldFlag, setWorldFlag } from "./world/worldState.js";

// ---- Christmas 2026 / Warp stone (magic:warp_stone) ----
const WARP_FLAGS = {
    market: "christmas26_market_unlocked", // act 2 done: fragments recovered
    lair: "christmas26_lair_known",        // act 3 done: Jabil revealed the location
};

/** May this player teleport to this destination with the warp stone? ("market" | "lair") */
export function canWarpTo(player, destination) {
    const flag = WARP_FLAGS[destination];
    return flag ? hasFlag(player, flag) : true; // other destinations are not restricted by quests
}

/** Call it right after teleporting a player to the market: completes the "travel" task. */
export function announceMarketVisit(player) {
    signalCustom(player, "christmas26.market_visited");
}
