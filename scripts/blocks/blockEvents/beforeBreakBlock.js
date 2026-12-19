// What will happen:
// If a player breaks a block
import { EquipmentSlot } from "@minecraft/server";
import {setChestOwner, getChestOwner} from 'utils/ownershipUtils.js'
import {displayActionBar} from 'utils/displayUtils.js'
import { checkClaimAction } from "../../claims/claimProtection.js";

const PurpuriteTierBlocks = [
    "endupdate:cut_purpurite_block",
    "endupdate:golden_purpurite_pillar_join",
    "endupdate:golden_purpurite_pillar",
    "endupdate:golden_purpurite_polished_block",
    "endupdate:purpurite_block",
    "endupdate:purpurite_bricks",
    "purpurite_chiseled_block",
    "endupdate:purpurite_cracked_bricks", // TODO: Not implemented yet
    "endupdate:purpurite_encased_glass", // TODO: Not implemented yet
    "endupdate:purpurite_pillar_join",
    "endupdate:purpurite_pillar",
    "endupdate:purpurite_polished_block"
];

export function beforePlayerBreakBlock(event) {
    const block = event.block;
    const blockName = event.block.typeId;
    const player = event.player;

    if (blockName === "christmas:gift_block" || blockName === "christmas:trap_gift_block") return; // TODO: remove after event

    // CLAIMS: owner / trusted / admin only. Creative mode does NOT bypass claims anymore.
    if (!checkClaimAction(player, block.location, block.dimension.id, "break_blocks")) {
        event.cancel = true;
        return;
    }

    if (player.getGameMode() == 'Creative') return;

    if (blockName === 'minecraft:chest') {
        const owner = getChestOwner(block);
        if (owner == undefined) return;
        if (owner !== player.name) {
            displayActionBar(player, `§cEste cofre pertenece a ${owner}. No puedes destruirlo.`);
            event.cancel = true; // Cancel the block break event
            return;
        
        }
        // Remove the owner property when the chest is broken
        setChestOwner(block, undefined)
        displayActionBar(player, `§gTu cofre ha sido destruido`);

    } else if (PurpuriteTierBlocks.includes(blockName)) {
        const equippable = player?.getComponent("minecraft:equippable");
        if (!equippable) {
            event.cancel = true;
            return;
        }
        
        const mainhand = equippable.getEquipmentSlot(EquipmentSlot.Mainhand);
        if (mainhand.hasItem() && mainhand.typeId.startsWith('endupdate:purpurite_')) {
            return; // Allow the block break event
        }
        
        
        event.cancel = true; // Cancel the block break event
        displayActionBar(player, `§cNo puedes destruir este bloque con ese pico.`);
        return;
    }
}