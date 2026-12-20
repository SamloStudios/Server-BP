import { ItemStack } from "@minecraft/server";
import { addDinero, addPlayerXp } from "../data/playerDataUtils.js";

// =====================================================================
// REWARD SYSTEM / SISTEMA DE RECOMPENSAS
// A reward is saved on the player as "reward:<id>" (JSON) until it is claimed.
//   {
//     reason : "Misión: ...",
//     item   : [{ v: "minecraft:diamond_sword", c: 1, n: "Nombre", l: "Lore" }],  // optional
//     money  : 100,      // optional (Ringcoins)
//     xp     : 50,       // optional
//     immediate : true   // given right away; false = the player claims it with !recompensas
//   }
// =====================================================================

/**
 * Give items to a player. What does not fit in the inventory is dropped at their feet.
 * Lo que no cabe en el inventario se tira a los pies del jugador.
 */
export function giveItems(player, itemData) {
    if (!player || !itemData) return;
    const container = player.getComponent("minecraft:inventory")?.container;
    for (const item of itemData) {
        try {
            const stack = new ItemStack(item.v, item.c ?? 1);
            if (item.n) stack.nameTag = item.n;
            if (item.l) stack.setLore([item.l]);

            const leftover = container ? container.addItem(stack) : stack;
            if (leftover) {
                player.dimension.spawnItem(leftover, player.location);
                player.sendMessage("§7Tu inventario está lleno: algunos objetos cayeron al suelo.");
            }
        } catch (e) {
            console.warn(`Error giving item ${item?.v} to player ${player.name}: ${e}`);
        }
    }
}

/**
 * @param {Player} player
 * @param {string} rewardId
 * @returns {object|null}
 */
export function getReward(player, rewardId) {
    const raw = player.getDynamicProperty(`reward:${rewardId}`);
    if (typeof raw !== "string") return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
}

/** All pending rewards of a player. / Todas las recompensas pendientes. */
export function getAllRewards(player) {
    return player.getDynamicPropertyIds()
        .filter(key => key.startsWith("reward:"))
        .map(key => ({ id: key.slice("reward:".length), reward: getReward(player, key.slice("reward:".length)) }))
        .filter(r => r.reward);
}

/** Save a reward and, if it is immediate, deliver it. Returns the reward id. */
export function addReward(player, reward) {
    const rewardId = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    player.setDynamicProperty(`reward:${rewardId}`, JSON.stringify(reward));

    if (reward.immediate) {
        solveReward(player, rewardId);
    } else {
        player.sendMessage("§a¡Tienes una nueva recompensa pendiente! Usa §f!recompensas§a para verla.");
    }
    return rewardId;
}

export function removeReward(player, rewardId) {
    player.setDynamicProperty(`reward:${rewardId}`, undefined);
}

/** Deliver a reward and delete it. Returns true if it was delivered. */
export function solveReward(player, rewardId) {
    const reward = getReward(player, rewardId);
    if (!reward) {
        player.sendMessage(`§cError: La recompensa con ID '${rewardId}' no existe.`);
        return false;
    }

    // Delete first: if something below fails the player can never claim it twice
    removeReward(player, rewardId);

    const parts = [];
    if (reward.money) {
        addDinero(player, reward.money);
        parts.push(`§6${reward.money} Ringcoins`);
    }
    if (reward.item && reward.item.length > 0) {
        giveItems(player, reward.item);
        parts.push("§bobjetos");
    }
    if (reward.xp) {
        addPlayerXp(player, reward.xp, reward.reason ?? "una recompensa"); // also handles level-ups and ranks
    }
    if (parts.length > 0) player.sendMessage(`§aHas recibido: ${parts.join("§a, ")}`);
    return true;
}

/** !recompensas  |  !recompensas reclamar [id | todas] */
export function recompensas(player, args) {
    const rewards = getAllRewards(player);
    const sub = (args[1] ?? "").toLowerCase();

    if (rewards.length === 0) return player.sendMessage("§cNo tienes recompensas pendientes.");

    if (sub === "reclamar") {
        const target = (args[2] ?? "").toLowerCase();
        const toClaim = target === "todas" ? rewards : rewards.filter(r => target === "" ? true : r.id === args[2]).slice(0, target === "" ? 1 : 1);
        if (toClaim.length === 0) return player.sendMessage("§cNo existe esa recompensa.");
        for (const r of toClaim) solveReward(player, r.id);
        return;
    }

    player.sendMessage("§b--- Recompensas Pendientes ---");
    for (const r of rewards) player.sendMessage(`§fID: ${r.id} | §a${r.reward.reason ?? "Sin descripción"}`);
    player.sendMessage("§7Usa §f!recompensas reclamar [id|todas]§7 (sin id reclama la primera).");
}
