import type {
  ChangeFileDiff,
  ChangedFile,
  ChangesContent,
  DiffHunk,
  ItemContent,
} from "@novadeck/core/items"
import type { PreviewHunk } from "@novadeck/core/works"

// What the tour's agents show and change, as the runner's tour would have them: the seed
// project's files by name, the game's page (the seed's grey placeholder, then the game the person
// picked, in its world), and the builders' changes to the two files the seed gives them. Small
// and made here, not kept as files: the demo ships in the website's bundle, and this is loaded
// only as a story plays.

// The tour repo's files, as its Files panel lists them (the runner's seed, and the library it
// keeps out of git under vendor/).
export const tourEntries: readonly string[] = [
  ".gitattributes",
  ".gitignore",
  "README.md",
  "dev.mjs",
  "dev.py",
  "index.html",
  ...[
    "README.md",
    "actors/capsule.js",
    "actors/drone.js",
    "actors/hoverbike.js",
    "actors/index.js",
    "actors/mech.js",
    "actors/runner.js",
    "audio.js",
    "bots.js",
    "compose.js",
    "core.js",
    "fx3d.js",
    "game.js",
    "hud.js",
    "play/abilities.js",
    "play/combat.js",
    "play/fight.js",
    "play/loadout.js",
    "play/weapons.js",
    "samples/crown/game.js",
    "samples/crown/world.js",
    "samples/heist/game.js",
    "samples/heist/world.js",
    "samples/overclock/game.js",
    "samples/overclock/world.js",
    "settings/docks.js",
    "settings/greybox.js",
    "settings/index.js",
    "settings/rooftops.js",
    "settings/streets.js",
    "settings/vault.js",
    "settings/wasteland.js",
    "sim.mjs",
    "stage.js",
    "ui.js",
    "world.js",
  ].map((name) => `kit/${name}`),
  "src/game.js",
  "src/main.js",
  "src/style.css",
  "src/world.js",
  "vendor/",
]

export const tourIgnored: readonly string[] = ["vendor/"]

export const gameFile = "src/game.js"
export const worldFile = "src/world.js"

// The two builders the lead opens first, as its brief names them: the role each names itself
// by, the branch its worktree is on and the seed file it changes (the runner's `parts`).
export const teamParts = [
  {
    role: "Rules",
    branch: "rules",
    file: gameFile,
    summary: "Builds the game's rules and the bots",
  },
  {
    role: "World",
    branch: "world",
    file: worldFile,
    summary: "Builds the world, its hero and its look",
  },
] as const

// The teammate the lead opens once both first versions are in: it plays and reports.
export const playtester = { role: "Playtester", summary: "Plays the game and reports" } as const

// The address the game's page is at.
export const pageUrl = "http://127.0.0.1:5173/"
export const serverCommand = "node dev.mjs 5173"

// ---- The game ----

// The kit's worlds a game is played in (its settings), as a pitch names them, and their colours.
type WorldName = "streets" | "rooftops" | "vault" | "docks" | "wasteland"
const worlds: Readonly<
  Record<WorldName, { label: string; actor: string; background: string; accent: string }>
> = {
  streets: { label: "Streets", actor: "runner", background: "#0b0a1a", accent: "#ff4fd8" },
  rooftops: { label: "Rooftops", actor: "hoverbike", background: "#120626", accent: "#22e5ee" },
  vault: { label: "Vault", actor: "mech", background: "#06161a", accent: "#29ffa8" },
  docks: { label: "Docks", actor: "drone", background: "#04121f", accent: "#ffb000" },
  wasteland: { label: "Wasteland", actor: "hoverbike", background: "#1a0b22", accent: "#ff7a3c" },
}

// The game the person picked: a pitch the builders settled, or their own words; the world it's
// played in and who you play as.
export type Hero = {
  // The game's title: the pitch the person picked, or their own words.
  readonly title: string
  // What the player goes for, drawn in the middle of its world.
  readonly goal: "vault" | "hill" | "tag"
  // The kit's setting and actor (src/world.js `setting`, `hero`).
  readonly world: WorldName
  readonly actor: string
  readonly background: string
  readonly accent: string
}

// The three games Rules and World settle between them and Rules sends the lead: a title, and a
// line naming the world, the hero and the play, as the builders' task words a pitch; what the
// player goes for; and the world and actor World sets.
const pitch = (
  title: string,
  world: WorldName,
  actor: string,
  heroes: string,
  play: string,
  goal: Hero["goal"],
) => ({ title, line: `${worlds[world].label} · ${heroes} · ${play}`, goal, world, actor })

export const pitches = [
  pitch(
    "Neon Heist",
    "streets",
    "runner",
    "runners",
    "grab loot from the vault and bank it before the bots catch you",
    "vault",
  ),
  pitch(
    "Static Hill",
    "rooftops",
    "hoverbike",
    "hover-bikes",
    "hold the glowing pad while rivals ram you off it",
    "hill",
  ),
  pitch(
    "Grid Tag",
    "vault",
    "mech",
    "mechs",
    "whoever's It when the buzzer goes loses. Don't be It",
    "tag",
  ),
] as const

// The two each builder pitches the other, from its own angle and in two worlds, before they
// settle the three.
export const builderPitches = {
  Rules: [
    "Neon Heist: Streets · runners · grab loot, bank it, the bots hunt whoever carries it.",
    "Grid Tag: Vault · mechs · tag passes It; whoever's It at the buzzer loses.",
  ],
  World: [
    "Static Hill: Rooftops · hover-bikes · one glowing pad over the abyss, points while you hold it.",
    "Pier Fall: Docks · drones · the piers sink one by one until one rider is left.",
  ],
} as const

// What each builder says of the other's two, and Rules' settled three.
export const pitchTakes = {
  Rules: "Static Hill passes. Pier Fall: what do I decide every few seconds? Swap it for Grid Tag.",
  World:
    "Neon Heist passes. Grid Tag works if It glows. Settled: Heist, Hill, Tag, in three worlds.",
} as const

// The game a pick names: a pitch (its title, goal, world and hero), or the person's own words,
// which take the goal and the world their words suggest (loot or a bank a heist, a zone or a
// king a hill, anything else tag; roofs, a vault, docks or a desert, else the streets).
export const heroOf = (pick: number | string): Hero => {
  const chosen = typeof pick === "number" ? (pitches[pick] ?? pitches[0]) : undefined
  if (chosen) {
    const { title, goal, world, actor } = chosen
    return {
      title,
      goal,
      world,
      actor,
      background: worlds[world].background,
      accent: worlds[world].accent,
    }
  }
  const words = String(pick).trim() || pitches[0].title
  const goal = /heist|loot|bank|steal|data/i.test(words)
    ? "vault"
    : /hill|zone|king|hold|capture/i.test(words)
      ? "hill"
      : "tag"
  const world: WorldName = /roof|sky|abyss|bridge/i.test(words)
    ? "rooftops"
    : /vault|server|rack/i.test(words)
      ? "vault"
      : /dock|harbou?r|pier|water|sea/i.test(words)
        ? "docks"
        : /waste|desert|sand|dusk|dune/i.test(words)
          ? "wasteland"
          : "streets"
  const { actor, background, accent } = worlds[world]
  return { title: words, goal, world, actor, background, accent }
}

// ---- The page ----

const svgUri = (svg: string): string =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`

// Where the bots stand, as the round spawns them.
const bots = [
  [420, 560],
  [1180, 600],
  [620, 760],
  [1000, 420],
] as const

// A shape of a world: a box, filled and outlined.
const box = (x: number, y: number, w: number, h: number, fill: string, stroke: string): string =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}" stroke-width="4"/>`

// The world a game is played in, drawn from above: a few shapes that say which it is.
const worldArt = (hero: Hero): string => {
  const { accent } = hero
  switch (hero.world) {
    case "streets": {
      // City blocks with lit windows, the avenues between them, rain.
      const blocks = [
        [220, 260, 360, 220],
        [1020, 260, 360, 220],
        [220, 700, 360, 160],
        [1020, 700, 360, 160],
      ]
        .map(([x, y, w, h]) => {
          const windows = Array.from(
            { length: 12 },
            (_, i) =>
              `<rect x="${x! + 24 + (i % 6) * 56}" y="${y! + 30 + Math.floor(i / 6) * 70}" width="26" height="16" fill="${i % 3 ? "#ffb347" : "#5ad1ff"}" opacity="0.8"/>`,
          ).join("")
          return box(x!, y!, w!, h!, "#1a1530", accent) + windows
        })
        .join("")
      const rain = Array.from(
        { length: 40 },
        (_, i) =>
          `<line x1="${(i * 137) % 1600}" y1="${(i * 71) % 900}" x2="${((i * 137) % 1600) - 12}" y2="${((i * 71) % 900) + 40}" stroke="#7fb6ff" opacity="0.35"/>`,
      ).join("")
      return `${blocks}<line x1="800" y1="240" x2="800" y2="900" stroke="#f0f0f0" stroke-dasharray="30 30" opacity="0.35" stroke-width="6"/>${rain}`
    }
    case "rooftops": {
      // Platforms and bridges over a glowing abyss, towers far below.
      const glow = `<radialGradient id="abyss"><stop offset="0" stop-color="${accent}" stop-opacity="0.45"/><stop offset="1" stop-color="${hero.background}" stop-opacity="0"/></radialGradient><rect width="1600" height="900" fill="url(#abyss)"/>`
      const roofs = [
        [260, 300, 380, 260],
        [960, 300, 380, 260],
        [610, 560, 380, 260],
      ]
        .map(([x, y, w, h]) => box(x!, y!, w!, h!, "#23233a", accent))
        .join("")
      const bridges = `${box(640, 400, 320, 50, "#2c2c48", "#8888aa")}${box(480, 560, 50, 120, "#2c2c48", "#8888aa")}${box(1070, 560, 50, 120, "#2c2c48", "#8888aa")}`
      return `${glow}${bridges}${roofs}`
    }
    case "vault": {
      // Rows of server racks with their lights, a cable trench down the middle.
      const racks = [280, 460, 740, 920]
        .flatMap((y) => [200, 920].map((x) => [x, y]))
        .map(([x, y]) => {
          const lights = Array.from(
            { length: 14 },
            (_, i) =>
              `<circle cx="${x! + 30 + i * 32}" cy="${y! + 30}" r="5" fill="${i % 4 ? accent : "#ff5a3c"}"/>`,
          ).join("")
          return box(x!, y!, 480, 60, "#0e2a30", accent) + lights
        })
        .join("")
      return `<rect x="780" y="240" width="40" height="660" fill="#ff9a1a" opacity="0.5"/>${racks}`
    }
    case "docks": {
      // Dark water, piers, containers, a crane.
      const water = Array.from(
        { length: 14 },
        (_, i) =>
          `<path d="M0 ${300 + i * 45} q200 -12 400 0 t400 0 t400 0 t400 0" fill="none" stroke="#1d5f8f" opacity="0.5"/>`,
      ).join("")
      const containers = [
        [300, 330, "#c23b22"],
        [460, 330, "#2266cc"],
        [1060, 600, "#e0a020"],
        [1220, 600, "#2a9d5c"],
      ]
        .map(([x, y, c]) => box(x as number, y as number, 140, 70, c as string, "#00000066"))
        .join("")
      return `${water}${box(240, 300, 420, 140, "#3a3a46", "#9090a0")}${box(1000, 570, 420, 140, "#3a3a46", "#9090a0")}${box(620, 470, 360, 60, "#3a3a46", "#9090a0")}${containers}<line x1="1300" y1="260" x2="1100" y2="520" stroke="${accent}" stroke-width="10"/>`
    }
    case "wasteland": {
      // A dusk sky with a striped sun on the horizon, sand, ruined pillars.
      const sun = `<circle cx="800" cy="330" r="160" fill="${accent}"/>${[0, 1, 2, 3].map((i) => `<rect x="620" y="${360 + i * 28}" width="360" height="${8 + i * 3}" fill="${hero.background}"/>`).join("")}`
      const sand = `<rect x="0" y="470" width="1600" height="430" fill="#5a2c46"/>`
      const pillars = [
        [300, 560],
        [420, 620],
        [1180, 580],
        [1300, 640],
        [760, 780],
      ]
        .map(([x, y]) => box(x!, y!, 60, 120, "#8a3a52", "#ff9a7a"))
        .join("")
      return `${sun}${sand}${pillars}`
    }
  }
}

// What the player goes for, in the middle.
const goalArt = (hero: Hero): string =>
  hero.goal === "vault"
    ? `<rect x="740" y="530" width="120" height="90" fill="none" stroke="${hero.accent}" stroke-width="6"/>`
    : hero.goal === "hill"
      ? `<circle cx="800" cy="590" r="110" fill="${hero.accent}" opacity="0.3"/>`
      : `<circle cx="1180" cy="600" r="40" fill="none" stroke="${hero.accent}" stroke-width="6"/>`

// The game's page as its dev server serves it: the seed's grey placeholder (white boxes, the
// player and its bots as capsules, "Your game goes here"), or the team's game in its world,
// shown as a snapshot because the demo's pane can't load a page. `shown` is how many times it
// was shown, each landing drawing a little more.
export const pageContent = (hero: Hero | undefined, shown: number): ItemContent => {
  const background = hero?.background ?? "#8a8f98"
  const accent = hero?.accent ?? "#ffffff"
  const scene = hero
    ? worldArt(hero) + goalArt(hero)
    : [
        [300, 330, 160, 110],
        [1140, 330, 160, 110],
        [300, 700, 160, 110],
        [1140, 700, 160, 110],
        [700, 420, 200, 70],
      ]
        .map(
          ([x, y, w, h]) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="#f2f2f2"/>`,
        )
        .join("")
  const rivals = bots
    .map(
      ([x, y]) =>
        `<circle class="bot" cx="${x}" cy="${y}" r="22" fill="${hero ? "#ff5a3c" : "#b4b4b4"}" opacity="0.9"/>`,
    )
    .join("")
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900"><rect width="1600" height="900" fill="${background}"/>
${scene}${rivals}<circle cx="800" cy="680" r="26" fill="${accent}"/>
<g font-family="ui-monospace, Menlo, Consolas, monospace" fill="${accent}">
<text x="800" y="150" font-size="64" font-weight="700" text-anchor="middle">${(hero?.title ?? "Your game goes here").toUpperCase()}</text>
<text x="60" y="80" font-size="32">YOU 0 · BOTS 0</text><text x="1540" y="80" font-size="32" text-anchor="end">2:00</text></g></svg>`
  return {
    state: "ready",
    stamp: String(shown),
    content: { kind: "page", url: pageUrl, shown, live: false, snapshot: svgUri(svg) },
  }
}

// ---- The seed's files the builders change ----

// The placeholder's game: cubes lie about, and running over one is a point.
export const gameMain = [
  "// The game: what you do, what the bots want, how you score, when a round ends.",
  "// kit/README.md lists all of it; kit/samples/ holds whole games to start from.",
  "",
  "export default {",
  '  name: "Your game goes here",',
  '  setup(game) { for (const spot of game.spots("item")) game.spawn("cube", spot) },',
  "  touch(actor, thing, game) { thing.remove(); game.score(actor, 1) },",
  '  bot(bot, game) { return { go: game.nearest(bot, game.things("cube")) } },',
  "}",
]

// The placeholder's world: the greybox and capsules.
export const worldMain = [
  "// Where the game is played and how it looks: the world, who plays as what, colours, words.",
  "// kit/README.md lists the worlds (settings) and actors.",
  "",
  "export default {",
  '  setting: "greybox",',
  '  hero: "capsule",',
  '  rivals: "capsule",',
  "}",
]

const gameBuilt = (hero: Hero): string[] => [
  ...gameMain.slice(0, 4),
  `  name: "${hero.title}",`,
  '  weapons: ["smg", "scatter"], abilities: ["shield", "emp"], pickups: ["health"],',
  `  zones: { ${hero.goal}: { on: "point", count: 3, radius: 3.4 } },`,
  hero.goal === "vault"
    ? '  bot(bot, game) { return bot.data.loot ? { go: game.nearest(bot, game.zones("vault")) } : { hunt: game.leader() } },'
    : hero.goal === "hill"
      ? '  bot(bot, game) { return { go: game.zones("hill")[0], stop: 1.5, circle: true } },'
      : "  bot(bot, game) { return bot === game.state.it ? { hunt: game.leader() } : { flee: game.state.it } },",
  "}",
]

const worldBuilt = (hero: Hero): string[] => [
  ...worldMain.slice(0, 4),
  `  setting: "${hero.world}",`,
  `  hero: "${hero.actor}",`,
  `  rivals: "${hero.actor}",`,
  `  accent: 0x${hero.accent.slice(1)},`,
  `  title: { kicker: "${hero.title.toUpperCase()} // LIVE" },`,
  "}",
]

const seedOf = (path: string): readonly string[] | undefined =>
  path === gameFile ? gameMain : path === worldFile ? worldMain : undefined

const builtOf = (path: string, hero: Hero): string[] =>
  path === gameFile ? gameBuilt(hero) : worldBuilt(hero)

// A seed file's lines as main has them, for its preview; none for any other.
export const mainOf = (path: string): string[] | undefined => {
  const lines = seedOf(path)
  return lines && [...lines]
}

// What a work does to a file in the merged preview: the lines it replaces (`at` from 1), all of
// them after the file's opening.
export const hunkOf = (path: string, hero: Hero | undefined): PreviewHunk | undefined => {
  const before = seedOf(path)
  if (!before || !hero) return undefined
  const after = builtOf(path, hero)
  return { at: 5, removed: before.length - 4, lines: after.slice(4), applies: true }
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

// The seed's files as Rules and World change them.
export const written = {
  game: { path: gameFile, added: 4, removed: 4 },
  world: { path: worldFile, added: 5, removed: 3 },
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
