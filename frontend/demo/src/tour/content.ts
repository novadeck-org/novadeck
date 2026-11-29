import type {
  ChangeFileDiff,
  ChangedFile,
  ChangesContent,
  DiffHunk,
  ItemContent,
} from "@novadeck/core/items"
import type { PreviewHunk } from "@novadeck/core/works"

// What the tour's agents show and change, as the runner's tour would have them: the seed
// project's files by name, the game's page (the seed's skeleton arena, then the game the person
// picked), and the builders' changes to the two files the seed gives them. Small and made here,
// not kept as files: the demo ships in the website's bundle, and this is loaded only as a story
// plays.

// The tour repo's files, as its Files panel lists them (the runner's seed, and the libraries it
// keeps out of git under vendor/).
export const tourEntries: readonly string[] = [
  ".gitattributes",
  ".gitignore",
  "README.md",
  "dev.mjs",
  "dev.py",
  "index.html",
  "kit/README.md",
  "kit/actors.js",
  "kit/arena3d.js",
  "kit/audio.js",
  "kit/bots.js",
  "kit/cameras.js",
  "kit/game.js",
  "kit/hud.js",
  "kit/input.js",
  "kit/juice.js",
  "kit/looks.js",
  "kit/particles.js",
  "kit/post.js",
  "kit/sky.js",
  "kit/stage.js",
  "kit/ui.js",
  "kit/world.js",
  "src/arena.js",
  "src/main.js",
  "src/rules.js",
  "src/style.css",
  "vendor/",
]

export const tourIgnored: readonly string[] = ["vendor/"]

export const rulesFile = "src/rules.js"
export const arenaFile = "src/arena.js"

// The two builders the lead opens first, as its brief names them: the role each names itself
// by, the branch its worktree is on and the seed file it changes (the runner's `parts`).
export const teamParts = [
  { role: "Rules", branch: "rules", file: rulesFile, summary: "Builds the rules and the bots" },
  {
    role: "Arena",
    branch: "arena",
    file: arenaFile,
    summary: "Builds the arena, its look and HUD",
  },
] as const

// The teammate the lead opens once both first versions are in: it plays and reports.
export const playtester = { role: "Playtester", summary: "Plays the game and reports" } as const

// The address the game's page is at.
export const pageUrl = "http://127.0.0.1:5173/"
export const serverCommand = "node dev.mjs 5173"

// ---- The game ----

// The game the person picked: a pitch the builders settled, or their own words, and the look its
// arena takes.
export type Hero = {
  // The game's title: the pitch the person picked, or their own words.
  readonly title: string
  // What the player goes for in the arena, drawn at its middle.
  readonly goal: "vault" | "hill" | "tag"
  readonly background: string
  readonly accent: string
}

const looks: Readonly<Record<Hero["goal"], Pick<Hero, "background" | "accent">>> = {
  vault: { background: "#0d0b1a", accent: "#ff4fd8" },
  hill: { background: "#08121f", accent: "#22e5ee" },
  tag: { background: "#120a24", accent: "#c6f432" },
}

// The three games Rules and Arena settle between them and Rules sends the lead: a title and a
// line each, in the seed's frame (a neon arena, you against bots), and what the player goes for.
export const pitches = [
  {
    title: "Neon Heist",
    line: "Grab loot from the vault and bank it before the bots catch you.",
    goal: "vault",
  },
  {
    title: "Static Hill",
    line: "Hold the glowing zone while the bots shove you off it.",
    goal: "hill",
  },
  {
    title: "Grid Tag",
    line: "Whoever's It when the buzzer goes loses. Don't be It.",
    goal: "tag",
  },
] as const

// The two each builder pitches the other, from its own angle, before they settle the three.
export const builderPitches = {
  Rules: [
    "Neon Heist: grab loot, bank it, the bots hunt whoever carries it.",
    "Grid Tag: tag passes It; whoever's It at the buzzer loses.",
  ],
  Arena: [
    "Static Hill: one glowing zone, points while you stand in it.",
    "Floor Fall: tiles drop away until one player is left.",
  ],
} as const

// What each builder says of the other's two, and Rules' settled three.
export const pitchTakes = {
  Rules:
    "Static Hill passes. Floor Fall: what do I decide every few seconds? Swap it for Grid Tag.",
  Arena: "Neon Heist passes. Grid Tag works if It glows. Settled: Heist, Hill, Tag.",
} as const

// The game a pick names: a pitch (its title and goal), or the person's own words, which take the
// goal their words suggest (loot or a bank a vault, a zone or a king a hill, anything else tag).
export const heroOf = (pick: number | string): Hero => {
  const pitch = typeof pick === "number" ? (pitches[pick] ?? pitches[0]) : undefined
  if (pitch) return { title: pitch.title, goal: pitch.goal, ...looks[pitch.goal] }
  const words = String(pick).trim() || pitches[0].title
  const goal = /heist|loot|bank|vault|steal/i.test(words)
    ? "vault"
    : /hill|zone|king|hold|capture/i.test(words)
      ? "hill"
      : "tag"
  return { title: words, goal, ...looks[goal] }
}

// ---- The page ----

const svgUri = (svg: string): string =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`

// Where the bots stand in the arena, as the skeleton spawns them.
const bots = [
  [420, 560],
  [1180, 600],
  [620, 760],
  [1000, 420],
] as const

// The game's page as its dev server serves it: the seed's skeleton arena (the player and its
// bots on a neon grid), or the team's game on it, shown as a snapshot because the demo's pane
// can't load a page. `shown` is how many times it was shown, each landing drawing a little more.
export const pageContent = (hero: Hero | undefined, shown: number): ItemContent => {
  const background = hero?.background ?? "#10101a"
  const accent = hero?.accent ?? "#7a7aff"
  const grid = [0, 1, 2, 3, 4, 5, 6, 7, 8]
    .map(
      (i) =>
        `<line x1="${200 + i * 150}" y1="320" x2="${200 + i * 150}" y2="860" stroke="${accent}" opacity="0.25"/><line x1="200" y1="${320 + i * 67}" x2="1400" y2="${320 + i * 67}" stroke="${accent}" opacity="0.25"/>`,
    )
    .join("")
  const rivals = bots
    .map(([x, y]) => `<circle cx="${x}" cy="${y}" r="22" fill="#ff5a3c" opacity="0.9"/>`)
    .join("")
  const goal =
    hero?.goal === "vault"
      ? `<rect x="740" y="530" width="120" height="90" fill="none" stroke="${accent}" stroke-width="6"/>`
      : hero?.goal === "hill"
        ? `<circle cx="800" cy="590" r="110" fill="${accent}" opacity="0.3"/>`
        : hero?.goal === "tag"
          ? `<circle cx="1180" cy="600" r="40" fill="none" stroke="${accent}" stroke-width="6"/>`
          : ""
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900"><rect width="1600" height="900" fill="${background}"/>
${grid}${goal}${rivals}<circle cx="800" cy="680" r="26" fill="${accent}"/>
<g font-family="ui-monospace, Menlo, Consolas, monospace" fill="${accent}">
<text x="800" y="150" font-size="64" font-weight="700" text-anchor="middle">${(hero?.title ?? "Arena").toUpperCase()}</text>
<text x="60" y="80" font-size="32">YOU 0 · BOTS 0</text><text x="1540" y="80" font-size="32" text-anchor="end">2:00</text></g></svg>`
  return {
    state: "ready",
    stamp: String(shown),
    content: { kind: "page", url: pageUrl, shown, live: false, snapshot: svgUri(svg) },
  }
}

// ---- The seed's files the builders change ----

// The skeleton's rules: the bots wander, and nobody wins.
export const rulesMain = [
  "// The rules: what a round is about, what the bots go for, and who wins.",
  'import { round } from "../kit/stage.js"',
  "",
  "export const goal = null",
  "",
  "export const botGoal = (bot) => bot.wander()",
  "",
  "export const score = (state) => state.time",
]

// The skeleton's arena: a flat grid, nothing on it.
export const arenaMain = [
  "// The arena: its layout, its pickups, its look and the HUD's words.",
  'import { ground, sky, ui } from "../kit/stage.js"',
  "",
  "export const build = (scene) => {",
  "  sky(scene)",
  "  ground(scene)",
  '  ui.hud("ARENA")',
  "}",
]

const rulesBuilt = (hero: Hero): string[] => [
  ...rulesMain.slice(0, 3),
  `export const goal = "${hero.goal}"`,
  "",
  hero.goal === "vault"
    ? "export const botGoal = (bot, state) => bot.chase(state.carrier ?? state.vault)"
    : hero.goal === "hill"
      ? "export const botGoal = (bot, state) => bot.shove(state.zone)"
      : "export const botGoal = (bot, state) => (bot.it ? bot.chase(state.nearest) : bot.flee(state.it))",
  "",
  "export const score = (state) => state.player.points - state.bestBot.points",
  "export const roundSeconds = 120",
]

const arenaBuilt = (hero: Hero): string[] => [
  ...arenaMain.slice(0, 3),
  "export const build = (scene) => {",
  `  sky(scene, "${hero.background}")`,
  `  ground(scene, "${hero.accent}")`,
  `  scene.add("${hero.goal}", { at: [0, 0] })`,
  '  scene.pickups(["dash", "shield"], 4)',
  `  ui.hud("${hero.title.toUpperCase()}")`,
  "}",
]

const seedOf = (path: string): readonly string[] | undefined =>
  path === rulesFile ? rulesMain : path === arenaFile ? arenaMain : undefined

const builtOf = (path: string, hero: Hero): string[] =>
  path === rulesFile ? rulesBuilt(hero) : arenaBuilt(hero)

// A seed file's lines as main has them, for its preview; none for any other.
export const mainOf = (path: string): string[] | undefined => {
  const lines = seedOf(path)
  return lines && [...lines]
}

// What a work does to a file in the merged preview: the lines it replaces (`at` from 1).
export const hunkOf = (path: string, hero: Hero | undefined): PreviewHunk | undefined => {
  const before = seedOf(path)
  if (!before || !hero) return undefined
  const after = builtOf(path, hero)
  return { at: 4, removed: before.length - 3, lines: after.slice(3), applies: true }
}

// ---- The builders' changes ----

// A diff of the lines `from` replaced by `to`, with three lines around, as git writes one.
const diffOf = (before: readonly string[], after: readonly string[], at: number): DiffHunk => {
  let first = 0
  while (before[first] === after[first]) first += 1
  let last = 0
  while (
    last < before.length - first &&
    last < after.length - first &&
    before[before.length - 1 - last] === after[after.length - 1 - last]
  )
    last += 1
  const from = Math.max(0, first - at)
  const removedTo = before.length - last
  const addedTo = after.length - last
  const tail = Math.min(at, last)
  const lines = [
    ...before.slice(from, first).map((text) => ({ kind: "context" as const, text })),
    ...before.slice(first, removedTo).map((text) => ({ kind: "remove" as const, text })),
    ...after.slice(first, addedTo).map((text) => ({ kind: "add" as const, text })),
    ...before
      .slice(removedTo, removedTo + tail)
      .map((text) => ({ kind: "context" as const, text })),
  ]
  return {
    oldStart: from + 1,
    oldCount: removedTo + tail - from,
    newStart: from + 1,
    newCount: addedTo + tail - from,
    lines,
  }
}

// A file a builder writes, as its work and its changes item list it.
export type Written = {
  readonly path: string
  readonly added: number
  readonly removed: number
  readonly status?: "added"
}

// The seed's files as Rules and Arena change them.
export const written = {
  rules: { path: rulesFile, added: 6, removed: 3 },
  arena: { path: arenaFile, added: 7, removed: 4 },
} as const satisfies Record<string, Written>

const changedFile = (file: Written): ChangedFile => ({
  path: file.path,
  oldPath: null,
  status: file.status ?? "modified",
  added: file.added,
  removed: file.removed,
  reindented: 0,
  binary: false,
  secret: false,
})

// A builder's changes against main, its work not committed yet, as its `changes` item shows it.
export const changesOf = (root: string, list: readonly Written[]): ChangesContent => {
  const files = list.map(changedFile)
  const added = files.reduce((sum, file) => sum + file.added, 0)
  const removed = files.reduce((sum, file) => sum + file.removed, 0)
  return {
    kind: "changes",
    root,
    base: "main",
    layers: [
      {
        id: "uncommitted",
        kind: "uncommitted",
        subject: "Work not committed yet",
        time: null,
        added,
        removed,
        files,
        truncated: false,
      },
    ],
    files,
    read: [],
    truncated: false,
  }
}

// The diffs of the seed files a builder changed: the skeleton's lines replaced by the game's.
export const diffsOf = (
  list: readonly Written[],
  hero: Hero,
): Readonly<Record<string, ChangeFileDiff>> =>
  Object.fromEntries(
    list.flatMap((file) => {
      const before = seedOf(file.path)
      if (!before) return []
      const after = builtOf(file.path, hero)
      return [
        [
          file.path,
          {
            run: {
              layers: ["uncommitted"],
              file: changedFile(file),
              big: false,
              badName: false,
              hunks: [diffOf(before, after, 3)],
              before: before.join("\n") + "\n",
              after: after.join("\n") + "\n",
            },
          },
        ],
      ]
    }),
  )
