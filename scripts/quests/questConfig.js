// =====================================================================
// QUEST SYSTEM - CONFIGURATION / CONFIGURACION
// =====================================================================

export const MAX_ACTIVE_QUESTS = 5;       // active quests per player / misiones activas por jugador
export const MAX_FLAGS = 64;              // quest flags stored per player / banderas por jugador

// Player dynamic properties (new keys, nothing existing is touched)
export const STATE_KEY = "quest:state";   // active quests, tracked quest, flags
export const DONE_KEY = "quest:done";     // history { questId: [timesDone, lastDoneMinute, timesFailed, skipped] }
export const MAX_DONE_BYTES = 25000;      // warn / prune above this (limit is 32767)

// Time. All seasonal dates and "daily" resets use this offset (Guatemala, UTC-6).
export const TZ_OFFSET_HOURS = -6;

// Timers (ticks)
export const SAVE_INTERVAL_TICKS = 100;   // flush progress counters / flush de progreso
export const EXPIRY_INTERVAL_TICKS = 600; // expiry check / revision de expiracion
export const POLL_GATHER_TICKS = 20;      // inventory scan (only for players with a gather task)
export const POLL_ZONE_TICKS = 10;        // zone check (only for players with an explore task)
export const JOIN_DELAY_TICKS = 160;      // wait after joining before touching quest data

// Admins with this tag can progress quests in Creative (testing). Everyone else cannot.
export const TEST_TAG = "quest_test";

export const NPC_TAG_PREFIX = "npc:";     // an entity tagged "npc:engineer" is the NPC id "engineer"

const MS_MIN = 60000;

/** Minutes since epoch (what we store in the state: smaller than ms). */
export function nowMin(now = Date.now()) {
    return Math.floor(now / MS_MIN);
}

/** Day number in the server timezone (changes at local midnight). */
export function dayOf(min) {
    return Math.floor((min * MS_MIN + TZ_OFFSET_HOURS * 3600000) / 86400000);
}
