import { system } from "@minecraft/server";
import { displayActionBar } from "../../utils/displayUtils.js";
import { claimManager as manager } from "../../claims/claimManager.js";
import { getSelection, setSelection, clearSelection } from "../../claims/claimSelection.js";
import {
    validatePlayerClaim, validateSubclaim, checkClaimLimit, rectOf, areaOfRect, isAdminPlayer
} from "../../claims/claimActions.js";
import {
    openClaimChooser, openPlayerCreateConfirm, openSubclaimConfirm, openAdminCreateForm
} from "../../claims/claimUI.js";

// =====================================================================
// CLAIM GAVELS
//  - claims:gavel        -> normal gavel for players (creates PLAYER claims)
//  - claims:admin_gavel  -> admin gavel (marker / mission / area / player claims)
//
// Flow / Flujo:
//  * Use on a block that belongs to a claim -> opens that claim's menu.
//  * Use on free ground -> 1st corner, 2nd corner, 3rd use = confirm.
//  * Players: sneak + use cancels a selection.
//  * Admins: sneak + use starts a NEW selection even inside existing claims.
//
// Los dos martillos usan componentes distintos (antes ambos usaban admin_gavel).
// =====================================================================

const lastUse = new Map(); // player.id -> tick (the event can fire twice per click)

function handleGavelUse(event, adminGavel) {
    const player = event.source;
    if (!player || player.typeId !== "minecraft:player") return;

    if (adminGavel && !isAdminPlayer(player)) {
        displayActionBar(player, "§cSolo los administradores pueden usar este martillo.");
        return;
    }

    // Debounce
    const tick = system.currentTick;
    if (tick - (lastUse.get(player.id) ?? -100) < 8) return;
    lastUse.set(player.id, tick);

    if (!manager.isReady()) {
        player.sendMessage("§7El sistema de claims se está cargando, intenta de nuevo.");
        return;
    }

    const block = event.block;
    const pos = { x: block.location.x, z: block.location.z };
    const dim = block.dimension.id;
    let sel = getSelection(player);

    if (sel && sel.dimension !== dim) {
        player.sendMessage("§cTu selección está en otra dimensión. Usa §f!claim cancel§c para empezar de nuevo.");
        return;
    }

    // Players can cancel with sneak + use
    if (sel && player.isSneaking && !adminGavel) {
        clearSelection(player);
        displayActionBar(player, "§7Selección cancelada.");
        return;
    }

    // ---------- No selection yet ----------
    if (!sel) {
        const claims = manager.getClaimsAtLocation(block.location, dim, { includeMarkers: adminGavel });
        const forceSelect = adminGavel && player.isSneaking;

        if (claims.length > 0 && !forceSelect) {
            claims.sort((a, b) => (Number(b.isSubclaim()) - Number(a.isSubclaim())) || (a.getArea() - b.getArea()));
            openClaimChooser(player, claims);
            return;
        }

        if (!adminGavel) {
            const limit = checkClaimLimit(player);
            if (!limit.ok) {
                player.sendMessage(limit.message);
                return;
            }
        }

        setSelection(player, { p1: pos, p2: null, dimension: dim, mode: adminGavel ? "admin" : "claim", parentId: undefined, area: 0 });
        displayActionBar(player, "§aPrimer punto seleccionado.");
        return;
    }

    // ---------- Subclaim mode: first point ----------
    if (!sel.p1) {
        const parent = manager.getClaimById(sel.parentId);
        if (!parent || !parent.containsPoint(pos.x, pos.z)) {
            displayActionBar(player, "§cEl punto debe estar dentro de tu terreno.");
            return;
        }
        sel.p1 = pos;
        displayActionBar(player, "§aPrimer punto seleccionado.");
        return;
    }

    // ---------- Second point ----------
    if (!sel.p2) {
        let result;
        if (sel.mode === "claim") {
            result = validatePlayerClaim(player, sel.p1, pos, dim);
            if (result.ok) sel.area = result.area;
        } else if (sel.mode === "sub") {
            const parent = manager.getClaimById(sel.parentId);
            if (!parent) { clearSelection(player); return; }
            result = validateSubclaim(player, parent, sel.p1, pos, dim);
            if (result.ok) sel.area = areaOfRect(result.rect);
        } else {
            sel.area = areaOfRect(rectOf(sel.p1, pos));
            result = { ok: true };
        }

        if (!result.ok) {
            player.sendMessage(result.message);
            return;
        }
        sel.p2 = pos;
        player.sendMessage("§bSegundo punto seleccionado. Usa el martillo otra vez para confirmar.");
        return;
    }

    // ---------- Confirm ----------
    displayActionBar(player, "§eAbriendo menú de confirmación...");
    if (sel.mode === "claim") openPlayerCreateConfirm(player, sel);
    else if (sel.mode === "sub") openSubclaimConfirm(player, sel);
    else openAdminCreateForm(player, sel);
}

export const ClaimsAdminGavel = {
    onUseOn(event) {
        handleGavelUse(event, true);
    }
};

export const ClaimsGavel = {
    onUseOn(event) {
        handleGavelUse(event, false);
    }
};
