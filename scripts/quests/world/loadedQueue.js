import { system } from "@minecraft/server";

// =====================================================================
// Blocks and entities can only be touched while their chunk is loaded.
// If an action fails because the target chunk is not loaded, it is retried every 2 s
// (30 times = 1 minute). The queue lives in memory: a server restart drops it.
// Solo se puede tocar lo que esta en chunks cargados: se reintenta cada 2 s durante 1 minuto.
// =====================================================================

const UNLOADED = /unloaded|not loaded|chunk/i;

export function runWhenLoaded(label, fn, { tries = 30, every = 40 } = {}) {
    const attempt = (left) => {
        try {
            fn();
        } catch (e) {
            const msg = `${e?.name ?? ""} ${e?.message ?? e}`;
            if (left > 0 && UNLOADED.test(msg)) system.runTimeout(() => attempt(left - 1), every);
            else console.warn(`[Quests] ${label} failed: ${msg}`);
        }
    };
    attempt(tries);
}
