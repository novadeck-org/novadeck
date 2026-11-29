// The round's logic with nothing drawn: the world, the actors, the bots, zones, things, shots,
// timers and the rules' calls, stepped at 60 a second. kit/game.js runs it in the page and draws
// it; kit/sim.mjs runs it in node to measure rounds. Neither three.js nor the page is touched
// here: whatever the picture needs goes through `present` (the stage, effects, sound, HUD), and
// headless runs pass `nothing` for those parts.
import { createWorld } from "./world.js"
import { MOVES, stepActor } from "./moves.js"
import { createBrain, persona } from "./bots.js"
import { createCombat } from "./play/combat.js"

export const STEP = 1 / 60
const GUARD = 1 // seconds a runner that landed a dash can't be dashed back
const BOT_NAMES = ["Kestrel", "Nyx.exe", "Juno-9", "Sable", "Razorfin", "Vex", "Mirage", "Hexley", "Static", "Koi", "Deadbolt", "Wraith"]
const BOT_COLORS = [0xff2bd6, 0xffb000, 0x8b5cff, 0x29ffa8, 0xff3b5c, 0xff7a1a, 0x4d7cff, 0xd6ff3b]
// What the game's moments sound like unless arena.sounds says otherwise.
const DEFAULT_SOUNDS = { score: "coin", pickup: "pickup", dash: "dash", bump: "hit", hit: "hit", hurt: "hurt", explode: "explode", shoot: "laser", countdown: "click", go: "powerup", tick: "click", win: "win", lose: "lose" }
const SOUNDS = new Set(["shoot", "laser", "hit", "hurt", "explode", "jump", "land", "pickup", "coin", "powerup", "heal", "magic", "step", "dash", "click", "select", "error", "alarm", "win", "lose", "levelup"])

export const mulberry32 = (seed) => () => {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const pointOf = (t) => (t && Number.isFinite(t.x) && Number.isFinite(t.z) ? t : null)

// Anything at all: every field, call and `new` of it gives it back. The headless stand-in for the
// picture's parts, so rules that make HUD bars, bursts or meshes run the same with nothing drawn.
export const nothing = new Proxy(function () {}, {
  get: (_, k) => (k === "then" ? undefined : k === Symbol.toPrimitive ? () => 0 : k === Symbol.iterator ? function* () {} : nothing),
  set: () => true,
  apply: () => nothing,
  construct: () => nothing,
})

// A zone's picture with nothing drawn: it only keeps its colour.
const plainZone = (style, accent) => {
  let color = style.color ?? accent ?? 0xffffff
  return { color: { getHex: () => color }, set: (c) => { color = c }, fill() {}, pulse() {}, update() {} }
}

// rules, arena: the game's two files. seed: the round's random seed. watch: the player plays as a
// bot. present: the picture's parts (all optional): THREE, stage, fx, juice, audio, ui, input, hud,
// look, errors (a list the warnings go to), makeView(world) → the arena's picture ({ addZone,
// addThing, remove }), actorMesh(color, { player }), shotMesh(shot, angle), moveShot(shot),
// dropShot(shot), ready(game) (before rules.init), idle() (each step out of play),
// playerInput() → the person's input in play, and ended(result) → a promise that resolves once
// the next round may start (none: the round stays ended).
export const createCore = ({ rules = {}, arena = {}, seed = 1, watch = false, present = {} } = {}) => {
  const part = (name) => present[name] ?? nothing
  const stage = part("stage"), fx = part("fx"), juice = part("juice"), audio = part("audio")
  const ui = part("ui"), input = part("input"), hud = part("hud")
  const look = present.look ?? { accent: arena.accent ?? 0xff2bd6, accent2: arena.accent2 ?? 0x19e6ff }
  const errors = present.errors ?? []
  const random = mulberry32(seed)
  const words = { score: "Score", time: "Time", standings: "Standings", unit: "", ...arena.words }

  // ---- the world
  const legend = { ...arena.legend }
  const world = createWorld(arena.layout, legend, { cell: arena.cell ?? 2, spots: arena.spots })
  // The game's places (compose.js: src/game.js zones on the setting's spots) join the legend's.
  for (const p of arena.places ?? []) world.zones.push(p)
  const view = present.makeView?.(world) ?? { addZone: (z, style) => plainZone(style, look.accent), addThing: () => nothing, remove() {} }

  const warned = new Set()
  const game = {
    THREE: present.THREE ?? nothing, stage, fx, juice, audio, ui, input, hud, world, rules, arena, words, random,
    fx3d: present.fx3d ?? nothing,
    phase: "title", time: 0, timeLeft: rules.roundSeconds ?? 120, round: 0, watch,
    actors: [], bots: [], player: null, state: {},
    warn(where, error) {
      if (warned.has(where)) return
      if (present.quiet !== true) console.error(`${where}:`, error)
      warned.add(where)
      errors.push(`${where} threw: ${error?.message ?? error}`)
      hud.feed([`⚠ ${where} threw: ${error?.message ?? error}`])
    },
  }
  const call = (name, ...args) => {
    const fn = rules[name]
    if (typeof fn !== "function") return undefined
    try { return fn.apply(rules, args) } catch (e) { game.warn(`rules.${name}`, e) }
    return undefined
  }

  // ---- helpers the rules use
  game.dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z)
  game.nearest = (from, list, filter) => {
    let best = null, bd = Infinity
    for (const o of list) {
      if (o === from || o.removed || o.alive === false || hidden.has(o) || (filter && !filter(o))) continue
      const d = game.dist(from, o)
      if (d < bd) { bd = d; best = o }
    }
    return best
  }
  game.spots = (kind) => world.spots[kind] ?? []
  game.randomSpot = () => world.randomSpot(random)
  game.pick = (list) => list[(random() * list.length) | 0]
  game.sound = (name, o = {}) => {
    const mapped = arena.sounds && name in arena.sounds ? arena.sounds[name] : DEFAULT_SOUNDS[name] ?? name
    if (!mapped || !SOUNDS.has(mapped)) return
    let volume = o.volume ?? 1
    const at = pointOf(o.at)
    if (at && game.player) volume *= clamp(1 - game.dist(at, game.player.view) / 45, 0.12, 1)
    audio.play(mapped, { ...o, volume })
  }
  game.say = (...parts) => hud.feed(parts)
  game.toast = (text, o) => ui.toast(text, o)
  game.banner = (text, sub) => ui.banner(text, { sub })
  game.mark = (target, o) => hud.mark(target, o)

  // Timers on the game's clock: they pause with it and end with the round.
  let timers = []
  game.after = (seconds, fn) => { const t = { at: game.time + seconds, fn }; timers.push(t); return () => { t.done = true } }
  game.every = (seconds, fn) => { const t = { at: game.time + seconds, fn, every: seconds }; timers.push(t); return () => { t.done = true } }

  // What a bot's brain asks the rules again with some targets taken out of the lists the rules
  // read (game.zones, game.things, game.nearest): the rules' own second choice (kit/bots.js).
  const hidden = new Set()
  game.without = (targets, fn) => {
    for (const t of targets) hidden.add(t)
    try { return fn() } finally { hidden.clear() }
  }

  // ---- zones (from the layout's legend) and things (spawned by the rules)
  const zoneStyle = (z) => ({ ...arena.zones?.[z.kind], ...(z.color != null && { color: z.color }), ...(z.label != null && { label: z.label }) })
  game.zoneList = world.zones.map((z) => {
    const style = zoneStyle(z)
    const v = view.addZone(z, style)
    const zone = {
      ...z, kind: z.kind, index: z.index, x: z.x, z: z.z, radius: z.radius, label: style.label ?? "", data: {}, owner: null, inside: [],
      holder: null, contested: false, isZone: true,
      get color() { return v.color.getHex() },
      setColor: (c) => v.set(c ?? style.color ?? look.accent),
      fill: (k) => v.fill(k),
      pulse: () => v.pulse(),
      view: v,
    }
    zone.marker = style.label ? hud.mark(zone, { label: style.label, color: v.color.getHex(), height: 4.5 }) : null
    return zone
  })
  game.zones = (kind) => game.zoneList.filter((z) => (!kind || z.kind === kind) && !hidden.has(z))

  let thingList = []
  game.spawn = (kind, at, o = {}) => {
    const p = pointOf(at) ?? game.randomSpot()
    const style = { ...arena.things?.[kind], ...o.look }
    const thing = { kind, x: p.x, z: p.z, radius: o.radius ?? style.radius ?? 0.9, value: o.value ?? style.value ?? 1, data: { ...o.data }, removed: false, born: game.time, isThing: true }
    thing.mesh = view.addThing(thing, style)
    thing.move = (x, z) => { thing.x = x; thing.z = z; thing.mesh.position.set(x, 0, z) }
    thing.remove = (r = {}) => {
      if (thing.removed) return
      thing.removed = true
      thing.marker?.remove()
      if (r.burst !== false) fx.burst("pickup", { x: thing.x, y: 1, z: thing.z }, { color: style.color ?? look.accent2 })
      view.remove(thing.mesh)
    }
    if (style.mark) thing.marker = hud.mark(thing, { label: style.mark === true ? kind : style.mark, color: style.color ?? look.accent2 })
    thingList.push(thing)
    fx.burst("sparks", { x: p.x, y: 1, z: p.z }, { color: style.color ?? look.accent2, count: 10 })
    return thing
  }
  game.things = (kind) => thingList.filter((t) => !t.removed && (!kind || t.kind === kind) && !hidden.has(t))

  // ---- fighting (kit/play/combat.js): weapons, abilities, health, pickups
  const combat = (game.combat = createCombat(game))

  // ---- actors
  const moves = { ...MOVES, ...rules.moves }
  let nextId = 0
  let standingsDirty = true
  const makeActor = (o) => {
    const color = o.color ?? 0xffffff
    const mesh = present.actorMesh?.(color, { player: o.isPlayer, kind: o.kind, scale: o.scale, name: o.name }) ?? nothing
    stage.scene.add(mesh)
    const a = {
      id: nextId++, name: o.name, color, isPlayer: !!o.isPlayer, isBot: !o.isPlayer,
      x: 0, z: 0, vx: 0, vz: 0, kx: 0, kz: 0, facing: -Math.PI / 2, aim: -Math.PI / 2,
      ...moves, ...(o.isPlayer ? rules.player : rules.botMoves), ...o.moves, ranked: o.ranked ?? true,
      dashT: 0, dashCd: 0, dashX: 0, dashZ: 1, stunT: 0, safeT: 0, guardT: 0,
      score: 0, alive: true, data: { ...o.data }, tag: "", mesh, view: { x: 0, z: 0 }, prev: { x: 0, z: 0 }, flashT: 0, input: null,
      get dashing() { return this.dashT > 0 },
      get dashReady() { return this.dashCd === 0 },
      get speedNow() { return Math.hypot(this.vx, this.vz) },
    }
    a.base = { speed: a.speed, accel: a.accel, friction: a.friction, dashSpeed: a.dashSpeed, dashTime: a.dashTime, dashCooldown: a.dashCooldown, radius: a.radius, maxHp: a.maxHp }
    a.hp = a.maxHp
    a.trail = fx.emitter("trail", mesh.userData.body, { color })
    a.trail.stop()
    a.knock = (from, power = 10) => {
      const f = pointOf(from) ?? { x: a.x - Math.cos(a.facing), z: a.z - Math.sin(a.facing) }
      const dx = a.x - f.x, dz = a.z - f.z, d = Math.hypot(dx, dz) || 1
      a.kx += (dx / d) * power
      a.kz += (dz / d) * power
      a.flashT = 0.15
      fx.burst("sparks", { x: a.x, y: 0.9, z: a.z }, { color, count: 16 })
      if (a.isPlayer) { juice.shake(clamp(power / 30, 0.15, 0.6)); juice.hitstop(0.04) }
    }
    a.stun = (seconds = 0.6) => { a.stunT = Math.max(a.stunT, seconds) }
    a.boost = (field, factor, seconds) => {
      a[field] = a.base[field] * factor
      game.after(seconds, () => { a[field] = a.base[field] })
    }
    a.damage = (n, by) => {
      if (!a.alive || a.safeT > 0 || game.phase !== "play" && game.phase !== "title") return
      // The rules may change a hit or call it off: hit(target, by, n, game) → a number, or false.
      if (typeof rules.hit === "function") {
        const said = call("hit", a, by, n, game)
        if (said === false) return
        if (Number.isFinite(said)) n = said
        if (!a.alive || n <= 0) return
      }
      a.hp -= n
      a.lastHitBy = by
      combat.hurt(a)
      a.flashT = 0.15
      // A number floats for the hits you give and take, as NIGHTHAUL's; bots' fights stay quiet.
      if (a.isPlayer || by?.isPlayer) juice.float(`-${Math.round(n)}`, { x: a.x, y: 2.4, z: a.z }, { color: a.isPlayer ? 0xff4d6d : 0xffffff })
      if (a.isPlayer) { juice.shake(0.3); stage.post.flash?.(0xff2050, 0.18); game.sound("hurt") }
      else if (by?.isPlayer) game.sound("hit", { volume: 0.6 })
      if (a.hp <= 0) {
        a.hp = 0
        if (call("down", a, by, game) !== false) a.kill(by)
      }
    }
    a.kill = (by, respawn = rules.respawn ?? rules.respawnSeconds ?? (combat.on ? 3 : 2.5)) => {
      if (!a.alive) return
      a.alive = false
      a.mesh.visible = false
      a.trail.stop()
      // fx3d's pieces where there is a picture, sized for this camera (its explosion() is
      // NIGHTHAUL's, made for a camera twice as far: its floor flash would cover a third of the view).
      if (present.fx3d) {
        present.fx3d.burst(a.x, 1.2, a.z, color, 55, 12)
        present.fx3d.ring(a.x, a.z, color, 0.4, 3.5, 0.4)
        present.fx3d.flash(a.x, a.z, color, 4, 0.35)
      }
      else fx.burst("explosion", { x: a.x, y: 0.8, z: a.z }, { color })
      game.sound("explode", { at: a, volume: 0.8 })
      if (by && by !== a) game.say(by, " took out ", a)
      if (a.isPlayer || by?.isPlayer) juice.shake(a.isPlayer ? 0.7 : 0.35)
      if (respawn !== false) game.after(respawn, () => !a.removed && a.respawn())
    }
    a.remove = () => {
      a.removed = true
      a.alive = false
      a.trail.stop()
      stage.scene.remove(mesh)
      standingsDirty = true
    }
    a.respawn = (at) => {
      const p = pointOf(at) ?? spawnPoint(a)
      a.x = a.prev.x = a.view.x = p.x
      a.z = a.prev.z = a.view.z = p.z
      a.vx = a.vz = a.kx = a.kz = 0
      a.hp = a.maxHp
      a.alive = true
      a.safeT = combat.on ? 1.6 : 1
      a.mesh.visible = true
      a.abilT = 0; a.slowT = 0; a.stunT = 0
      fx.burst("portal", { x: a.x, y: 0.2, z: a.z }, { color })
    }
    game.actors.push(a)
    return a
  }
  let spawnTurn = 0
  const spawnPoint = (a) => {
    const list = a.isPlayer ? game.spots("player") : game.spots("bot")
    const all = list.length ? list : game.spots("player").concat(game.spots("bot"))
    if (!all.length) return game.randomSpot()
    // The spot furthest from everyone else, of a few tried.
    let best = all[(spawnTurn++) % all.length], bs = -1
    for (const s of all) {
      const d = Math.min(...game.actors.filter((o) => o !== a && o.alive).map((o) => game.dist(s, o)), 99)
      if (d > bs + 0.01) { bs = d; best = s }
    }
    return best
  }

  game.player = makeActor({ name: arena.player?.name ?? "You", color: arena.player?.color ?? look.accent2 ?? 0x19e6ff, isPlayer: true, kind: "hero" })
  const botCount = clamp(rules.bots ?? 5, 0, 12)
  const names = arena.bots?.names ?? BOT_NAMES, colors = arena.bots?.colors ?? BOT_COLORS
  for (let i = 0; i < botCount; i++) {
    const b = makeActor({ name: names[i % names.length], color: colors[i % colors.length], kind: i })
    b.persona = persona(i + 1, random)
    b.brain = createBrain(b, game)
    game.bots.push(b)
  }
  // A bot that joins mid-round (an enemy wave, a reinforcement); gone at the round's end.
  game.addBot = (o = {}) => {
    const b = makeActor({ name: o.name ?? game.pick(names), color: o.color ?? game.pick(colors), moves: o.moves, ranked: o.ranked, data: o.data, kind: o.actor ?? game.bots.length, scale: o.scale })
    b.weapon = o.weapon === undefined ? undefined : o.weapon
    b.ability = o.ability === undefined ? undefined : o.ability
    b.team = o.team
    combat.arm(b, game.actors.length)
    b.persona = { ...persona(game.actors.length, random), ...o.persona }
    b.brain = createBrain(b, game)
    b.temporary = true
    if (o.hp != null) b.maxHp = b.hp = o.hp
    game.bots.push(b)
    b.respawn(o.at)
    b.safeT = 0
    standingsDirty = true
    return b
  }
  const ranked = () => game.actors.filter((a) => a.ranked && !a.removed)
  game.ranked = ranked

  // In the title's attract mode the player's runner plays itself.
  game.player.persona = persona(0, random)
  // Watching, the player is a steady all-round bot of its own, so a round shows the objective played.
  if (watch) Object.assign(game.player.persona, { skill: 0.6, aggro: 0.5, greed: 4, nerve: 0.5 })
  const autopilot = createBrain(game.player, game)
  game.player.brain = autopilot

  const scoreCounter = ui.counter(words.score)
  game.score = (a, n = 1, why) => {
    if (!a || !n) return
    a.score += n
    juice.float(`${n > 0 ? "+" : ""}${n}`, { x: a.view.x, y: 2.6, z: a.view.z }, { color: n > 0 ? 0xffd34d : 0xff4d6d })
    if (a.isPlayer) { scoreCounter.set(a.score); game.sound("score", { volume: 0.7 }) }
    if (why) game.say(a, ` ${why}`)
    standingsDirty = true
  }
  game.leader = () => [...ranked()].sort((x, y) => y.score - x.score)[0]

  // Scores whoever holds a zone (zone.holder: the one alone in it, or the strongest presence when
  // it's contested): `rate` points a second alone, `contested` times that with rivals in it too.
  // Whole points float up as they come. Returns the holder, or null.
  const earned = new Map()
  game.hold = (zone, dt, { rate = 1, contested = 0.5 } = {}) => {
    const h = zone?.holder
    if (!h) return null
    const sum = (earned.get(h) ?? 0) + dt * rate * (zone.contested ? contested : 1)
    const whole = Math.floor(sum)
    earned.set(h, sum - whole)
    h.scoredAt = game.time
    if (whole) game.score(h, whole)
    return h
  }

  // ---- projectiles: a glow that flies, stops at walls (cover lets it over), hits actors
  const shots = []
  game.shoot = (from, at, o = {}) => {
    const p = pointOf(at)
    const angle = typeof at === "number" ? at : p ? Math.atan2(p.z - from.z, p.x - from.x) : from.aim
    const color = o.color ?? from.color
    const s = {
      from, x: from.x + Math.cos(angle) * (from.radius + 0.3), z: from.z + Math.sin(angle) * (from.radius + 0.3),
      dx: Math.cos(angle), dz: Math.sin(angle), speed: o.speed ?? 32, left: o.range ?? 26, damage: o.damage ?? 25,
      radius: o.radius ?? 0.25, knock: o.knock ?? 8, color, onHit: o.onHit, data: { ...o.data }, kind: o.kind ?? "shot",
    }
    s.mesh = present.shotMesh?.(s, angle) ?? nothing
    shots.push(s)
    if (!o.quiet) {
      fx.burst("sparks", { x: s.x, y: 1, z: s.z }, { color, count: 6 })
      game.sound("shoot", { at: from, volume: 0.5 })
    }
    return s
  }
  // Wipes the shots in flight that `filter` picks (an EMP, a round's end).
  game.clearShots = (filter = () => true) => { for (const s of shots) if (!s.done && filter(s)) { fx.burst("sparks", { x: s.x, y: 1, z: s.z }, { color: s.color, count: 4 }); endShot(s) } }
  const endShot = (s) => { s.done = true; present.dropShot?.(s) }
  const stepShots = (dt) => {
    // Only the shots already flying: one a shield sent back this step flies from the next.
    for (const s of shots.slice()) {
      if (s.done) continue
      // This step's stretch: up to the first wall (cover lets it over), then the first actor on it.
      const d = Math.min(s.speed * dt, s.left)
      const wall = world.raycast(s.x, s.z, s.dx, s.dz, d + 1e-3)
      let hit = null, at = Math.min(d, wall)
      for (const a of game.actors) {
        if (a === s.from || !a.alive) continue
        const t = rayCircle(s.x, s.z, s.dx, s.dz, a.x, a.z, (a.shielded ? 1.4 : a.radius) + s.radius)
        if (t !== null && t <= at) { at = t; hit = a }
      }
      s.x += s.dx * at; s.z += s.dz * at; s.left -= at
      present.moveShot?.(s)
      if (hit?.shielded) {
        // A deflector sends it back the way it came, now the shield bearer's (NIGHTHAUL's Aegis).
        fx.burst("sparks", { x: s.x, y: 1, z: s.z }, { color: 0xffffff, count: 8 })
        game.sound("deflect", { at: hit, volume: 0.6 })
        endShot(s)
        game.shoot(hit, Math.atan2(-s.dz, -s.dx), { speed: s.speed, damage: s.damage, range: Math.max(8, s.left), knock: s.knock, color: hit.color, kind: s.kind, quiet: true })
        continue
      }
      if (hit) {
        endShot(s)
        fx.burst("hit", { x: s.x, y: 1, z: s.z }, { color: s.color })
        if (s.onHit) { try { s.onHit(hit, s) } catch (e) { game.warn("shot onHit", e) } }
        else { hit.knock(s.from, s.knock); hit.damage(s.damage, s.from) }
        continue
      }
      if (wall <= d) { fx.burst("sparks", { x: s.x, y: 1, z: s.z }, { color: s.color, count: 8 }); endShot(s); continue }
      if (s.left <= 1e-6) endShot(s)
    }
    for (let i = shots.length - 1; i >= 0; i--) if (shots[i].done) shots.splice(i, 1)
  }

  // ---- the round
  const resetRound = () => {
    game.round++
    game.time = 0
    game.timeLeft = rules.roundSeconds ?? 120
    game.state = {}
    timers = []
    for (const t of thingList) t.remove({ burst: false })
    thingList = []
    for (const s of shots) endShot(s)
    shots.length = 0
    for (const z of game.zoneList) { z.data = {}; z.owner = null; z.inside = []; z.holder = null; z.contested = false; z.setColor(); z.fill(0) }
    for (const a of game.actors) if (a.temporary) a.remove()
    dropRemoved()
    lastScore.clear()
    earned.clear()
    for (const a of game.actors) {
      a.score = 0; a.scoredAt = -Infinity; a.data = {}; a.tag = ""; a.stunT = 0; a.guardT = 0; a.dashT = 0; a.dashCd = 0; a.frozen = false
      Object.assign(a, a.base)
      a.maxHp = a.base.maxHp
      a.alive = true
      combat.arm(a, game.actors.indexOf(a))
      a.respawn(spawnPoint(a))
      a.brain?.reset()
    }
    scoreCounter.set(0)
    hud.clear()
    for (const z of game.zoneList) if (z.marker) z.marker = hud.mark(z, { label: z.label, color: z.color, height: 4.5 })
    standingsDirty = true
    combat.setup()
    call("setup", game)
  }

  let countdown = 0
  const startRound = () => {
    resetRound()
    game.phase = "countdown"
    countdown = 3.2
    for (const a of game.actors) a.frozen = true
    audio.music(arena.music ?? "synthwave", { seed: game.round })
    audio.intensity = 0.3
  }

  let ending = false
  game.end = async (winner) => {
    if (game.phase !== "play" || ending) return
    ending = true
    game.phase = "end"
    const best = winner !== undefined ? winner : call("winner", game) ?? game.leader()
    const won = best === game.player
    for (const a of game.actors) { a.frozen = true; a.trail.stop() }
    juice.slowmo(0.25, 1.2)
    stage.post.flash?.(0xffffff, 0.5)
    game.sound(won ? "win" : "lose")
    audio.intensity = 0
    const said = call("endText", game, best, won) ?? {}
    game.result = { title: said.title ?? (won ? "You win" : best ? `${best.name} wins` : "Game over"), subtitle: said.subtitle ?? `Round ${game.round}`, won, winner: best }
    if (!present.ended) return
    await present.ended(game.result)
    ending = false
    startRound()
  }

  // ---- one fixed step of the sim
  const playerInput = () => {
    const live = game.phase === "play"
    if (watch && live) return autopilot.think(STEP)
    if (!live) {
      present.idle?.()
      return game.phase === "title" ? autopilot.think(STEP) : { mx: 0, mz: 0 }
    }
    return present.playerInput?.() ?? { mx: 0, mz: 0 }
  }

  // Who holds each zone: the one alone in it, or, when it's contested, the strongest presence
  // there (longest in, then nearest the middle). Zones with nobody in have no holder.
  const presence = new Map() // actor → zone → seconds inside
  const holdZones = (dt) => {
    for (const z of game.zoneList) {
      let times = presence.get(z)
      if (!times) presence.set(z, (times = new Map()))
      for (const a of [...times.keys()]) if (!z.inside.includes(a)) times.delete(a)
      let best = null, bestScore = -Infinity
      for (const a of z.inside) {
        const t = (times.get(a) ?? 0) + dt
        times.set(a, t)
        const s = Math.min(t, 4) + (1 - Math.min(1, game.dist(a, z) / z.radius)) * 1.5 - (a.stunT > 0 ? 3 : 0)
        if (s > bestScore) { bestScore = s; best = a }
      }
      z.holder = best
      z.contested = z.inside.length > 1
    }
  }

  // When each actor last scored (actor.scoredAt), however the rules gave the points.
  const lastScore = new Map()
  const noteScores = () => {
    for (const a of game.actors) {
      const before = lastScore.get(a) ?? 0
      if (a.score > before) a.scoredAt = game.time
      lastScore.set(a, a.score)
    }
  }

  const bumped = new Map()
  const step = (dt) => {
    game.time += dt
    if (game.phase === "countdown") {
      const before = Math.ceil(countdown)
      countdown -= dt
      const now = Math.ceil(countdown)
      if (now !== before && now > 0) { hud.big(now); game.sound("countdown", { volume: 0.7 }) }
      if (countdown <= 0) {
        hud.big("GO", look.accent)
        game.sound("go", { volume: 0.7 })
        stage.post.pulse?.(1)
        for (const a of game.actors) a.frozen = false
        game.phase = "play"
        call("start", game)
      }
    }
    if (game.phase === "play") {
      const before = Math.ceil(game.timeLeft)
      game.timeLeft = Math.max(0, game.timeLeft - dt)
      const now = Math.ceil(game.timeLeft)
      if (now !== before && now <= 10 && now > 0) game.sound("tick", { volume: 0.5, pitch: 1.4 })
      audio.intensity = clamp(0.35 + (1 - game.timeLeft / (rules.roundSeconds ?? 120)) * 0.65, 0, 1)
      if (game.timeLeft <= 0) { game.end(); return }
    }
    if (game.phase === "end") return

    // timers
    for (const t of timers.slice()) {
      if (t.done || game.time < t.at) continue
      try { t.fn() } catch (e) { game.warn("game.after/every", e) }
      if (t.every) t.at += t.every; else t.done = true
    }
    timers = timers.filter((t) => !t.done)

    // move everyone
    for (const a of game.actors) {
      a.prev.x = a.x; a.prev.z = a.z
      if (a.safeT > 0) a.safeT = Math.max(0, a.safeT - dt)
      if (a.guardT > 0) a.guardT = Math.max(0, a.guardT - dt)
      if (!a.alive) continue
      const inp = a.isPlayer ? playerInput() : a.frozen ? { mx: 0, mz: 0 } : a.brain.think(dt)
      a.input = inp
      if (Number.isFinite(inp.aim)) a.aim = inp.aim
      const events = stepActor(a, inp, dt, world)
      if (events.includes("dash")) {
        a.trail.start()
        game.after(a.dashTime + 0.12, () => a.trail.stop())
        fx.burst("dust", { x: a.x, y: 0.1, z: a.z }, { color: a.color })
        game.sound("dash", { at: a, volume: a.isPlayer ? 0.8 : 0.4 })
        if (a.isPlayer) juice.punch(a.mesh.userData.tilt, 1.15)
        call("dash", a, game)
      }
      if (events.includes("wall")) fx.burst("sparks", { x: a.x, y: 0.6, z: a.z }, { color: a.color, count: 6 })
      combat.step(a, inp, dt)
      if (inp.use && !a.frozen && a.stunT === 0) call("use", a, game)
    }

    // actors against each other: pushed apart, and a bump the rules hear about
    for (let i = 0; i < game.actors.length; i++) for (let j = i + 1; j < game.actors.length; j++) {
      const a = game.actors[i], b = game.actors[j]
      if (!a.alive || !b.alive) continue
      const dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz), min = a.radius + b.radius
      if (d >= min || d < 1e-6) continue
      const push = (min - d) / 2, nx = dx / d, nz = dz / d
      a.x -= nx * push; a.z -= nz * push
      b.x += nx * push; b.z += nz * push
      world.moveCircle(a, 0, 0, a.radius); world.moveCircle(b, 0, 0, b.radius)
      const key = `${a.id}:${b.id}`
      if ((bumped.get(key) ?? -1) > game.time) continue
      bumped.set(key, game.time + 0.4)
      // The one going harder into the other comes first.
      const va = a.vx * nx + a.vz * nz, vb = -(b.vx * nx + b.vz * nz)
      const [hitter, hit] = vb > va ? [b, a] : [a, b]
      if (hitter.dashing) {
        fx.burst("sparks", { x: (a.x + b.x) / 2, y: 0.9, z: (a.z + b.z) / 2 }, { color: hitter.color, count: 14 })
        game.sound("bump", { at: hitter, volume: 0.7 })
        if (hitter.isPlayer || hit.isPlayer) { juice.shake(0.3); juice.hitstop(0.05) }
      }
      if (game.phase !== "play" && game.phase !== "title") continue
      // No tag-backs: a runner that just landed a dash can't be dashed back for a second, so
      // whatever it won (a steal, a knock-off) it gets a moment to use.
      if (hitter.dashing && hit.guardT > 0) continue
      if (hitter.dashing) hitter.guardT = GUARD
      // Rules without a bump still get one: a dash knocks the other runner aside, so a crowd
      // never locks a place up.
      if (typeof rules.bump === "function") call("bump", hitter, hit, game)
      else if (hitter.dashing) hit.knock(hitter, 14)
    }

    // things underfoot: the kit's pickups, then the rules' own things
    combat.tick()
    for (const t of thingList) {
      if (t.removed) continue
      for (const a of game.actors) {
        if (!a.alive || t.removed) continue
        if (Math.hypot(a.x - t.x, a.z - t.z) < a.radius + t.radius && !combat.touch(a, t)) call("touch", a, t, game)
      }
    }
    thingList = thingList.filter((t) => !t.removed)

    // zones: who's inside, and who came or went
    for (const z of game.zoneList) {
      const now = game.actors.filter((a) => a.alive && Math.hypot(a.x - z.x, a.z - z.z) < z.radius)
      for (const a of now) if (!z.inside.includes(a)) call("enter", a, z, game)
      for (const a of z.inside) if (!now.includes(a)) call("leave", a, z, game)
      z.inside = now
    }
    holdZones(dt)

    stepShots(dt)
    call("update", game, dt)
    noteScores()
    dropRemoved()
  }
  function dropRemoved() {
    if (!game.actors.some((a) => a.removed)) return
    game.actors = game.actors.filter((a) => !a.removed)
    game.bots = game.bots.filter((a) => !a.removed)
  }

  // Runs steps back to back with none of the effects that only matter for the picture
  // (particles, sounds, floating numbers, shakes, the feed); the rules and the sim run as they do
  // live, so a seed gives the same round either way.
  let fast = false
  const fastForward = (seconds) => {
    const saved = []
    const quiet = (o, names) => { for (const n of names) if (typeof o?.[n] === "function" && o !== nothing) { saved.push([o, n, o[n]]); o[n] = () => {} } }
    quiet(fx, ["burst"]); quiet(juice, ["shake", "hitstop", "slowmo", "punch", "float", "flash"])
    quiet(game.fx3d, ["tracer", "endTracer", "beam", "spark", "burst", "explosion", "muzzle", "ring", "flash", "glow"]); quiet(audio, ["play", "music"]); quiet(hud, ["feed", "big"]); quiet(ui, ["toast", "banner"]); quiet(stage.post, ["flash", "pulse"])
    fast = true
    let n = 0
    try {
      for (const total = Math.round(seconds / STEP); n < total && game.phase !== "end"; n++) step(STEP)
    } finally {
      fast = false
      for (const [o, k, f] of saved) o[k] = f
    }
    return n
  }

  present.ready?.(game)
  call("init", game)

  return {
    game, step, startRound, resetRound, fastForward, autopilot,
    get fast() { return fast },
    get countdown() { return countdown },
    set countdown(v) { countdown = v },
    takeStandings() { const d = standingsDirty; standingsDirty = false; return d },
    markStandings() { standingsDirty = true },
    scoreCounter,
  }
}

// Distance along a unit ray from (x, z) to a circle, or null when it misses.
function rayCircle(x, z, dx, dz, cx, cz, r) {
  const ox = x - cx, oz = z - cz
  const b = ox * dx + oz * dz, c = ox * ox + oz * oz - r * r
  const h = b * b - c
  if (h < 0) return null
  const t = -b - Math.sqrt(h)
  return t >= 0 ? t : c < 0 ? 0 : null
}
