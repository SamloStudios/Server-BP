import { world, system } from "@minecraft/server";
import { claimManager as manager } from "./claimManager.js";
import { rectOf, areaOfRect, costOfArea } from "./claimActions.js";
import { COST_PER_BLOCK } from "./claimConfig.js";
import { flashActionBar } from "../utils/hud.js";

// =====================================================================
// SELECTION STATE + BORDER PARTICLES
// A selection = the two corners a player picks with the gavel.
// Una seleccion = las dos esquinas que el jugador elige con el martillo.
// =====================================================================

const PARTICLE_SELECTION = "minecraft:basic_flame_particle"; // selection border / borde de seleccion
const PARTICLE_CLAIM = "minecraft:blue_flame_particle";      // viewed claim / claim visualizado
const PARTICLE_SUBCLAIM = "minecraft:endrod";                // subclaim
const PARTICLE_POINT = "minecraft:villager_happy";           // first point / primer punto
const VIEW_RADIUS = 15;  // circular view radius / radio de vision circular
const SPACING = 0.5;     // distance between particles / distancia entre particulas

/**
 * name -> { p1, p2, dimension, mode: "claim" | "sub" | "admin", parentId, area }
 * Kept in memory only (a selection is temporary).
 */
const selections = new Map();
/** name -> { claimIds:number[], until:number (tick) } */
const viewers = new Map();

export function getSelection(player) { return selections.get(player.name); }
export function setSelection(player, sel) { selections.set(player.name, sel); }
export function clearSelection(player) { selections.delete(player.name); }

/** Next selection made by this player will be a subclaim inside `parent`. */
export function startSubclaimSelection(player, parent) {
    selections.set(player.name, {
        p1: null, p2: null, dimension: parent.getDimension(), mode: "sub", parentId: parent.getId(), area: 0,
    });
    player.sendMessage("§bModo subclaim: usa el martillo en dos esquinas §fdentro§b de tu terreno. Usa §f!claim cancel§b para cancelar.");
}

/** Show the borders of a claim (and its subclaims) for a few seconds. */
export function showBorders(player, claim, seconds = 20) {
    const ids = [claim.getId(), ...manager.getSubclaims(claim.getId()).map(s => s.getId())];
    viewers.set(player.name, { claimIds: ids, until: system.currentTick + seconds * 20 });
}

// ---------------------------------------------------------------------
// Particle loop (every 10 ticks)
// ---------------------------------------------------------------------
system.runInterval(() => {
    const tick = system.currentTick;

    for (const player of world.getAllPlayers()) {
        const dim = player.dimension;
        const pPos = player.location;
        const y = pPos.y + 0.1;

        // --- Selection in progress ---
        const sel = selections.get(player.name);
        if (sel && sel.p1 && sel.dimension === dim.id) {
            if (!sel.p2) {
                const dx = Math.abs(Math.floor(pPos.x) - sel.p1.x) + 1;
                const dz = Math.abs(Math.floor(pPos.z) - sel.p1.z) + 1;
                const area = dx * dz;
                flashActionBar(player,
                    sel.mode === "claim"
                        ? `§7[Distancia - §a${Math.floor(Math.sqrt(dx * dx + dz * dz))}§7] [Área - §d${area}§7] [Costo - §g${area * COST_PER_BLOCK}$§7]`
                        : `§7[Área - §d${area}§7]`,
                    12
                );
                try { dim.spawnParticle(PARTICLE_POINT, { x: sel.p1.x + 0.5, y: pPos.y + 0.3, z: sel.p1.z + 0.5 }); } catch (e) { }
                // live preview rectangle between point 1 and the player
                drawRect(dim, rectOf(sel.p1, { x: Math.floor(pPos.x), z: Math.floor(pPos.z) }), pPos, y, PARTICLE_SELECTION);
            } else {
                drawRect(dim, rectOf(sel.p1, sel.p2), pPos, y, PARTICLE_SELECTION);
                const label = sel.mode === "claim"
                    ? `§g${costOfArea(sel.area)}$ :minecoin:§7 [Área - §d${sel.area}§7] §eUsa el martillo otra vez para confirmar`
                    : `§7[Área - §d${sel.area}§7] §eUsa el martillo otra vez para confirmar`;
                flashActionBar(player, label, 12);
            }
        }

        // --- Claim visualization ---
        const view = viewers.get(player.name);
        if (view) {
            if (tick > view.until) {
                viewers.delete(player.name);
            } else {
                for (const id of view.claimIds) {
                    const c = manager.getClaimById(id);
                    if (!c || c.getDimension() !== dim.id) continue;
                    drawRect(dim, c.getBounds(), pPos, y, c.isSubclaim() ? PARTICLE_SUBCLAIM : PARTICLE_CLAIM);
                }
            }
        }
    }
}, 10);

world.afterEvents.playerLeave.subscribe(({ playerName }) => {
    selections.delete(playerName);
    viewers.delete(playerName);
});

function drawRect(dim, r, pPos, y, particle) {
    drawSegment(dim, r.zMin, r.xMin, r.xMax, pPos, y, "x", particle);
    drawSegment(dim, r.zMax, r.xMin, r.xMax, pPos, y, "x", particle);
    drawSegment(dim, r.xMin, r.zMin, r.zMax, pPos, y, "z", particle);
    drawSegment(dim, r.xMax, r.zMin, r.zMax, pPos, y, "z", particle);
}

/** Draw only the part of a line that is inside the player's view circle. */
function drawSegment(dimension, fixed, min, max, playerPos, y, axis, particle) {
    const perpendicular = Math.abs(fixed - (axis === "x" ? playerPos.z : playerPos.x));
    if (perpendicular > VIEW_RADIUS) return;

    const half = Math.sqrt(VIEW_RADIUS * VIEW_RADIUS - perpendicular * perpendicular);
    const center = axis === "x" ? playerPos.x : playerPos.z;
    const start = Math.max(min, center - half);
    const end = Math.min(max, center + half);

    for (let i = start; i <= end; i += SPACING) {
        const pos = axis === "x" ? { x: i, y, z: fixed } : { x: fixed, y, z: i };
        try { dimension.spawnParticle(particle, pos); } catch (e) { return; } // unloaded chunk
    }
}
