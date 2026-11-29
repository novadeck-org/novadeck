// The game's entry: the kit (kit/game.js) plays src/game.js in src/world.js. Change those two
// files; this one stays as it is. index.html shows any error in red.
// Imported, not loaded later, so the page's first frame is drawn before it has finished loading.
import { startGame } from "../kit/game.js"
import game from "./game.js"
import world from "./world.js"

try {
  startGame({ rules: game, world })
} catch (error) {
  window.showError?.("kit/game.js", error)
}
