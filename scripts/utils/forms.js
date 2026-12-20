import { system } from "@minecraft/server";
import { FormCancelationReason } from "@minecraft/server-ui";

/**
 * Show a form. If the player has the chat / another screen open (UserBusy) it retries for a while.
 * Muestra un formulario y reintenta si el jugador tiene otra pantalla abierta.
 * @returns the response, or { canceled: true }
 */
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
