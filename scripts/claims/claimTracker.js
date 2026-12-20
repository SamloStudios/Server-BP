import { world, system } from "@minecraft/server";
import { claimManager as manager } from "./claimManager.js";
import { TYPE_INFO, SERVER_OWNER } from "./claimConfig.js";
import { flashActionBar } from "../utils/hud.js";

// =====================================================================
// ENTER / LEAVE MESSAGES
//  - Markers: a title when you ENTER and another when you LEAVE (once each).
//  - Other claims: a short action bar message when you change claim.
// MENSAJES DE ENTRAR / SALIR
//  - Marcadores: titulo al ENTRAR y otro al SALIR (una vez cada uno).
// =====================================================================

const DEFAULT_ENTER_SUBTITLE = "§7Entrando a la zona";
const DEFAULT_LEAVE_SUBTITLE = "§7Saliendo de la zona";
const LEAVE_TO_ENTER_DELAY = 50; // ticks between a leave title and the next enter title

// player.id -> { markers: Map<id, markerInfo>, claimId, claimLabel }
const state = new Map();

function markerInfo(claim) {
    const m = claim.getMarker();
    return {
        name: claim.getName() || "Zona",
        color: m.color || "§f",
        enter: m.enter_subtitle || DEFAULT_ENTER_SUBTITLE,
        leave: m.leave_subtitle || DEFAULT_LEAVE_SUBTITLE,
    };
}

function showTitle(player, info, subtitle, sound) {
    try {
        player.onScreenDisplay.setTitle(`${info.color}§l${info.name}`, {
            subtitle,
            fadeInDuration: 10,
            stayDuration: 50,
            fadeOutDuration: 20,
        });
        player.playSound(sound, { volume: 0.6 });
    } catch (e) { /* player left */ }
}

function claimLabel(claim) {
    const info = TYPE_INFO[claim.getType()] ?? TYPE_INFO.player;
    const owner = claim.getOwner();
    if (claim.getName()) return `${info.color}${claim.getName()}`;
    if (!owner || owner === SERVER_OWNER) return `${info.color}Zona protegida`;
    return `${info.color}Terreno de ${owner}`;
}

system.runInterval(() => {
    if (!manager.isReady() || !manager.hasClaims()) return;

    for (const player of world.getAllPlayers()) {
        const dim = player.dimension.id;
        const loc = player.location;
        let st = state.get(player.id);
        if (!st) {
            st = { markers: new Map(), claimId: undefined, claimLabel: "" };
            state.set(player.id, st);
        }

        // ---------- Markers ----------
        const current = new Map();
        for (const marker of manager.getMarkersAtLocation(loc, dim)) {
            current.set(marker.getId(), markerInfo(marker));
        }

        const left = [...st.markers].filter(([id]) => !current.has(id));
        const entered = [...current].filter(([id]) => !st.markers.has(id));
        st.markers = current;

        let delay = 0;
        if (left.length > 0) {
            // smallest/most specific marker first is not tracked on leave; show the first one
            showTitle(player, left[0][1], left[0][1].leave, "note.bell");
            delay = LEAVE_TO_ENTER_DELAY;
        }
        if (entered.length > 0) {
            const info = entered[0][1]; // getMarkersAtLocation is sorted smallest first
            if (delay > 0) {
                system.runTimeout(() => showTitle(player, info, info.enter, "note.pling"), delay);
            } else {
                showTitle(player, info, info.enter, "note.pling");
            }
        }

        // ---------- Regular claims (action bar) ----------
        const claim = manager.getEffectiveClaim(loc, dim);
        const newId = claim?.getId();
        if (newId !== st.claimId) {
            if (claim) {
                flashActionBar(player, `§7Entrando a: ${claimLabel(claim)}`, 40);
            } else if (st.claimId !== undefined) {
                flashActionBar(player, `§7Saliendo de: ${st.claimLabel}`, 40);
            }
            st.claimId = newId;
            st.claimLabel = claim ? claimLabel(claim) : "";
        }
    }
}, 10);

world.afterEvents.playerLeave.subscribe(({ playerId }) => state.delete(playerId));
