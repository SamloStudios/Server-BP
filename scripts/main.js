// THIS IS THE STARTING POINT OF ALL SCRIPT EXECUTION
// ANYTHING THAT IS NOT IMPORTED HERE OR FROM ITS CHILDS DOES NOT EXECUTE EVER

// BLOCK EVENTS --------
import "./blocks/blockEventsHandler.js";
import "./blocks/blockComponentsHandler.js"
import "./blocks/blockEvents/explosion/beforeExplosion.js"

// CLAIMS --------
import "./claims/claimManager.js";
import "./claims/claimProtection.js";
import "./claims/claimEntityGuard.js";
import "./claims/claimTracker.js";

// QUESTS --------
import "./quests/questBoot.js";

// ITEMS --------
import "./items/securityComponents.js";
import "./items/drinksComponents.js"
import "./items/endComponents.js"
import "./items/holidayItemComponents.js"

// BOT --------
import "./bot/botCommands.js";
import "./bot/botWelcome.js";
import "./bot/missions/missions.js";

// Evento
// import "./kaboom.js"
import "./npc/scriptEvents.js"
import "./welcome.js"