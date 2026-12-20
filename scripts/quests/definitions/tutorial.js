import { registerQuest } from "../questRegistry.js";

// =====================================================================
// TUTORIAL (onboarding quest) - runs on the quest engine itself.
// Starts by itself the first time a player joins. Skippable: !quest abandon tutorial_intro
// Shows: sequence, parallel (ALL), tracker, progress counters, hooks, rewards.
// =====================================================================

registerQuest({
    id: "tutorial_intro",
    v: 1,
    kind: "permanent",
    title: "Bienvenido al Reino",
    summary: "Aprende a usar el diario de misiones, el seguimiento en pantalla y las recompensas.",
    auto: { onJoin: true },
    repeat: { mode: "once" },
    rewards: [{
        money: 50, xp: 30,
        item: [{ v: "minecraft:bread", c: 5 }],
        message: "§aTip: los personajes del reino te darán más misiones. ¡Habla con ellos!",
    }],
    root: {
        id: "root", type: "sequence", children: [
            {
                id: "open_journal", type: "custom", name: "journal.open",
                text: "Abre el Diario de Misiones (escribe !quest o usa el libro)",
                onStart: [{ do: "message", text: "§7Esta es tu primera misión. Mira el texto dorado en la parte inferior: es el seguimiento de tu misión actual.\n§7Escribe §f!quest§7 para abrir el diario. Si no tienes el libro, usa §f!quest book§7." }],
                onComplete: [{ do: "message", text: "§aAsí se ven tus misiones. El diario muestra los objetivos, la recompensa y te deja abandonar una misión." }],
            },
            {
                id: "practice", type: "all", label: "En el orden que quieras", children: [
                    { id: "break_some", type: "break_block", count: 5, text: "Rompe 5 bloques" },
                    { id: "place_some", type: "place_block", count: 5, text: "Coloca 5 bloques" },
                ],
                onComplete: [{ do: "message", text: "§aLos objetivos en paralelo (como estos dos) se pueden hacer en cualquier orden." }],
            },
            {
                id: "finish", type: "event",
                onStart: [{ do: "message", text: "§6Terminaste el tutorial. Recibirás tu recompensa ahora." }],
            },
        ],
    },
});
