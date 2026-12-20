import { system, world } from "@minecraft/server";

// =====================================================================
// HUD MANAGER / ADMINISTRADOR DE ACTION BAR
// The action bar is one single line shared by claims, missions and the quest tracker.
// - flash(): a temporary message (claim enter/leave, "+1 progress"...). Wins over the tracker.
// - setPersistent(): a line that is redrawn every second when no flash is active (quest tracker).
// La action bar es una sola linea compartida. flash = mensaje temporal; persistent = tracker.
// =====================================================================

const DEFAULT_FLASH_TICKS = 50;
const REDRAW_TICKS = 20;

const flashes = new Map();     // player.id -> { text, until }
const persistent = new Map();  // player.id -> Map(channel -> { text, priority })

function push(player, text) {
    try { player.onScreenDisplay.setActionBar(text); } catch (e) { /* player left */ }
}

/** Show a temporary action bar message. Safe to call from read-only (before) events. */
export function flashActionBar(player, text, ticks = DEFAULT_FLASH_TICKS) {
    system.run(() => {
        flashes.set(player.id, { text, until: system.currentTick + ticks });
        push(player, text);
    });
}

/** Set / clear (text = undefined) a persistent line. Highest priority wins. */
export function setPersistent(player, channel, text, priority = 1) {
    let channels = persistent.get(player.id);
    if (!channels) { channels = new Map(); persistent.set(player.id, channels); }
    if (text === undefined || text === "") channels.delete(channel);
    else channels.set(channel, { text, priority });
}

system.runInterval(() => {
    const now = system.currentTick;
    for (const player of world.getAllPlayers()) {
        const f = flashes.get(player.id);
        if (f && now < f.until) continue; // a flash is on screen
        const channels = persistent.get(player.id);
        if (!channels || channels.size === 0) continue;
        let best;
        for (const c of channels.values()) if (!best || c.priority > best.priority) best = c;
        push(player, best.text);
    }
}, REDRAW_TICKS);

world.afterEvents.playerLeave.subscribe(({ playerId }) => {
    flashes.delete(playerId);
    persistent.delete(playerId);
});
