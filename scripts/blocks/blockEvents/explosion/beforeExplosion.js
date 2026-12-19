import { getChestOwner } from 'utils/ownershipUtils.js'
import { system, world } from "@minecraft/server";
import { canExplodeAt } from 'claims/claimProtection.js';

// 1. Protección contra Explosiones
// Este evento se dispara ANTES de que una explosión modifique los bloques.
world.beforeEvents.explosion.subscribe(event => {
    // Filtra los bloques impactados para excluir los cofres que tienen dueño.
    const filteredImpactedBlocks = event.getImpactedBlocks().filter(block => {
        // CLAIMS: blocks inside a claim with explosions = false are protected.
        try {
            if (!canExplodeAt(block.location, block.dimension.id)) return false;
        } catch (err) {
            return false; // unloaded chunk, keep it safe
        }

        // Solo comprobamos si es un cofre para optimizar.
        try {
            if (block.typeId === "minecraft:chest") {
                const owner = getChestOwner(block);
                if (owner) {
                    return false; // Excluye este cofre de la lista de bloques impactados.
                }
            }
        } catch (err) {
            console.log('Explosion tried to access unloaded chunks, blocks protected.');
            return false;
        }
        return true; // Incluye todos los demás bloques (no cofres o cofres sin dueño).
    });

    // Actualiza la lista de bloques que serán realmente afectados por la explosión.
    event.setImpactedBlocks(filteredImpactedBlocks);
});