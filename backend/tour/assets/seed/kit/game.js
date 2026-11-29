// The arena game: everything but the game's own rules and arena. startGame({ rules, arena })
// builds the stage, the arena from its layout, the player and the bots, and runs the round:
// title (the bots play behind it) → countdown → play → end screen with the scores → again.
// The rules and the arena talk to it through `game` (kit/README.md lists all of it).
// The sim runs in fixed steps of 1/60 s; the picture is drawn between them.
import * as THREE from "three"
import { createStage } from "./stage.js"
import { createSky } from "./sky.js"
import { createParticles } from "./particles.js"
import { createJuice } from "./juice.js"
import { createAudio } from "./audio.js"
import { createUI } from "./ui.js"
import { createInput } from "./input.js"
import { looks } from "./looks.js"
import { createWorld } from "./world.js"
import { createArenaView } from "./arena3d.js"
import { MOVES, runnerModel, stepActor } from "./actors.js"
import { createBrain, persona } from "./bots.js"
import { createHud } from "./hud.js"

const STEP = 1 / 60
const BOT_NAMES = ["Kestrel", "Nyx.exe", "Juno-9", "Sable", "Razorfin", "Vex", "Mirage", "Hexley", "Static", "Koi", "Deadbolt", "Wraith"]
const BOT_COLORS = [0xff2bd6, 0xffb000, 0x8b5cff, 0x29ffa8, 0xff3b5c, 0xff7a1a, 0x4d7cff, 0xd6ff3b]
// What the game's moments sound like unless arena.sounds says otherwise.
const DEFAULT_SOUNDS = { score: "coin", pickup: "pickup", dash: "dash", bump: "hit", hit: "hit", hurt: "hurt", explode: "explode", shoot: "laser", countdown: "click", go: "powerup", tick: "click", win: "win", lose: "lose" }
const SOUNDS = new Set(["shoot", "laser", "hit", "hurt", "explode", "jump", "land", "pickup", "coin", "powerup", "heal", "magic", "step", "dash", "click", "select", "error", "alarm", "win", "lose", "levelup"])

const mulberry32 = (seed) => () => {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const lerpAngle = (a, b, k) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * k
const pointOf = (t) => (t && Number.isFinite(t.x) && Number.isFinite(t.z) ? t : null)

export const startGame = async ({ rules = {}, arena = {} } = {}) => {
  const params = new URLSearchParams(location.search)
  // ?watch: an autopilot round for a viewer who can only look (kit/README.md, "Watching a round").
  const watch = params.has("watch")
  let fast = false // true while a round is being fast-forwarded: nothing is drawn or played
  const errors = (window.watchErrors ??= [])
  const random = mulberry32(Number(params.get("seed")) || (Date.now() & 0xffffff))
  const base = looks[arena.look] ?? looks.neon
  const look = { ...base, ...(arena.accent != null && { accent: arena.accent }), ...(arena.accent2 != null && { accent2: arena.accent2 }), ...(arena.fog != null && { fog: arena.fog }) }

  // ---- the stage: no shadow maps (the floor glows instead; one pass less on software GL)
  const stage = createStage({ look, camera: "top" })
  stage.renderer.shadowMap.enabled = false
  stage.sun.castShadow = false
  if (params.get("quality") === "low") stage.setQuality("low")
  const low = stage.quality === "low"
  stage.scene.add(createSky({ look, stars: true }))
  const fx = createParticles(stage)
  const juice = createJuice(stage)
  const audio = createAudio()
  const ui = createUI({ look })
  const input = createInput(stage)
  input.bind("dash", ["Space", "Shift", "KeyK", "Pad0", "Pad1"])
  input.bind("use", ["KeyE", "KeyJ", "Mouse0", "Pad2"])
  const hud = createHud(ui, stage)
  const words = { score: "Score", time: "Time", standings: "Standings", unit: "", ...arena.words }

  // ---- the world and its picture
  const legend = { ...arena.legend }
  const world = createWorld(arena.layout, legend, { cell: arena.cell ?? 2 })
  const view = createArenaView(stage, world, arena, { low, random })
  if (!low && arena.weather !== null) fx.weather(arena.weather ?? "rain")

  const warned = new Set()
  const game = {
    THREE, stage, fx, juice, audio, ui, input, hud, world, rules, arena, words, random,
    phase: "title", time: 0, timeLeft: rules.roundSeconds ?? 120, round: 0,
    actors: [], bots: [], player: null, state: {},
    warn(where, error) {
      if (warned.has(where)) return
      console.error(`${where}:`, error)
      warned.add(where)
      errors.push(`${where} threw: ${error?.message ?? error}`)
      hud.feed([`⚠ ${where} threw: ${error?.message ?? error}`])
    },
  }
  window.game = game // for the console and for tests: game.player, game.bots, game.phase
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
      if (o === from || o.removed || o.alive === false || (filter && !filter(o))) continue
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

  // ---- zones (from the layout's legend) and things (spawned by the rules)
  const zoneStyle = (z) => ({ ...arena.zones?.[z.kind], ...(z.color != null && { color: z.color }), ...(z.label != null && { label: z.label }) })
  game.zoneList = world.zones.map((z) => {
    const style = zoneStyle(z)
    const v = view.addZone(z, style)
    const zone = {
      ...z, kind: z.kind, index: z.index, x: z.x, z: z.z, radius: z.radius, label: style.label ?? "", data: {}, owner: null, inside: [],
      get color() { return v.color.getHex() },
      setColor: (c) => v.set(c ?? style.color ?? look.accent),
      fill: (k) => v.fill(k),
      pulse: () => v.pulse(),
      view: v,
    }
    zone.marker = style.label ? hud.mark(zone, { label: style.label, color: v.color.getHex(), height: 4.5 }) : null
    return zone
  })
  game.zones = (kind) => (kind ? game.zoneList.filter((z) => z.kind === kind) : game.zoneList)

  let thingList = []
  game.spawn = (kind, at, o = {}) => {
    const p = pointOf(at) ?? game.randomSpot()
    const style = { ...arena.things?.[kind], ...o.look }
    const thing = { kind, x: p.x, z: p.z, radius: o.radius ?? style.radius ?? 0.9, value: o.value ?? style.value ?? 1, data: { ...o.data }, removed: false, born: game.time }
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
  game.things = (kind) => thingList.filter((t) => !t.removed && (!kind || t.kind === kind))

  // ---- actors
  const moves = { ...MOVES, ...rules.moves }
  let nextId = 0
  const makeActor = (o) => {
    const color = o.color ?? 0xffffff
    const mesh = runnerModel(color, { player: o.isPlayer })
    stage.scene.add(mesh)
    const a = {
      id: nextId++, name: o.name, color, isPlayer: !!o.isPlayer, isBot: !o.isPlayer,
      x: 0, z: 0, vx: 0, vz: 0, kx: 0, kz: 0, facing: -Math.PI / 2, aim: -Math.PI / 2,
      ...moves, ...(o.isPlayer ? rules.player : rules.botMoves), ...o.moves, ranked: o.ranked ?? true,
      dashT: 0, dashCd: 0, dashX: 0, dashZ: 1, stunT: 0, safeT: 0,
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
      a.hp -= n
      a.flashT = 0.15
      juice.float(`-${Math.round(n)}`, { x: a.x, y: 2.4, z: a.z }, { color: 0xff4d6d })
      if (a.isPlayer) { juice.shake(0.3); stage.post.flash?.(0xff2050, 0.18); game.sound("hurt") }
      else if (by?.isPlayer) game.sound("hit", { volume: 0.6 })
      if (a.hp <= 0) {
        a.hp = 0
        if (call("down", a, by, game) !== false) a.kill(by)
      }
    }
    a.kill = (by, respawn = rules.respawnSeconds ?? 2.5) => {
      if (!a.alive) return
      a.alive = false
      a.mesh.visible = false
      a.trail.stop()
      fx.burst("explosion", { x: a.x, y: 0.8, z: a.z }, { color })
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
      a.safeT = 1
      a.mesh.visible = true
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

  game.player = makeActor({ name: arena.player?.name ?? "You", color: arena.player?.color ?? look.accent2 ?? 0x19e6ff, isPlayer: true })
  const botCount = clamp(rules.bots ?? 5, 0, 12)
  const names = arena.bots?.names ?? BOT_NAMES, colors = arena.bots?.colors ?? BOT_COLORS
  for (let i = 0; i < botCount; i++) {
    const b = makeActor({ name: names[i % names.length], color: colors[i % colors.length] })
    b.persona = persona(i + 1, random)
    b.brain = createBrain(b, game)
    game.bots.push(b)
  }
  // A bot that joins mid-round (an enemy wave, a reinforcement); gone at the round's end.
  game.addBot = (o = {}) => {
    const b = makeActor({ name: o.name ?? game.pick(names), color: o.color ?? game.pick(colors), moves: o.moves, ranked: o.ranked, data: o.data })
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

  game.score = (a, n = 1, why) => {
    if (!a || !n) return
    a.score += n
    juice.float(`${n > 0 ? "+" : ""}${n}`, { x: a.view.x, y: 2.6, z: a.view.z }, { color: n > 0 ? 0xffd34d : 0xff4d6d })
    if (a.isPlayer) { scoreCounter.set(a.score); game.sound("score", { volume: 0.7 }) }
    if (why) game.say(a, ` ${why}`)
    standingsDirty = true
  }
  game.leader = () => [...ranked()].sort((x, y) => y.score - x.score)[0]

  // ---- projectiles: a pooled glow that flies, stops at walls (cover lets it over), hits actors
  const shots = []
  const shotGeo = new THREE.CapsuleGeometry(0.12, 0.7, 2, 6).rotateX(Math.PI / 2)
  game.shoot = (from, at, o = {}) => {
    const p = pointOf(at)
    const angle = typeof at === "number" ? at : p ? Math.atan2(p.z - from.z, p.x - from.x) : from.aim
    const color = o.color ?? from.color
    const mesh = new THREE.Mesh(shotGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(3), toneMapped: false }))
    const s = {
      from, x: from.x + Math.cos(angle) * (from.radius + 0.3), z: from.z + Math.sin(angle) * (from.radius + 0.3),
      dx: Math.cos(angle), dz: Math.sin(angle), speed: o.speed ?? 32, left: o.range ?? 26, damage: o.damage ?? 25,
      radius: o.radius ?? 0.25, knock: o.knock ?? 8, color, mesh, onHit: o.onHit, data: { ...o.data },
    }
    mesh.position.set(s.x, 1, s.z)
    mesh.rotation.y = Math.PI / 2 - angle
    stage.scene.add(mesh)
    shots.push(s)
    fx.burst("sparks", { x: s.x, y: 1, z: s.z }, { color, count: 6 })
    game.sound("shoot", { at: from, volume: 0.5 })
    return s
  }
  const endShot = (s) => { s.done = true; stage.scene.remove(s.mesh); s.mesh.material.dispose() }
  const stepShots = (dt) => {
    for (const s of shots) {
      if (s.done) continue
      const d = s.speed * dt
      s.x += s.dx * d; s.z += s.dz * d; s.left -= d
      if (s.left <= 0) { endShot(s); continue }
      if (world.kindAt(s.x, s.z) === 1) { fx.burst("sparks", { x: s.x, y: 1, z: s.z }, { color: s.color, count: 8 }); endShot(s); continue }
      for (const a of game.actors) {
        if (a === s.from || !a.alive || game.dist(a, s) > a.radius + s.radius) continue
        endShot(s)
        fx.burst("hit", { x: s.x, y: 1, z: s.z }, { color: s.color })
        if (s.onHit) { try { s.onHit(a, s) } catch (e) { game.warn("shot onHit", e) } }
        else { a.knock(s.from, s.knock); a.damage(s.damage, s.from) }
        break
      }
    }
    for (let i = shots.length - 1; i >= 0; i--) if (shots[i].done) shots.splice(i, 1)
  }

  // ---- HUD pieces that live all game
  const scoreCounter = ui.counter(words.score)
  const clock = ui.timer(words.time, game.timeLeft).stop()
  let standingsDirty = true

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
    for (const z of game.zoneList) { z.data = {}; z.owner = null; z.inside = []; z.setColor(); z.fill(0) }
    for (const a of game.actors) if (a.temporary) a.remove()
    dropRemoved()
    for (const a of game.actors) {
      a.score = 0; a.data = {}; a.tag = ""; a.stunT = 0; a.dashT = 0; a.dashCd = 0; a.frozen = false
      Object.assign(a, a.base)
      a.maxHp = a.base.maxHp
      a.alive = true
      a.respawn(spawnPoint(a))
      a.brain?.reset()
    }
    autopilot.reset()
    scoreCounter.set(0)
    hud.clear()
    for (const z of game.zoneList) if (z.marker) z.marker = hud.mark(z, { label: z.label, color: z.color, height: 4.5 })
    standingsDirty = true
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
    game.result = { title: said.title ?? (won ? "You win" : best ? `${best.name} wins` : "Game over"), subtitle: said.subtitle ?? `Round ${game.round}` }
    if (!fast) await new Promise((r) => setTimeout(r, 900))
    const done = ui.end({ won, ...game.result })
    const screen = ui.root.querySelector(".kit-end")
    screen?.querySelector(".kit-btn")?.before(hud.results(ranked(), words))
    // Space or R plays again too (Enter does already).
    const again = (e) => { if (e.code === "KeyR" || e.code === "Space") { e.preventDefault(); screen?.querySelector(".kit-btn")?.click() } }
    addEventListener("keydown", again)
    await done
    removeEventListener("keydown", again)
    ending = false
    startRound()
  }

  // ---- one fixed step of the sim
  let pendingDash = false, pendingUse = false, mouseSeen = false
  addEventListener("pointermove", (e) => { if (e.pointerType === "mouse") mouseSeen = true })
  const playerInput = () => {
    const live = game.phase === "play"
    if (watch && live) return autopilot.think(STEP)
    if (!live) {
      pendingDash = pendingUse = false // a click on Play isn't a shot
      return game.phase === "title" ? autopilot.think(STEP) : { mx: 0, mz: 0 }
    }
    const m = input.move
    const aimAt = mouseSeen && input.aim ? input.aim : null
    const p = game.player
    const aim = aimAt && Math.hypot(aimAt.x - p.x, aimAt.z - p.z) > 0.5 ? Math.atan2(aimAt.z - p.z, aimAt.x - p.x) : p.facing
    const out = { mx: m.x, mz: m.y, dash: pendingDash, use: pendingUse, aim }
    pendingDash = pendingUse = false
    return out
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
      if (game.phase === "play" || game.phase === "title") call("bump", hitter, hit, game)
    }

    // things underfoot
    for (const t of thingList) {
      if (t.removed) continue
      for (const a of game.actors) {
        if (!a.alive || t.removed) continue
        if (Math.hypot(a.x - t.x, a.z - t.z) < a.radius + t.radius) call("touch", a, t, game)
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

    stepShots(dt)
    call("update", game, dt)
    dropRemoved()
  }
  function dropRemoved() {
    if (!game.actors.some((a) => a.removed)) return
    game.actors = game.actors.filter((a) => !a.removed)
    game.bots = game.bots.filter((a) => !a.removed)
  }

  // ---- drawing, every frame
  const focus = new THREE.Object3D()
  stage.scene.add(focus)
  stage.follow(focus, { lag: 0.1 })
  const fit = () => {
    const aspect = innerWidth / Math.max(1, innerHeight)
    stage.cam.height = (arena.camera?.height ?? 24) * clamp(1.45 / aspect, 1, 1.8)
    stage.cam.tilt = arena.camera?.tilt ?? 0.62
  }
  fit()
  addEventListener("resize", fit)
  const ahead = new THREE.Vector2()

  const draw = (alpha, dt, time) => {
    for (const a of game.actors) {
      a.view.x = a.prev.x + (a.x - a.prev.x) * alpha
      a.view.z = a.prev.z + (a.z - a.prev.z) * alpha
      const m = a.mesh, u = m.userData
      m.position.set(a.view.x, 0, a.view.z)
      m.rotation.y = lerpAngle(m.rotation.y, Math.PI / 2 - a.facing, 1 - Math.exp(-dt * 16))
      const sp = Math.hypot(a.vx, a.vz) / Math.max(a.speed, 1)
      u.tilt.rotation.x = clamp(sp, 0, 1.6) * 0.22
      u.body.position.y = 0.75 + Math.abs(Math.sin(time * 11 + a.id)) * 0.08 * clamp(sp, 0, 1)
      a.flashT = Math.max(0, a.flashT - dt)
      if (a.flashT > 0) { u.shell.emissive.setScalar(1); u.shell.emissiveIntensity = 1.5 }
      else { u.shell.emissive.copy(u.tint); u.shell.emissiveIntensity = a.stunT > 0 ? 0.6 + 0.5 * Math.sin(time * 30) : 0.18 }
      u.ring.material.opacity = a.safeT > 0 ? 0.3 + 0.7 * Math.abs(Math.sin(time * 14)) : a.isPlayer ? 0.95 : 0.7
      u.ring.rotation.y = time * 0.8
    }
    for (const t of thingList) t.mesh.userData.update?.(time)
    for (const z of game.zoneList) z.view.update(dt)
    const p = game.player
    ahead.set(ahead.x + (p.vx * 0.22 - ahead.x) * (1 - Math.exp(-dt * 3)), ahead.y + (p.vz * 0.22 - ahead.y) * (1 - Math.exp(-dt * 3)))
    focus.position.set(p.view.x + ahead.x, 0, p.view.z + ahead.y)
    view.update(dt, time)
    hud.place(game.actors)
    if (standingsDirty) { hud.standings(ranked(), words.standings); standingsDirty = false }
    clock.set(game.phase === "title" ? rules.roundSeconds ?? 120 : game.timeLeft)
  }

  let acc = 0, steps = 0, lastScores = ""
  stage.onFrame((dt, time) => {
    if (input.pressed("dash")) pendingDash = true
    if (input.pressed("use")) pendingUse = true
    if (ui.paused) return
    acc += dt
    let n = 0
    while (acc >= STEP && n < 6) { step(STEP); acc -= STEP; n++; steps++ }
    if (n === 6) acc = 0
    // Scores the rules changed by hand (a.score += n) still reach the board.
    if (steps % 12 === 0) {
      const s = game.actors.map((a) => Math.round(a.score)).join()
      if (s !== lastScores) {
        lastScores = s
        standingsDirty = true
        if (scoreCounter.value !== game.player.score) scoreCounter.set(game.player.score)
      }
    }
    draw(acc / STEP, dt, time)
  })

  // ---- ?watch: the round on autopilot, its state in the page's title
  const clockText = (s) => { const n = Math.ceil(s - 1e-6); return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}` }
  const updateTitle = () => {
    const board = [...ranked()].sort((x, y) => y.score - x.score).slice(0, 5).map((a) => `${a.name} ${Math.round(a.score)}`)
    const head = game.phase === "end" ? ["end", game.result?.title ?? ""] : [`${game.phase} ${clockText(game.timeLeft)}`]
    const problems = errors.slice(0, 3).map((e) => `error: ${String(e).slice(0, 120)}`)
    document.title = [...problems, ...head, ...board].filter(Boolean).join(" · ")
  }
  // Runs steps back to back, with no drawing and none of the effects that only matter for
  // the picture (particles, sounds, floating numbers, shakes, the feed); the rules and the
  // sim run as they do live, so a seed gives the same round either way.
  const fastForward = (seconds) => {
    const saved = []
    const quiet = (o, names) => { for (const n of names) if (typeof o?.[n] === "function") { saved.push([o, n, o[n]]); o[n] = () => {} } }
    quiet(fx, ["burst"]); quiet(juice, ["shake", "hitstop", "slowmo", "punch", "float", "flash"])
    quiet(audio, ["play", "music"]); quiet(hud, ["feed", "big"]); quiet(ui, ["toast", "banner"]); quiet(stage.post, ["flash", "pulse"])
    fast = true
    try {
      for (let i = 0, n = Math.round(seconds / STEP); i < n && game.phase !== "end"; i++) { step(STEP); steps++ }
    } finally {
      fast = false
      for (const [o, n, f] of saved) o[n] = f
    }
  }

  call("init", game)
  resetRound()
  // Attract mode: the round plays itself behind the title.
  game.phase = "title"
  for (const a of game.actors) a.frozen = false
  // Watching, the first frame is the round already fast-forwarded, its title already set: a
  // viewer who looks once sees the round, never the attract mode behind the title.
  if (!watch) draw(1, 0, 0)

  if (watch) {
    // No fades or slides either: a picture taken at once shows the end screen whole.
    const still = document.createElement("style")
    still.textContent = "*,*::before,*::after{animation:none!important;transition:none!important}"
    document.head.append(still)
    startRound()
    countdown = 0 // no countdown: the first step is GO
    fastForward(Math.max(Number(params.get("t")) || 0, STEP))
    // The camera and the runners start where they are, not where they were.
    const lag = stage.cam.lag
    stage.cam.lag = 0.01
    let settle = 0
    stage.onFrame(() => { if (++settle === 4) stage.cam.lag = lag })
    draw(1, 0.3, 0)
    standingsDirty = true
    updateTitle()
    setInterval(updateTitle, 200)
  } else if (params.has("play")) startRound()
  else {
    await ui.title({ name: rules.name ?? "Arena", tagline: rules.tagline ?? "", controls: rules.controls ?? ["WASD move", "Space dash", "E use"] })
    startRound()
  }
  return game
}
