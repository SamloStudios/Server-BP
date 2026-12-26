import { registerQuest } from "../questRegistry.js";

// =====================================================================
// "EL REGRESO DEL GRINCHLOKO" - Christmas 2026
// Story approved by the user (see Project doc claude/christmas-2026-storyline.md).
//
// THIS FILE = acts 1-3 (Step A). Acts 4-6 (lair, boss, party) are added in Steps B and C:
// the last node ("act4_soon") can't be completed yet, so the quest stays active and nobody's
// progress is lost when the rest arrives (node ids are stable).
//
// WORLD SETUP (use the quest wand: !quest admin wand)
//   pool "gadgets"        mode break  the ~20 christmas:snow_man_statue blocks (a player needs 10)
//   pool "warp_fragments" mode break  the warp stone fragments (regular stone that stays in place)
//   pool "workshop_door"  mode use    the door of Jabil's workshop (credit needs the key in hand)
// NPC ENTITIES: add the tag  npc:<id>  to each one (the tag IS the id):
//   knight_commander (Comandante Aldric Vorn)   linda (Linda Felenxy)
//   knight_bram (Ser Bram Halloran)             knight_ysolde (Dama Ysolde Marrek)
//   market_orla (Orla, herrera)  market_pim (Pim, relojero)  market_gruk (Gruk, chatarrero)  jabil (Jabil)
// ITEMS the code expects to exist:  steampunk:old_gear   steampunk:workshop_key
// WARP STONE (magic:warp_stone) hooks, see quests/questApi.js:
//   canWarpTo(player, "market")  true after act 2 (fragments found)
//   canWarpTo(player, "lair")    true after act 3 (Jabil told you the location)
//   announceMarketVisit(player)  call it when the player arrives in the market (completes the trip task)
// =====================================================================

const GADGETS_NEEDED = 10;
const FRAGMENTS_NEEDED = 5;
const FLAG_MARKET = "christmas26_market_unlocked";
const FLAG_LAIR = "christmas26_lair_known";

registerQuest({
    id: "christmas_2026",
    v: 1,
    kind: "seasonal",
    title: "El regreso del Grinchloko",
    summary: "Una entidad corrupta de la era olvidada ha vuelto para destruir la Navidad. Ayuda a los Caballeros de Valkargard.",
    giver: { npc: "knight_commander" },
    repeat: { mode: "once" },
    dialogue: {
        offer: [
            "§6Comandante Aldric Vorn:§r Los Caballeros de Valkargard cruzamos la grieta siguiendo un rastro corrupto. El Grinchloko, un ser de la era olvidada, ha vuelto para destruir la Navidad.",
            "Secuestró a las elfas Holly e Ivy y robó todos los regalos. Somos cuatro y no conocemos estas tierras. ¿Nos ayudarás?",
        ],
        refuse: ["Lo entiendo. Si cambias de opinión, aquí estaremos."],
        progress: ["§6Comandante Aldric Vorn:§r Sigue la investigación. Cada pista nos acerca a esa criatura."],
    },
    root: {
        id: "root", type: "sequence", children: [

            // ---------------- ACTO 1: INVESTIGACION ----------------
            {
                id: "act1", type: "sequence", children: [
                    {
                        id: "a1_gadgets", type: "collect_point", pool: "gadgets", count: GADGETS_NEEDED,
                        item: [{ v: "steampunk:old_gear", c: 1 }],
                        text: "Destruye los artefactos espía disfrazados de muñecos de nieve",
                        onStart: [{ do: "message", text: "§7Los Caballeros sospechan de los muñecos de nieve del pueblo: son artefactos del Grinchloko. §fRómpelos§7 para recoger engranes (necesitas " + GADGETS_NEEDED + ")." }],
                    },
                    {
                        id: "a1_report", type: "talk", npc: "linda", text: "Lleva los engranes a Linda Felenxy",
                        lines: [
                            "§6Linda Felenxy:§r Déjame ver esos engranes... Sí, son de fabricación artesanal, de vapor. El Grinchloko ha estado espiando el pueblo desde el principio.",
                            "Reconozco el estilo. Hay un mercader en el mercado subterráneo de Courul que los hace. Necesitamos viajar allí.",
                        ],
                    },
                ],
            },

            // ---------------- ACTO 2: FRAGMENTOS ----------------
            {
                id: "act2", type: "sequence", children: [
                    {
                        id: "a2_fragments", type: "collect_point", pool: "warp_fragments", count: FRAGMENTS_NEEDED,
                        text: "Recupera los fragmentos de la piedra de teletransporte",
                        onStart: [{ do: "message", text: "§7La piedra de teletransporte de los Caballeros se rompió al llegar. Busca sus §ffragmentos§7 (necesitas " + FRAGMENTS_NEEDED + ") y rómpelos para recuperarlos." }],
                        onComplete: [
                            { do: "set_flag", flag: FLAG_MARKET },
                            { do: "message", text: "§aLa piedra está reparada: ahora puedes viajar al mercado de Courul con tu piedra de teletransporte." },
                        ],
                    },
                    {
                        id: "a2_travel", type: "custom", name: "christmas26.market_visited",
                        text: "Viaja al mercado de Courul con la piedra de teletransporte",
                    },
                ],
            },

            // ---------------- ACTO 3: EL MERCADO ----------------
            {
                id: "act3", type: "sequence", children: [
                    {
                        id: "a3_vendors", type: "any", need: 2, label: "Habla con 2 de los 3 comerciantes", children: [
                            { id: "a3_orla", type: "talk", npc: "market_orla", text: "Habla con Orla, la herrera",
                              lines: ["§6Orla:§r ¿Engranes de vapor como esos? Solo uno los hace así de torpes: Jabil. Pero ya no vende, se encerró en su taller."] },
                            { id: "a3_pim", type: "talk", npc: "market_pim", text: "Habla con Pim, el relojero",
                              lines: ["§6Pim:§r Jabil fue un buen mercader hasta que lo arruinaron. Alguien le encargó piezas raras y le pagó en oro frío. Desde entonces no sale."] },
                            { id: "a3_gruk", type: "talk", npc: "market_gruk", text: "Habla con Gruk, el chatarrero",
                              lines: ["§6Gruk:§r La llave del taller de Jabil la perdió aquí, entre la chatarra. Toma, yo no la quiero."] },
                        ],
                        onComplete: [
                            { do: "give_item", item: [{ v: "steampunk:workshop_key", c: 1, n: "§6Llave del taller de Jabil" }] },
                            { do: "message", text: "§aConsigues la llave del taller de Jabil." },
                        ],
                    },
                    {
                        id: "a3_door", type: "use_point", pool: "workshop_door", hold: { item: "steampunk:workshop_key" },
                        text: "Abre el taller de Jabil con la llave",
                    },
                    {
                        id: "a3_jabil", type: "talk", npc: "jabil", text: "Habla con Jabil",
                        lines: [
                            "§6Jabil:§r ¡No me hagas daño! Yo solo fabriqué los engranes... un encargo. Nunca vi a quién me los pidió, solo su guarida.",
                            "Está en una cueva al norte del mercado, llena de trampas. Te marco el lugar en tu piedra de teletransporte. Rescata a las elfas, por favor.",
                        ],
                        onComplete: [
                            { do: "set_flag", flag: FLAG_LAIR },
                            { do: "message", text: "§aJabil te reveló la ubicación de la guarida: ahora puedes viajar cerca con la piedra de teletransporte." },
                        ],
                    },
                ],
            },

            // ---------------- PROXIMAMENTE (acts 4-6) ----------------
            {
                id: "act4_soon", type: "custom", name: "christmas26.act4_start",
                text: "§7Próximamente: el rescate en la guarida del Grinchloko",
            },
        ],
    },
});
