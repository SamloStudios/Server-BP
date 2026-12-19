import { system, world } from "@minecraft/server";
import { claimManager as manager } from "./claimManager.js";
import { PERMISSION_DEFS, TYPE_INFO, DIMENSION_NAMES, SERVER_OWNER } from "./claimConfig.js";
import { buyClaim, deleteClaimWithRefund } from "./claimActions.js";
import { clearSelection, getSelection, showBorders } from "./claimSelection.js";
import { openClaimChooser, addTrusted } from "./claimUI.js";

// =====================================================================
// !claim COMMAND - manage claims from chat (creation is done with the gavel)
// !claim              open the menu of the claim you are standing in
// !claim list         your claims
// !claim info         info about the claim here
// !claim trust <name> / untrust <name>
// !claim perm <permission> <on|off>
// !claim borders      show borders
// !claim buy          buy the claim you are in (if on sale)
// !claim cancel       cancel your current selection
// Admin: !claim admin list [type] | tp <id> | delete <id> | near
// =====================================================================

export function claimCommand(player, args) {
    // Chat handlers run in a restricted context: do the real work next tick.
    system.run(() => runCommand(player, args));
}

function here(player) {
    const claims = manager.getClaimsAtLocation(player.location, player.dimension.id, { includeMarkers: player.hasTag("admin") });
    claims.sort((a, b) => (Number(b.isSubclaim()) - Number(a.isSubclaim())) || (a.getArea() - b.getArea()));
    return claims;
}

function managedHere(player) {
    // Prefer the claim the player manages; fall back to the most specific one
    const claims = here(player);
    return claims.find(c => ["owner", "admin"].includes(c.getRole(player))) ?? claims[0];
}

function describe(c) {
    const b = c.getBounds();
    const info = TYPE_INFO[c.getType()] ?? TYPE_INFO.player;
    return `${info.color}${c.getName() || info.label}§7 [${DIMENSION_NAMES[c.getDimension()] ?? "?"}] X ${b.xMin}..${b.xMax - 1}, Z ${b.zMin}..${b.zMax - 1}`;
}

function runCommand(player, args) {
    if (!manager.isReady()) return player.sendMessage("§7El sistema de claims se está cargando.");
    const sub = (args[1] ?? "").toLowerCase();
    const isAdmin = player.hasTag("admin");

    switch (sub) {
        case "":
        case "menu": {
            const claims = here(player);
            if (claims.length === 0) return player.sendMessage("§7No estás dentro de ningún terreno. Usa el martillo de claims para crear uno. §f!claim help");
            return openClaimChooser(player, claims);
        }
        case "help":
            return player.sendMessage([
                "§6Comandos de claims:",
                "§f!claim §7- menú del terreno donde estás",
                "§f!claim list §7- tus terrenos",
                "§f!claim info §7- información del terreno actual",
                "§f!claim trust <jugador> §7/ §funtrust <jugador>",
                "§f!claim perm <permiso> <on|off> §7- cambiar un permiso",
                "§f!claim borders §7- ver bordes",
                "§f!claim buy §7- comprar el terreno en venta donde estás",
                "§f!claim cancel §7- cancelar tu selección",
                "§7Para crear un terreno usa el §fMartillo de Claims§7.",
            ].join("\n"));
        case "list": {
            const mine = manager.getClaimsOfOwner(player.name, { topLevelOnly: true, type: "player" });
            if (mine.length === 0) return player.sendMessage("§7No tienes terrenos.");
            return player.sendMessage(["§6Tus terrenos:", ...mine.map(c => `§7- ${describe(c)}${c.isOnSale() ? ` §g(en venta ${c.getSalePrice()})` : ""}`)].join("\n"));
        }
        case "info": {
            const c = here(player)[0];
            if (!c) return player.sendMessage("§7Aquí no hay ningún claim.");
            return player.sendMessage(`§6${describe(c)}\n§7Dueño: §f${c.getOwner()}\n§7Subclaims: §f${c.getSubclaimIds().length}`);
        }
        case "borders": {
            const c = here(player)[0];
            if (!c) return player.sendMessage("§7Aquí no hay ningún claim.");
            showBorders(player, c);
            return player.sendMessage("§bMostrando bordes 20 segundos.");
        }
        case "cancel": {
            if (!getSelection(player)) return player.sendMessage("§7No tienes ninguna selección.");
            clearSelection(player);
            return player.sendMessage("§7Selección cancelada.");
        }
        case "trust":
        case "untrust": {
            const c = managedHere(player);
            if (!c || !["owner", "admin"].includes(c.getRole(player))) return player.sendMessage("§cDebes estar dentro de un terreno tuyo.");
            if (!args[2]) return player.sendMessage(`§cUso: !claim ${sub} <jugador>`);
            if (sub === "trust") return player.sendMessage(addTrusted(c, args[2]).message);
            const fresh = manager.getClaimById(c.getId());
            if (!fresh.removePlayer(args[2])) return player.sendMessage("§cEse jugador no estaba en la lista.");
            fresh.save();
            return player.sendMessage(`§a${args[2]} ya no es de confianza.`);
        }
        case "perm": {
            const c = managedHere(player);
            if (!c || !["owner", "admin"].includes(c.getRole(player))) return player.sendMessage("§cDebes estar dentro de un terreno tuyo.");
            const key = (args[2] ?? "").toLowerCase();
            const value = (args[3] ?? "").toLowerCase();
            if (!PERMISSION_DEFS.some(d => d.key === key) || !["on", "off"].includes(value)) {
                return player.sendMessage(`§cUso: !claim perm <permiso> <on|off>\n§7Permisos: ${PERMISSION_DEFS.map(d => d.key).join(", ")}`);
            }
            const fresh = manager.getClaimById(c.getId());
            fresh.setPermission(key, value === "on");
            fresh.save();
            return player.sendMessage(`§aPermiso §f${key}§a = §f${value}`);
        }
        case "buy": {
            const c = here(player).find(x => x.isOnSale());
            if (!c) return player.sendMessage("§cAquí no hay ningún terreno en venta.");
            return player.sendMessage(buyClaim(player, c).message);
        }
        case "admin": {
            if (!isAdmin) return player.sendMessage("§cNo tienes permiso para este comando.");
            return adminCommand(player, args);
        }
        default:
            return player.sendMessage("§cSubcomando desconocido. Usa §f!claim help");
    }
}

function adminCommand(player, args) {
    const action = (args[2] ?? "").toLowerCase();
    switch (action) {
        case "list": {
            const type = (args[3] ?? "").toLowerCase();
            const all = manager.getAll().filter(c => !type || c.getType() === type);
            if (all.length === 0) return player.sendMessage("§7No hay claims.");
            const shown = all.slice(0, 25);
            return player.sendMessage([`§6Claims (${all.length}${all.length > 25 ? ", mostrando 25" : ""}):`,
                ...shown.map(c => `§8${c.getId()} §7${describe(c)} §8${c.getOwner() ?? SERVER_OWNER}`)].join("\n"));
        }
        case "near": {
            const claims = here(player);
            if (claims.length === 0) return player.sendMessage("§7Aquí no hay claims.");
            return player.sendMessage(["§6Claims aquí:", ...claims.map(c => `§8${c.getId()} §7${describe(c)}`)].join("\n"));
        }
        case "delete": {
            const id = parseInt(args[3]);
            const c = manager.getClaimById(id);
            if (!c) return player.sendMessage("§cNo existe un claim con ese ID (usa !claim admin list).");
            const r = deleteClaimWithRefund(c);
            return player.sendMessage(r.ok ? `§aClaim ${id} eliminado (${r.removed} en total).` : r.message);
        }
        case "tp": {
            const id = parseInt(args[3]);
            const c = manager.getClaimById(id);
            if (!c) return player.sendMessage("§cNo existe un claim con ese ID.");
            const b = c.getBounds();
            const dim = world.getDimension(c.getDimension());
            player.teleport({ x: (b.xMin + b.xMax) / 2, y: player.location.y, z: (b.zMin + b.zMax) / 2 }, { dimension: dim });
            return player.sendMessage("§aTeletransportado.");
        }
        default:
            return player.sendMessage("§cUso: !claim admin <list [tipo]|near|delete <id>|tp <id>>");
    }
}
