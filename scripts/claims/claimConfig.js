// =====================================================================
// CLAIM SYSTEM - CONFIGURATION / CONFIGURACION DEL SISTEMA DE CLAIMS
// Everything you may want to tweak lives here.
// Todo lo que quieras ajustar esta aqui.
// =====================================================================

export const CLAIM_TYPES = ["marker", "mission", "area", "player"];

export const TYPE_INFO = {
    marker:  { label: "Marcador", color: "§b" },
    mission: { label: "Misión",   color: "§e" },
    area:    { label: "Área",     color: "§6" },
    player:  { label: "Jugador",  color: "§a" },
};

// --- Economy / Economia (Ringcoins) ---
export const COST_PER_BLOCK = 1;     // Ringcoins per block of area / por bloque de area
export const REFUND_RATE = 0.5;      // Refund when deleting a claim / reembolso al borrar

// --- Limits for PLAYER claims (admins ignore them) / Limites para jugadores ---
export const MAX_CLAIMS_BASE = 3;    // Top-level claims per player / claims por jugador
export const RANK_CLAIM_BONUS = {    // Optional: extra claims per rank name / claims extra por rango
    // "Barón": 1,
    // "Duque": 2,
};
export const MIN_SIDE = 5;           // Minimum side length / lado minimo
export const MAX_AREA = 10000;       // Maximum area (blocks) / area maxima
export const SUBCLAIM_MIN_SIDE = 2;  // Minimum side of a subclaim / lado minimo de subclaim
export const MAX_TRUSTED = 40;       // Max trusted players per claim / max jugadores de confianza

// --- Storage / Almacenamiento ---
// Dynamic properties hold max 32767 bytes per string. We keep a safety margin.
export const MAX_BLOCK_BYTES = 30000;
export const DB_KEY_PREFIX = "claimData:"; // DO NOT CHANGE: existing claims live here / NO CAMBIAR

// --- Permissions / Permisos ---
// Rules for strangers ("visitors"). Owner, trusted players and admins are handled apart.
export const PERMISSION_DEFS = [
    { key: "trespass",     label: "Permitir entrar",             desc: "Si está apagado nadie ajeno puede entrar" },
    { key: "break_blocks", label: "Romper bloques",              desc: "Visitantes pueden romper bloques" },
    { key: "place_blocks", label: "Colocar bloques",             desc: "Visitantes pueden colocar bloques, cubetas, etc." },
    { key: "interact",     label: "Usar puertas, botones, etc.", desc: "Visitantes pueden interactuar con bloques" },
    { key: "open_chest",   label: "Abrir cofres y hornos",       desc: "Visitantes pueden abrir contenedores" },
    { key: "kill_players", label: "Combate PvP",                 desc: "Se puede dañar a jugadores (afecta a TODOS)" },
    { key: "kill_hostiles",label: "Matar mobs hostiles",         desc: "Visitantes pueden dañar mobs hostiles" },
    { key: "kill_neutral", label: "Matar animales / neutrales",  desc: "Visitantes pueden dañar animales y neutrales" },
    { key: "elytra",       label: "Permitir elytras",            desc: "Visitantes pueden planear" },
    { key: "magic",        label: "Usar magia",                  desc: "Visitantes pueden usar bloques mágicos" },
    { key: "explosions",   label: "Permitir explosiones",        desc: "TNT, creepers, etc. dañan bloques" },
];

export const DEFAULT_PERMISSIONS = {
    trespass: true,
    break_blocks: false,
    place_blocks: false,
    interact: false,
    open_chest: false,
    kill_players: false,
    kill_hostiles: true,
    kill_neutral: false,
    elytra: true,
    magic: false,
    explosions: false,
};

// Permissions that trusted ("whitelist") players get. Default: full building rights.
// Permisos de los jugadores de confianza.
export const TRUSTED_PERMISSION_KEYS = ["break_blocks", "place_blocks", "interact", "open_chest", "magic", "kill_neutral"];
export const DEFAULT_TRUSTED_PERMISSIONS = {
    break_blocks: true,
    place_blocks: true,
    interact: true,
    open_chest: true,
    magic: true,
    kill_neutral: true,
};

// Presets used by the admin gavel / presets del martillo de admin
export const PERMISSION_PRESETS = {
    "Protegido": { ...DEFAULT_PERMISSIONS },
    "Misión (sin romper, sin TNT, combate libre)": { ...DEFAULT_PERMISSIONS, kill_players: true, kill_hostiles: true, kill_neutral: true },
    "Abierto (todo permitido)": {
        trespass: true, break_blocks: true, place_blocks: true, interact: true, open_chest: true,
        kill_players: true, kill_hostiles: true, kill_neutral: true, elytra: true, magic: true, explosions: true,
    },
};

// Who is "the server" as owner of admin claims / dueño de claims de admin
export const SERVER_OWNER = "Servidor";

// Resolution priority when several claims cover the same block (lower = wins)
// Prioridad cuando varios claims cubren el mismo bloque.
export const TYPE_PRIORITY = { mission: 1, area: 2, player: 3 };

export const DIMENSION_NAMES = {
    "minecraft:overworld": "Overworld",
    "minecraft:nether": "Nether",
    "minecraft:the_end": "End",
};

// --- Block / entity classification used by the protection ---
export const CONTAINER_PATTERNS = [
    "chest", "barrel", "shulker_box", "hopper", "dropper", "dispenser", "furnace", "smoker",
    "brewing_stand", "crafter", "decorated_pot", "chiseled_bookshelf", "jukebox",
];
export const CONTAINER_EXCLUDE = ["minecraft:ender_chest"]; // personal inventory, always allowed
export const INTERACT_PATTERNS = [
    "door", "trapdoor", "fence_gate", "button", "lever", "bed", "anvil", "crafting_table", "enchanting_table",
    "grindstone", "loom", "cartography_table", "smithing_table", "stonecutter", "stonecutter_block", "lectern", "bell",
    "note_block", "cauldron", "composter", "beacon", "respawn_anchor", "flower_pot", "sign", "candle",
    "cake", "repeater", "comparator", "daylight_detector", "daylight_detector_inverted", "cocoa", "sweet_berry_bush", "campfire", "vault",
    "trial_spawner", "command_block",
];
export const MAGIC_BLOCKS = ["custom:transmutation_table"];
// Held items that PLACE something even if they are not blocks
export const PLACE_ITEM_PATTERNS = [
    "bucket", "flint_and_steel", "fire_charge", "spawn_egg", "armor_stand", "minecart", "boat",
    "end_crystal", "painting", "item_frame", "glow_item_frame", "lead", "bone_meal",
];
// Entities protected by the 'interact' rule
export const PROTECTED_ENTITIES = [
    "minecraft:armor_stand", "minecraft:item_frame", "minecraft:glow_item_frame",
    "minecraft:chest_minecart", "minecraft:hopper_minecart",
];

// Entities that can be DESTROYED by hitting them but have no health component, so
// beforeEvents.entityHurt never fires for them. claimEntityGuard.js restores them
// when an unauthorized player breaks one. (Everything in PROTECTED_ENTITIES is included.)
// Entidades que se destruyen de un golpe y no tienen vida: entityHurt no las ve.
export const BREAKABLE_ENTITIES = [
    ...PROTECTED_ENTITIES,
    "minecraft:minecart", "minecraft:tnt_minecart", "minecraft:command_block_minecart",
    "minecraft:boat", "minecraft:chest_boat", "minecraft:painting",
];
