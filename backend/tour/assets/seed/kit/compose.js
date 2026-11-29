// Puts a game together from the team's two files, with nothing drawn: src/world.js says where
// (a setting from kit/settings, its params, who plays and how it all looks and sounds) and
// src/game.js says what (the objective, places, weapons, scoring). The page (kit/game.js) and
// the headless sim (kit/sim.mjs) both start here, so a seed is the same round in each.
import * as settings from "./settings/index.js"
import * as actors from "./actors/index.js"
import { PICKUPS } from "./play/combat.js"

export { settings, actors }

// The things the kit itself spawns, and how they look unless the game says otherwise.
const KIT_THINGS = Object.fromEntries(Object.entries(PICKUPS).map(([k, p]) => [k, { shape: p.shape, color: p.color, size: 0.9, mark: false }]))

export const compose = ({ rules = {}, world = {} } = {}) => {
  const problems = []
  const name = world.setting ?? "greybox"
  const setting = settings[name] ?? settings.greybox
  if (!settings[name]) problems.push(`src/world.js: no setting "${name}" (there are ${Object.keys(settings).join(", ")}); using greybox`)
  const params = { ...world.params }
  // The map is the same every round: its own seed (world.map), not the round's.
  const layout = setting.layout(world.map ?? 1, params)
  const look = {
    ...setting.look,
    ...(world.accent != null && { accent: world.accent }),
    ...(world.accent2 != null && { accent2: world.accent2 }),
    ...world.look,
  }
  const actorOf = (kind, who) => {
    if (kind && typeof kind === "object" && typeof kind.create === "function") return kind
    if (actors[kind]) return actors[kind]
    if (kind != null) problems.push(`src/world.js: no actor "${kind}" for ${who} (there are ${Object.keys(actors).join(", ")}); using ${Object.keys(actors)[0]}`)
    return actors[Object.keys(actors)[0]]
  }
  const hero = actorOf(world.hero, "hero")
  const rivals = (Array.isArray(world.rivals) ? world.rivals : [world.rivals ?? world.hero]).map((k) => actorOf(k, "rivals"))

  // Places: the game's zones, each kind on a kind of the setting's spots (or its own points).
  //   zones: { hill: { on: "point", count: 3, radius: 4, label: "Hill" } }
  const places = []
  for (const [kind, spec] of Object.entries(rules.zones ?? {})) {
    const at = Array.isArray(spec.at) ? spec.at : layout.spots?.[spec.on ?? "point"] ?? []
    if (!at.length) problems.push(`src/game.js: zones.${kind} is on "${spec.on ?? "point"}", which ${setting.name} has none of`)
    at.slice(0, spec.count ?? at.length).forEach((p, index) => {
      const { on, at: _, count, ...extra } = spec
      places.push({ ...extra, kind, x: p.x, z: p.z, radius: spec.radius ?? p.r ?? 3.2, index })
    })
  }
  const style = (a, b) => Object.fromEntries([...new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])].map((k) => [k, { ...a?.[k], ...b?.[k] }]))

  // The player starts on the side nearest the camera (+z), so the round opens ahead of them,
  // not into the edge; the other starts are the bots'.
  const spots = { ...layout.spots }
  const starts = [...(spots.player ?? []), ...(spots.bot ?? [])]
  if (starts.length > 1) {
    const you = starts.reduce((a, b) => (b.z > a.z + 0.5 || (Math.abs(b.z - a.z) <= 0.5 && Math.abs(b.x) < Math.abs(a.x)) ? b : a))
    spots.player = [you]
    spots.bot = starts.filter((p) => p !== you)
  }
  // The arena kit/core.js runs: the setting's layout with the world's looks and words.
  const arena = {
    layout: layout.rows, cell: layout.cell ?? 2, spots, places,
    zones: style(rules.zones, world.zones),
    things: style({ ...KIT_THINGS, ...rules.things }, world.things),
    player: world.player, bots: world.bots, words: world.words, sounds: world.sounds, music: world.music,
    accent: look.accent, accent2: look.accent2,
  }
  return { setting, params, layout, look, hero, rivals, arena, problems }
}
