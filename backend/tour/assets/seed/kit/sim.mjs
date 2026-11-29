// Plays whole rounds of the game with nothing drawn, in node, as fast as it can: the same rules,
// arena, bots and seeds as the page's ?watch (kit/core.js). (Node and the browser round sin, cos,
// atan2 and exp differently in the last digit, so a seed's round can part from ?watch&seed=N's
// after a crowded moment; the numbers over many rounds are what it measures.) It says whether
// the game plays as a contest: how many runners scored, how often the lead changed, how far the
// winner was ahead, how often anyone scored. The setting's layout is plain data, so the walls,
// sight lines and spots are the page's own.
//
//   node kit/sim.mjs                   20 rounds of src/game.js in src/world.js
//   node kit/sim.mjs --seeds 50        more rounds (seeds 1 to 50)
//   node kit/sim.mjs --seed 7          one round, with its scores every 20 s
//   node kit/sim.mjs --seed 7 --trace  …and every 5 s what each runner is going for (--trace 1: every second)
//   node kit/sim.mjs --game other.js --world other-world.js --json
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { STEP, createCore, nothing } from "./core.js"
import { compose } from "./compose.js"

const here = fileURLToPath(new URL("..", import.meta.url))
const args = process.argv.slice(2)
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i < 0 ? fallback : args[i + 1] === undefined || args[i + 1].startsWith("--") ? true : args[i + 1]
}
if (args.includes("--help") || args.includes("-h")) {
  console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").filter((l) => l.startsWith("//")).map((l) => l.slice(3)).join("\n"))
  process.exit(0)
}
const one = flag("seed", null)
const count = Number(flag("seeds", 20))
const first = Number(flag("from", 1))
const seeds = one != null ? [Number(one)] : Array.from({ length: count }, (_, i) => first + i)
const json = flag("json", false) === true
const traceFlag = flag("trace", false)
const trace = traceFlag === true ? 5 : traceFlag ? Number(traceFlag) : 0

// Rules written for the page may touch it (document.title, localStorage, an animation frame):
// here those are there and do nothing.
for (const name of ["window", "document", "localStorage", "sessionStorage", "requestAnimationFrame", "cancelAnimationFrame", "addEventListener", "removeEventListener"])
  if (!(name in globalThis)) globalThis[name] = nothing
if (!("location" in globalThis)) globalThis.location = { search: "", href: "http://sim/" }

const load = async (file) => {
  try {
    return (await import(pathToFileURL(resolve(file)).href)).default ?? {}
  } catch (error) {
    console.error(`${file}: ${error?.message ?? error}`)
    process.exit(1)
  }
}
const rules = await load(flag("game", resolve(here, "src/game.js")))
const world = await load(flag("world", resolve(here, "src/world.js")))
const composed = compose({ rules, world })
const arena = composed.arena
for (const p of composed.problems) console.error(p)

// One round of a seed, played as ?watch plays it: the player is a bot too.
const play = (seed) => {
  const errors = []
  const core = createCore({ rules, arena, seed, watch: true, present: { errors, quiet: true, look: composed.look } })
  const { game, step } = core
  // As ?watch does: the title's attract round set up, then a round from GO, no countdown.
  core.resetRound()
  core.startRound()
  core.countdown = 0
  let leader = null, changes = 0, steps = 0, moments = 0
  const whole = new Map()
  const marks = []
  while (game.phase !== "end" && steps < 60 * 60 * 30) {
    step(STEP)
    steps++
    // A scoring moment: someone's score passed a whole point (one a step, however many points).
    for (const a of game.ranked()) {
      const w = Math.floor(a.score + 1e-9)
      if (w > (whole.get(a) ?? 0)) moments++
      whole.set(a, w)
    }
    // The lead changes when someone else is strictly ahead of whoever led.
    let top = null
    for (const a of game.ranked()) if (a.score > 0 && (!top || a.score > top.score)) top = a
    if (top && top !== leader && (!leader || leader.removed || top.score > leader.score)) {
      if (leader) changes++
      leader = top
    }
    if (one != null && steps % (20 * 60) === 0) marks.push({ t: Math.round(game.time), board: board(game) })
    if (trace && steps % Math.max(1, Math.round(trace * 60)) === 0) console.log(`at ${Math.round(game.time)} s\n${game.ranked().map(doing).join("\n")}`)
  }
  const runners = game.ranked()
  const scores = runners.map((a) => Math.round(a.score)).sort((a, b) => b - a)
  return {
    seed, runners: runners.length, scored: scores.filter((s) => s > 0).length, leadChanges: changes,
    margin: (scores[0] ?? 0) - (scores[1] ?? 0), seconds: Math.round(game.time), ended: game.phase === "end",
    momentsPerMinute: +((moments * 60) / Math.max(1, game.time)).toFixed(1),
    winner: game.result?.winner?.name ?? null, board: board(game), errors, marks,
  }
}
// What a runner is up to: its score, role, goal and where that goes.
const named = (t, game) => !t ? "" : t.isZone ? `zone ${t.label || t.kind}` : t.isThing ? `thing ${t.kind}` : t.name ? t.name : `(${t.x.toFixed(0)}, ${t.z.toFixed(0)})`
const doing = (a) => {
  const g = a.brain?.goal ?? {}
  const t = a.brain?.target
  const what = g.flee ? `flee ${named(g.flee)}` : t ? `go ${named(t)} ${Math.hypot(t.x - a.x, t.z - a.z).toFixed(1)} away` : "wander"
  const foe = a.brain?.foe ? `  shooting ${a.brain.foe.name}` : ""
  const why = a.brain?.why && a.brain.why !== "rules" ? ` [${a.brain.why}]` : ""
  return `  ${a.name.padEnd(10)} ${String(Math.round(a.score)).padStart(4)}  ${(a.persona?.role ?? "").padEnd(11)} ${what}${why}${foe}${a.tag ? `  tag ${a.tag}` : ""}${a.alive ? "" : "  (down)"}`
}
const board = (game) => [...game.ranked()].sort((x, y) => y.score - x.score).map((a) => `${a.name} ${Math.round(a.score)}`).join(" · ")

const rounds = seeds.map(play)
const n = rounds.length
const runners = rounds[0]?.runners ?? 0
// A contest: most of the field scores, the lead changes hands, nobody's round is a shutout.
const enough = Math.ceil((runners * 2) / 3) // 4 of 6
const shutout = Math.max(2, Math.ceil((runners * 5) / 6)) // 5 of 6 on 0
const summary = {
  game: rules.name ?? "Arena", setting: composed.setting.name, rounds: n, runners,
  scoredAvg: +(rounds.reduce((s, r) => s + r.scored, 0) / n).toFixed(2),
  roundsMostScored: rounds.filter((r) => r.scored >= enough).length,
  leadChangesAvg: +(rounds.reduce((s, r) => s + r.leadChanges, 0) / n).toFixed(2),
  shutouts: rounds.filter((r) => r.runners - r.scored >= shutout).length,
  marginAvg: Math.round(rounds.reduce((s, r) => s + r.margin, 0) / n),
  momentsPerMinute: +(rounds.reduce((s, r) => s + r.momentsPerMinute, 0) / n).toFixed(1),
  errors: [...new Set(rounds.flatMap((r) => r.errors))],
}
const problems = []
if (runners >= 2) {
  if (summary.roundsMostScored * 2 <= n) problems.push(`in most rounds fewer than ${enough} of ${runners} runners scored`)
  if (summary.leadChangesAvg < 2) problems.push(`the lead changed ${summary.leadChangesAvg} times a round (want 2 or more)`)
  if (summary.momentsPerMinute < 6) problems.push(`someone scored only ${summary.momentsPerMinute} times a minute, the whole field together (want 6 or more: a round that scores in big gaps is a dull one to watch)`)
  if (summary.shutouts) problems.push(`${summary.shutouts} round${summary.shutouts > 1 ? "s" : ""} ended with ${shutout} or more runners on 0`)
}
if (summary.errors.length) problems.unshift(...summary.errors.map((e) => `error: ${e}`))
summary.contest = runners >= 2 && !problems.length && !summary.errors.length
summary.problems = problems

if (json) {
  console.log(JSON.stringify({ summary, rounds }, null, 1))
} else {
  const pad = (v, w) => String(v).padStart(w)
  console.log(`${summary.game} (${summary.setting}): ${n} round${n > 1 ? "s" : ""}, ${runners} runners, seeds ${seeds[0]}${n > 1 ? `–${seeds.at(-1)}` : ""}`)
  console.log(" seed  scored  lead changes  margin  board")
  for (const r of rounds) {
    console.log(`${pad(r.seed, 5)}  ${pad(`${r.scored}/${r.runners}`, 6)}  ${pad(r.leadChanges, 12)}  ${pad(r.margin, 6)}  ${r.board}${r.ended ? "" : `  (no end after ${r.seconds} s)`}`)
    for (const m of r.marks) console.log(`${pad("", 5)}  at ${m.t} s: ${m.board}`)
  }
  console.log(`\nscored: ${summary.scoredAvg} of ${runners} a round · ${enough}+ scored in ${summary.roundsMostScored}/${n} rounds · lead changes: ${summary.leadChangesAvg} a round · rounds with ${shutout}+ on 0: ${summary.shutouts} · winner's margin: ${summary.marginAvg} · scoring moments: ${summary.momentsPerMinute} a minute`)
  if (runners < 2 && !problems.length) console.log("· one runner on the board (a game against the kit's enemies): the contest numbers don't apply")
  else console.log(summary.contest ? "✓ plays as a contest" : `✗ not a contest yet:\n${problems.map((p) => `  - ${p}`).join("\n")}\n(kit/README.md → "Check it plays as a contest" says what to change)`)
}
process.exitCode = summary.contest || runners < 2 ? 0 : 1
