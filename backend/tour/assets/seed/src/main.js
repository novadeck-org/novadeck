// The game's entry: the kit (kit/game.js) runs the rules in src/rules.js on the arena in
// src/arena.js. Change those two files; this one stays as it is.
// An error in either shows on the page in red, so a screenshot says what broke.
import { startGame } from "../kit/game.js"

const errors = document.createElement("pre")
errors.style.cssText =
  "position:fixed;left:12px;bottom:12px;z-index:99;max-width:70vw;margin:0;padding:8px 12px;border-radius:8px;background:rgba(40,0,10,.85);color:#ff8da1;font:12px/1.4 ui-monospace,monospace;white-space:pre-wrap;pointer-events:none"
const show = (where, error) => {
  console.error(where, error)
  if (!errors.isConnected) document.body.append(errors)
  const line = `${where}: ${error?.message ?? error}`
  // ?watch shows these in the page's title too (kit/game.js).
  const seen = (window.watchErrors ??= [])
  if (!seen.includes(line)) seen.push(line)
  if (!window.game && new URLSearchParams(location.search).has("watch")) document.title = `error: ${line}`
  if (!errors.textContent.includes(line)) errors.textContent += (errors.textContent ? "\n" : "") + line
}
addEventListener("error", (e) => show("error", e.error ?? e.message))
addEventListener("unhandledrejection", (e) => show("error", e.reason))

const load = async (file) => {
  try {
    return (await import(file)).default ?? {}
  } catch (error) {
    show(file.replace("./", "src/"), error)
    return {}
  }
}

const [rules, arena] = await Promise.all([load("./rules.js"), load("./arena.js")])
startGame({ rules, arena }).catch((error) => show("kit/game.js", error))
