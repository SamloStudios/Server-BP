import { system } from "@minecraft/server";
import { ActionFormData, ModalFormData, MessageFormData, FormCancelationReason } from "@minecraft/server-ui";
import { claimManager as manager } from "./claimManager.js";
import {
    PERMISSION_DEFS, PERMISSION_PRESETS, TRUSTED_PERMISSION_KEYS, TYPE_INFO, SERVER_OWNER,
    DIMENSION_NAMES, COST_PER_BLOCK, REFUND_RATE, CLAIM_TYPES
} from "./claimConfig.js";
import {
    buyClaim, createPlayerClaim, createSubclaim, deleteClaimWithRefund, validatePlayerClaim,
    checkClaimLimit, findKnownPlayerName, costOfArea
} from "./claimActions.js";
import { getBalance } from "./claimEconomy.js";
import { clearSelection, showBorders, startSubclaimSelection } from "./claimSelection.js";

// =====================================================================
// FORMS / MENUS
// =====================================================================

const COLOR_CHOICES = [
    ["§f", "Blanco"], ["§a", "Verde"], ["§b", "Aqua"], ["§e", "Amarillo"],
    ["§6", "Dorado"], ["§c", "Rojo"], ["§d", "Rosa"], ["§9", "Azul"],
];

/** Show a form; if the player has the chat open (UserBusy) wait and retry. */
export async function showForm(player, form) {
    for (let i = 0; i < 30; i++) {
        let res;
        try {
            res = await form.show(player);
        } catch (e) {
            return { canceled: true };
        }
        if (res.canceled && res.cancelationReason === FormCancelationReason.UserBusy) {
            await system.waitTicks(10);
            continue;
        }
        return res;
    }
    return { canceled: true };
}

/**
 * Modal helper. fields: [{ key, type: "toggle"|"text"|"dropdown", label, value, items, placeholder }]
 * Returns { key: value } or undefined when cancelled.
 * (No labels/dividers are used so formValues indexes always match the fields.)
 */
async function askModal(player, title, fields) {
    const form = new ModalFormData().title(title);
    for (const f of fields) {
        if (f.type === "toggle") form.toggle(f.label, { defaultValue: !!f.value });
        else if (f.type === "dropdown") form.dropdown(f.label, f.items, { defaultValueIndex: f.value ?? 0 });
        else form.textField(f.label, f.placeholder ?? "", { defaultValue: String(f.value ?? "") });
    }
    const res = await showForm(player, form);
    if (res.canceled || !res.formValues) return undefined;
    const out = {};
    fields.forEach((f, i) => { out[f.key] = res.formValues[i]; });
    return out;
}

function infoText(claim, viewerIsAdmin) {
    const info = TYPE_INFO[claim.getType()] ?? TYPE_INFO.player;
    const b = claim.getBounds();
    const owner = claim.getOwner();
    const lines = [];
    lines.push(`§7Tipo: ${info.color}${info.label}${claim.isSubclaim() ? " §7(subclaim)" : ""}`);
    if (!claim.isMarker()) lines.push(`§7Dueño: §f${owner === SERVER_OWNER ? "El servidor" : owner}`);
    lines.push(`§7Dimensión: §f${DIMENSION_NAMES[claim.getDimension()] ?? claim.getDimension()}`);
    lines.push(`§7Tamaño: §f${b.xMax - b.xMin}x${b.zMax - b.zMin} §7(${claim.getArea()} bloques)`);
    lines.push(`§7X: §f${b.xMin} §7a §f${b.xMax - 1}  §7Z: §f${b.zMin} §7a §f${b.zMax - 1}`);
    if (claim.isOnSale()) lines.push(`§7En venta: §g${claim.getSalePrice()} Ringcoins`);
    if (!claim.isMarker()) {
        const wl = claim.getWhitelist();
        lines.push(`§7Confianza: §f${wl.length > 0 ? wl.join(", ") : "nadie"}`);
        if (!claim.isSubclaim()) lines.push(`§7Subclaims: §f${claim.getSubclaimIds().length}`);
    }
    if (claim.getExpires() > 0) {
        const mins = Math.max(0, Math.ceil((claim.getExpires() - Date.now()) / 60000));
        lines.push(`§7Expira en: §f${mins} min`);
    }
    if (viewerIsAdmin) lines.push(`§8ID: ${claim.getId()}`);
    return lines.join("\n");
}

const fresh = (claim) => manager.getClaimById(claim.getId());

// ---------------------------------------------------------------------
// Pick one when several claims are at the same point
// ---------------------------------------------------------------------
export async function openClaimChooser(player, claims) {
    if (claims.length === 1) return openClaimMenu(player, claims[0]);
    const form = new ActionFormData().title("¿Qué claim?").body("Hay varios claims en este punto:");
    for (const c of claims) {
        const info = TYPE_INFO[c.getType()] ?? TYPE_INFO.player;
        form.button(`${info.color}${info.label}§r: ${c.getName() || c.getOwner() || c.getId()}`);
    }
    const res = await showForm(player, form);
    if (res.canceled) return;
    openClaimMenu(player, claims[res.selection]);
}

// ---------------------------------------------------------------------
// MAIN MENU of a claim
// ---------------------------------------------------------------------
export async function openClaimMenu(player, claimIn) {
    const claim = fresh(claimIn);
    if (!claim) return player.sendMessage("§cEse claim ya no existe.");

    const role = claim.getRole(player);
    const isAdmin = role === "admin";
    const manage = isAdmin || role === "owner";
    const info = TYPE_INFO[claim.getType()] ?? TYPE_INFO.player;

    const form = new ActionFormData()
        .title(`${info.color}${claim.getName() || info.label}`)
        .body(infoText(claim, isAdmin));
    const actions = [];
    const add = (text, fn) => { form.button(text); actions.push(fn); };

    const buyable = claim.isOnSale() && claim.getType() === "player" && !claim.isSubclaim() && role !== "owner";
    if (buyable) add(`§2Comprar por ${claim.getSalePrice()} Ringcoins`, () => openBuyConfirm(player, claim));

    add("Ver bordes", () => {
        showBorders(player, claim);
        player.sendMessage("§bMostrando los bordes durante 20 segundos.");
    });

    if (manage) {
        add("Renombrar", () => openRename(player, claim));
        if (!claim.isMarker()) {
            add("Permisos para visitantes", () => openPermissions(player, claim));
            add("Jugadores de confianza", () => openTrusted(player, claim));
            if (!claim.isSubclaim()) {
                add("Crear subclaim", () => {
                    startSubclaimSelection(player, claim);
                });
            }
            const subs = manager.getSubclaims(claim.getId());
            if (subs.length > 0) add(`Subclaims (${subs.length})`, () => openSubclaimList(player, claim));
            if (claim.getType() === "player" && !claim.isSubclaim()) {
                add(claim.isOnSale() ? "§6Cambiar / cancelar venta" : "Vender terreno", () => openSale(player, claim));
            }
        }
        if (isAdmin) add("§dEdición de admin", () => openAdminEdit(player, claim));
        add("§cEliminar", () => openDelete(player, claim));
    }

    const res = await showForm(player, form);
    if (res.canceled) return;
    actions[res.selection]?.();
}

async function openSubclaimList(player, claim) {
    const subs = manager.getSubclaims(claim.getId());
    const form = new ActionFormData().title("Subclaims").body("Elige uno para administrarlo:");
    for (const s of subs) form.button(s.getName() || `Subclaim ${s.getId()}`);
    form.button("« Volver");
    const res = await showForm(player, form);
    if (res.canceled) return;
    if (res.selection === subs.length) return openClaimMenu(player, claim);
    openClaimMenu(player, subs[res.selection]);
}

// ---------------------------------------------------------------------
// Rename / permissions / trusted
// ---------------------------------------------------------------------
async function openRename(player, claimIn) {
    const claim = fresh(claimIn);
    const out = await askModal(player, "Renombrar", [
        { key: "name", type: "text", label: "Nombre", value: claim.getName(), placeholder: "Nombre del claim" },
    ]);
    if (!out) return;
    claim.setName(out.name.trim());
    claim.save();
    player.sendMessage("§aNombre actualizado.");
}

async function openPermissions(player, claimIn) {
    const claim = fresh(claimIn);
    const fields = PERMISSION_DEFS.map(d => ({ key: d.key, type: "toggle", label: `${d.label}\n§8${d.desc}`, value: claim.getPermission(d.key) }));
    const out = await askModal(player, "Permisos para visitantes", fields);
    if (!out) return;
    claim.setPermissions(out);
    claim.save();
    player.sendMessage("§aPermisos actualizados.");
}

async function openTrusted(player, claimIn) {
    const claim = fresh(claimIn);
    const wl = claim.getWhitelist();
    const form = new ActionFormData().title("Jugadores de confianza")
        .body(wl.length ? `§7Actuales: §f${wl.join(", ")}` : "§7Aún no hay jugadores de confianza.");
    const actions = [];
    const add = (t, fn) => { form.button(t); actions.push(fn); };
    add("Añadir jugador", async () => {
        const out = await askModal(player, "Añadir jugador", [
            { key: "name", type: "text", label: "Nombre exacto del jugador", placeholder: "Steve" },
        ]);
        if (!out) return;
        const res = addTrusted(claim, out.name);
        player.sendMessage(res.message);
    });
    if (wl.length > 0) {
        add("Quitar jugadores", async () => {
            const out = await askModal(player, "Quitar jugadores",
                wl.map((n, i) => ({ key: String(i), type: "toggle", label: `Quitar a ${n}`, value: false })));
            if (!out) return;
            const target = fresh(claim);
            let removed = 0;
            wl.forEach((n, i) => { if (out[String(i)] && target.removePlayer(n)) removed++; });
            target.save();
            player.sendMessage(`§aSe quitaron ${removed} jugador(es).`);
        });
    }
    add("Permisos de los de confianza", async () => {
        const out = await askModal(player, "Permisos de confianza", TRUSTED_PERMISSION_KEYS.map(k => ({
            key: k, type: "toggle",
            label: PERMISSION_DEFS.find(d => d.key === k)?.label ?? k,
            value: claim.getTrustedPermission(k),
        })));
        if (!out) return;
        const target = fresh(claim);
        for (const k of TRUSTED_PERMISSION_KEYS) target.setTrustedPermission(k, out[k]);
        target.save();
        player.sendMessage("§aPermisos de confianza actualizados.");
    });
    add("« Volver", () => openClaimMenu(player, claim));

    const res = await showForm(player, form);
    if (res.canceled) return;
    actions[res.selection]?.();
}

/** Shared by the menu and the !claim trust command. */
export function addTrusted(claimIn, rawName) {
    const claim = fresh(claimIn);
    const name = findKnownPlayerName(rawName ?? "");
    if (!name) return { ok: false, message: "§cEse jugador no existe (nunca ha entrado al servidor). Escribe su nombre exacto." };
    if (claim.isOwner(name)) return { ok: false, message: "§cEse jugador ya es el dueño." };
    if (!claim.addPlayer(name)) return { ok: false, message: "§cNo se pudo añadir (¿ya está o se llegó al límite?)." };
    claim.save();
    return { ok: true, message: `§a${name} ahora es de confianza en este terreno.` };
}

// ---------------------------------------------------------------------
// Sale / buy / delete
// ---------------------------------------------------------------------
async function openSale(player, claimIn) {
    const claim = fresh(claimIn);
    const suggested = claim.isOnSale() ? claim.getSalePrice() : costOfArea(claim.getArea());
    const out = await askModal(player, "Venta de terreno", [
        { key: "sale", type: "toggle", label: "Poner en venta", value: claim.isOnSale() },
        { key: "price", type: "text", label: "Precio en Ringcoins", value: suggested, placeholder: "1000" },
    ]);
    if (!out) return;
    const price = parseInt(out.price);
    if (out.sale && (isNaN(price) || price < 0 || price > 10000000)) return player.sendMessage("§cPrecio inválido.");
    claim.setSale(out.sale, price);
    claim.save();
    player.sendMessage(out.sale
        ? `§aTu terreno está en venta por §g${price} Ringcoins§a. Quien use el martillo sobre él podrá comprarlo. Los subclaims pasarán al comprador.`
        : "§aTu terreno ya no está en venta.");
}

async function openBuyConfirm(player, claimIn) {
    const claim = fresh(claimIn);
    const form = new MessageFormData()
        .title("Comprar terreno")
        .body(`${infoText(claim, false)}\n\n§7Precio: §g${claim.getSalePrice()} Ringcoins\n§7Tu saldo: §e${getBalance(player.name)}\n\n§7Los subclaims irán incluidos.`)
        .button1("Cancelar")
        .button2("§aComprar");
    const res = await showForm(player, form);
    if (res.canceled || res.selection !== 1) return;
    const result = buyClaim(player, fresh(claim));
    player.sendMessage(result.message);
}

async function openDelete(player, claimIn) {
    const claim = fresh(claimIn);
    const subs = claim.getSubclaimIds().length;
    const refund = (claim.getType() === "player" && !claim.isSubclaim())
        ? Math.floor(claim.getCost() * REFUND_RATE) : 0;
    const form = new MessageFormData()
        .title("§cEliminar claim")
        .body(`¿Seguro que quieres eliminar "${claim.getName() || claim.getId()}"?\n`
            + (subs > 0 ? `§cSe eliminarán también ${subs} subclaim(s).\n` : "")
            + (refund > 0 ? `§aReembolso: §g${refund} Ringcoins §7(${Math.round(REFUND_RATE * 100)}%)` : "")
            + "\n§cEsto no se puede deshacer.")
        .button1("Cancelar")
        .button2("§cEliminar");
    const res = await showForm(player, form);
    if (res.canceled || res.selection !== 1) return;
    const result = deleteClaimWithRefund(fresh(claim));
    player.sendMessage(result.ok
        ? `§aClaim eliminado.${result.refund > 0 ? ` Reembolso: §g${result.refund} Ringcoins` : ""}`
        : result.message);
}

// ---------------------------------------------------------------------
// ADMIN: edit any claim
// ---------------------------------------------------------------------
async function openAdminEdit(player, claimIn) {
    const claim = fresh(claimIn);
    const marker = claim.getMarker();
    const fields = [
        { key: "name", type: "text", label: "Nombre", value: claim.getName() },
    ];
    if (!claim.isSubclaim() && !claim.isMarker()) {
        fields.push({ key: "owner", type: "text", label: `Dueño (${SERVER_OWNER} = del servidor)`, value: claim.getOwner() });
    }
    if (claim.isMarker()) {
        fields.push({ key: "color", type: "dropdown", label: "Color del título", items: COLOR_CHOICES.map(c => `${c[0]}${c[1]}`), value: Math.max(0, COLOR_CHOICES.findIndex(c => c[0] === marker.color)) });
        fields.push({ key: "enter", type: "text", label: "Subtítulo al entrar (vacío = por defecto)", value: marker.enter_subtitle });
        fields.push({ key: "leave", type: "text", label: "Subtítulo al salir (vacío = por defecto)", value: marker.leave_subtitle });
    }
    if (claim.getType() === "mission") {
        const mins = claim.getExpires() > 0 ? Math.max(1, Math.ceil((claim.getExpires() - Date.now()) / 60000)) : 0;
        fields.push({ key: "minutes", type: "text", label: "Minutos hasta que expire (0 = nunca)", value: mins });
    }
    const out = await askModal(player, "Edición de admin", fields);
    if (!out) return;

    claim.setName(out.name.trim());
    if (claim.isMarker()) {
        claim.setMarker({ color: COLOR_CHOICES[out.color][0], enter_subtitle: out.enter.trim(), leave_subtitle: out.leave.trim() });
    }
    if (claim.getType() === "mission") {
        const mins = parseInt(out.minutes);
        claim.setExpires(!isNaN(mins) && mins > 0 ? Date.now() + mins * 60000 : 0);
    }
    claim.save();

    if (out.owner !== undefined && out.owner.trim() && out.owner.trim() !== claim.getOwner()) {
        const newOwner = out.owner.trim() === SERVER_OWNER ? SERVER_OWNER : findKnownPlayerName(out.owner);
        if (!newOwner) return player.sendMessage("§cEl nombre del nuevo dueño no existe. Lo demás sí se guardó.");
        if (claim.getType() === "player") manager.transferClaim(fresh(claim), newOwner);
        else { const c = fresh(claim); c.setOwner(newOwner); c.save(); }
    }
    player.sendMessage("§aClaim actualizado.");
}

// ---------------------------------------------------------------------
// CONFIRMATION forms used by the gavel after selecting two points
// ---------------------------------------------------------------------

/** Normal gavel: confirm creating a player claim. */
export async function openPlayerCreateConfirm(player, sel) {
    const v = validatePlayerClaim(player, sel.p1, sel.p2, sel.dimension);
    if (!v.ok) return player.sendMessage(v.message);
    const limit = checkClaimLimit(player);
    if (!limit.ok) return player.sendMessage(limit.message);

    const balance = getBalance(player.name);
    const form = new ActionFormData()
        .title("¿Crear terreno?")
        .body(`§7Dueño: §f${player.name}\n§7Área: §d${v.area} bloques\n§7Costo: §g${v.cost} Ringcoins §7(${COST_PER_BLOCK} por bloque)\n§7Tu saldo: §e${balance}\n§7Reembolso al borrar: §g${Math.floor(v.cost * REFUND_RATE)}`)
        .button(balance >= v.cost ? "§aCrear terreno" : "§cSaldo insuficiente")
        .button("Borrar selección");
    const res = await showForm(player, form);
    if (res.canceled) return;
    if (res.selection === 1) {
        clearSelection(player);
        return player.sendMessage("§7Selección borrada.");
    }
    const result = createPlayerClaim(player, sel.p1, sel.p2, sel.dimension);
    player.sendMessage(result.message);
    if (result.ok) {
        clearSelection(player);
        showBorders(player, result.claim, 10);
    }
}

/** Subclaim: ask a name and create it. */
export async function openSubclaimConfirm(player, sel) {
    const parent = manager.getClaimById(sel.parentId);
    if (!parent) { clearSelection(player); return player.sendMessage("§cEl terreno ya no existe."); }

    const out = await askModal(player, "Nuevo subclaim", [
        { key: "name", type: "text", label: "Nombre del subclaim", value: "", placeholder: "Tienda, Casa de invitados..." },
        { key: "cancel", type: "toggle", label: "Cancelar selección", value: false },
    ]);
    if (!out) return;
    if (out.cancel) { clearSelection(player); return player.sendMessage("§7Selección borrada."); }
    const result = createSubclaim(player, parent, sel.p1, sel.p2, sel.dimension, out.name.trim());
    player.sendMessage(result.message);
    if (result.ok) {
        clearSelection(player);
        showBorders(player, parent, 10);
    }
}

/** Admin gavel: create marker / mission / area / player claim. */
export async function openAdminCreateForm(player, sel) {
    const presetNames = Object.keys(PERMISSION_PRESETS);
    const out = await askModal(player, "Crear claim (admin)", [
        { key: "type", type: "dropdown", label: "Tipo", items: CLAIM_TYPES.map(t => `${TYPE_INFO[t].color}${TYPE_INFO[t].label}`), value: 2 },
        { key: "name", type: "text", label: "Nombre (obligatorio en marcadores)", value: "", placeholder: "Ciudad de Elen" },
        { key: "owner", type: "text", label: `Dueño (solo tipo Jugador; vacío = tú)`, value: "" },
        { key: "preset", type: "dropdown", label: "Reglas iniciales", items: presetNames, value: 0 },
        { key: "color", type: "dropdown", label: "Marcador: color del título", items: COLOR_CHOICES.map(c => `${c[0]}${c[1]}`), value: 0 },
        { key: "enter", type: "text", label: "Marcador: subtítulo al entrar (vacío = por defecto)", value: "" },
        { key: "leave", type: "text", label: "Marcador: subtítulo al salir (vacío = por defecto)", value: "" },
        { key: "minutes", type: "text", label: "Misión: minutos hasta expirar (0 = nunca)", value: "0" },
        { key: "overlap", type: "toggle", label: "Permitir superponer con otros claims", value: false },
        { key: "cancel", type: "toggle", label: "Cancelar selección", value: false },
    ]);
    if (!out) return;
    if (out.cancel) { clearSelection(player); return player.sendMessage("§7Selección borrada."); }

    const type = CLAIM_TYPES[out.type];
    const name = out.name.trim();
    if (type === "marker" && !name) return player.sendMessage("§cLos marcadores necesitan un nombre. Usa el martillo otra vez para reintentar.");

    if (type !== "marker" && !out.overlap) {
        const hits = manager.getClaimsInArea(sel.p1, sel.p2, sel.dimension);
        if (hits.length > 0) return player.sendMessage(`§cSe superpone con ${hits.length} claim(s). Activa "Permitir superponer" si es a propósito.`);
    }

    let owner = SERVER_OWNER;
    if (type === "player") {
        owner = out.owner.trim() ? findKnownPlayerName(out.owner) : player.name;
        if (!owner) return player.sendMessage("§cEse jugador no existe.");
    } else if (type === "marker") {
        owner = player.name;
    }

    const mins = parseInt(out.minutes);
    const claim = manager.createClaim(owner, sel.p1, sel.p2, sel.dimension, {
        type,
        name,
        cost: 0,
        permissions: PERMISSION_PRESETS[presetNames[out.preset]],
        marker: type === "marker" ? { color: COLOR_CHOICES[out.color][0], enter_subtitle: out.enter.trim(), leave_subtitle: out.leave.trim() } : undefined,
        expires: type === "mission" && !isNaN(mins) && mins > 0 ? Date.now() + mins * 60000 : 0,
    });
    clearSelection(player);
    showBorders(player, claim, 10);
    player.sendMessage(`§a¡Claim ${TYPE_INFO[type].label} creado!§7 (ID ${claim.getId()})`);
}
