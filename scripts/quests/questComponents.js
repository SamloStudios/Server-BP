import { system } from "@minecraft/server";
import { openJournal } from "./questJournal.js";
import { QuestWandItem } from "./questWand.js";

// Item "quests:journal" (items/quests/questJournal.json): use it to open the journal.
const QuestJournalItem = {
    onUse(event) {
        const player = event.source;
        if (player?.typeId !== "minecraft:player") return;
        openJournal(player);
    },
};

system.beforeEvents.startup.subscribe(({ itemComponentRegistry }) => {
    itemComponentRegistry.registerCustomComponent("quests:journal", QuestJournalItem);
    itemComponentRegistry.registerCustomComponent("quests:wand", QuestWandItem);
});
