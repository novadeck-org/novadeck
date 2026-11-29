// The game in the page: startGame({ rules, world }) puts it together from the team's two files
// (kit/compose.js: src/world.js's setting, actors and looks; src/game.js's objective, places and
// weapons), builds the stage, the setting's picture, the actors, the HUD, sound and input, and
// runs the round's logic (kit/core.js) on them: the title with the loadout (the bots play behind
// it) → countdown → play → end screen with the scores → again.
// The sim runs in fixed steps of 1/60 s; the picture is drawn between them.
//
// ?watch: the round plays itself and its first frame is drawn before startGame returns, so a
// viewer that looks once, as soon as the page has loaded, sees the round (kit/README.md).
import * as THREE from "three"
import { createStage } from "./stage.js"
import { createParticles } from "./particles.js"
import { createJuice } from "./juice.js"
import { createAudio } from "./audio.js"
import { createUI } from "./ui.js"
import { createInput } from "./input.js"
import { createHud } from "./hud.js"
import { STEP, createCore, mulberry32 } from "./core.js"
import { compose } from "./compose.js"
import { createThings } from "./play/things.js"
import { createFx3d } from "./play/effects.js"
import { loadout } from "./play/loadout.js"

const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const lerpAngle = (a, b, k) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * k
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a))

export const startGame = ({ rules = {}, world: worldFile = {} } = {}) => {
  const params = new URLSearchParams(location.search)
  const watch = params.has("watch")
  const errors = (window.watchErrors ??= [])
  const seed = Number(params.get("seed")) || (Date.now() & 0xffffff)
  if (watch) document.title = "loading · the kit is starting"

  const made = compose({ rules, world: worldFile })
  for (const p of made.problems) { console.warn(p); errors.push(p) }
  const { look, layout, arena } = made

  // ---- the stage: no shadow maps (one pass less on software GL; settings light themselves)
  const stage = createStage({ look, camera: "top" })
  stage.renderer.shadowMap.enabled = false
  stage.sun.castShadow = false
  if (params.get("quality") === "low") stage.setQuality("low")
  const low = stage.quality === "low"
  const fx = createParticles(stage)
  const juice = createJuice(stage)
  const audio = createAudio()
  const ui = createUI({ look })
  const input = createInput(stage)
  input.bind("dash", ["Space", "ShiftLeft", "ShiftRight", "Pad0"])
  input.bind("fire", ["Mouse0", "KeyJ", "Pad7"])
  input.bind("ability", ["KeyQ", "KeyK", "Mouse2", "Pad6"])
  input.bind("use", ["KeyE", "KeyL", "Pad2"])
  const hud = createHud(ui, stage)
  const random = mulberry32(seed ^ 0x5bd1e995) // the picture's own random numbers, so a seed plays the same round as kit/sim.mjs

  // ---- the setting, the things on its floor, the team's own props
  const built = made.setting.build({ THREE, stage, look, layout, params: made.params, random, low })
  stage.scene.add(built.group)
  const things = createThings({ THREE, stage, random })
  const fx3d = createFx3d({ THREE, stage, fx, low })

  // The actors' models: the hero for the player, the rivals in turn for the bots.
  const actorModel = (color, o) => {
    const kind = o.kind === "hero" ? made.hero : typeof o.kind === "number" ? made.rivals[o.kind % made.rivals.length] : made.rivals[0]
    const model = kind.create({ THREE, tint: color, name: o.name, player: !!o.player, scale: o.scale ?? 1 })
    const holder = new THREE.Group()
    holder.add(model.object)
    holder.userData = { model, body: model.object, tilt: model.object, camo: 0 }
    return holder
  }

  // The person's input in play, read once a step.
  let pendingDash = false, pendingUse = false, pendingAbility = false, mouseSeen = false
  addEventListener("pointermove", (e) => { if (e.pointerType === "mouse") mouseSeen = true })
  addEventListener("contextmenu", (e) => e.preventDefault())
  const playerInput = () => {
    const m = input.move, p = game.player
    const aimAt = mouseSeen && input.aim ? input.aim : null
    let aim = aimAt && Math.hypot(aimAt.x - p.x, aimAt.z - p.z) > 0.5 ? Math.atan2(aimAt.z - p.z, aimAt.x - p.x) : p.facing
    // On the keys alone (J fires where you face), the shot finds the rival you face.
    if (!aimAt) {
      const w = game.combat.arm.weapon(p)
      let best = null, bd = Infinity
      for (const o of game.actors) {
        if (o === p || !o.alive || o.camo) continue
        const d = game.dist(p, o), off = Math.abs(wrap(Math.atan2(o.z - p.z, o.x - p.x) - p.facing))
        if (d < (w?.range ?? 20) && off < 0.55 && d + off * 12 < bd && game.world.sight(p, o)) { bd = d + off * 12; best = o }
      }
      if (best) aim = Math.atan2(best.z - p.z, best.x - p.x)
    }
    const out = { mx: m.x, mz: m.y, dash: pendingDash, use: pendingUse, ability: pendingAbility, fire: input.held("fire"), aim }
    pendingDash = pendingUse = pendingAbility = false
    return out
  }

  // The end screen, then the next round once the person asks for it.
  const ended = async (result) => {
    if (!core.fast) await new Promise((r) => setTimeout(r, 900))
    const done = ui.end({ won: result.won, title: result.title, subtitle: result.subtitle })
    const screen = ui.root.querySelector(".kit-end")
    screen?.querySelector(".kit-btn")?.before(hud.results(game.ranked(), game.words))
    const again = (e) => { if (e.code === "KeyR" || e.code === "Space") { e.preventDefault(); screen?.querySelector(".kit-btn")?.click() } }
    addEventListener("keydown", again)
    await done
    removeEventListener("keydown", again)
  }

  // ---- the round's logic, on this picture
  let clock = null
  const shotGeo = new THREE.CapsuleGeometry(0.1, 0.9, 2, 6).rotateX(Math.PI / 2)
  const core = createCore({
    rules, arena, seed, watch,
    present: {
      THREE, stage, fx, juice, audio, ui, input, hud, look, errors, fx3d,
      makeView: () => ({
        addZone: (zone, style) => built.mark(zone, { color: style.color ?? look.accent, radius: zone.radius, label: style.label, kind: zone.kind }),
        addThing: (thing, style) => things.add(thing, style),
        remove: (mesh) => things.remove(mesh),
      }),
      actorMesh: actorModel,
      shotMesh: (s, angle) => {
        const mesh = new THREE.Mesh(shotGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color(s.color).multiplyScalar(3), toneMapped: false }))
        mesh.position.set(s.x, 1.1, s.z)
        mesh.rotation.y = Math.PI / 2 - angle
        stage.scene.add(mesh)
        return mesh
      },
      dropShot: (s) => { stage.scene.remove(s.mesh); s.mesh.material.dispose() },
      moveShot: (s) => s.mesh.position.set(s.x, 1.1, s.z),
      ready: (g) => { clock = ui.timer(g.words.time, g.timeLeft).stop() },
      idle: () => { pendingDash = pendingUse = pendingAbility = false },
      playerInput,
      ended,
    },
  })
  const game = core.game
  const world = game.world
  window.game = game // for the console and for tests: game.player, game.bots, game.phase
  const vitals = hud.vitals(game)

  // The team's own pieces of the picture (src/world.js build): props, an effect, a sky.
  let own = null
  try { own = worldFile.build?.({ THREE, stage, scene: stage.scene, group: built.group, layout, look, game }) ?? null }
  catch (e) { game.warn("world.build", e) }

  // ---- drawing, every frame
  const focus = new THREE.Object3D()
  stage.scene.add(focus)
  stage.follow(focus, { lag: 0.1 })
  const fit = () => {
    const aspect = innerWidth / Math.max(1, innerHeight)
    stage.cam.height = (worldFile.camera?.height ?? look.camera?.height ?? 26) * clamp(1.45 / aspect, 1, 1.8)
    stage.cam.tilt = worldFile.camera?.tilt ?? look.camera?.tilt ?? 0.62
  }
  fit()
  addEventListener("resize", fit)
  const ahead = new THREE.Vector2()

  // Where the camera may look: never so far that the view shows past the arena's edge (a little
  // past it ahead), as far as the view fits in it (an arena smaller than it stays centred).
  const keepIn = (x, z) => {
    const aspect = innerWidth / Math.max(1, innerHeight)
    const h = stage.cam.height, tilt = stage.cam.tilt ?? 0.38, half = (stage.camera.fov * Math.PI) / 360
    const pitch = Math.atan2(1, tilt)
    const near = h * tilt - h / Math.tan(pitch + half)
    const far = pitch > half ? h * tilt - h / Math.tan(pitch - half) : -Infinity
    const side = h * Math.hypot(1, tilt) * Math.tan(half) * aspect
    const span = (lo, hi) => (lo > hi ? (lo + hi) / 2 : null)
    const w = world.width / 2, d = world.height / 2
    const top = Number.isFinite(far) ? -d - far - 9 : -Infinity
    const xs = span(-w + side, w - side), zs = span(top, d - near)
    return { x: xs ?? clamp(x, -w + side, w - side), z: zs ?? clamp(z, top, d - near) }
  }

  const state = { time: 0, speed: 0, dashing: false, hurt: 0, stunned: false, alive: true, safe: false, camo: 0, shield: false, firing: false, aim: 0, carrying: false, hp: 1 }
  const draw = (alpha, dt, time) => {
    for (const a of game.actors) {
      a.view.x = a.prev.x + (a.x - a.prev.x) * alpha
      a.view.z = a.prev.z + (a.z - a.prev.z) * alpha
      const m = a.mesh, u = m.userData
      m.position.set(a.view.x, 0, a.view.z)
      m.rotation.y = lerpAngle(m.rotation.y, Math.PI / 2 - a.facing, 1 - Math.exp(-dt * 16))
      a.flashT = Math.max(0, a.flashT - dt)
      // Camo: yours shows as a shimmer, a rival's all but vanishes.
      u.camo += ((a.camo ? (a.isPlayer ? 0.6 : 1) : 0) - u.camo) * (1 - Math.exp(-dt * 8))
      state.time = time
      state.speed = Math.hypot(a.vx, a.vz) / Math.max(a.speed, 1)
      state.dashing = a.dashing
      state.hurt = a.flashT / 0.15
      state.stunned = a.stunT > 0
      state.alive = a.alive
      state.safe = a.safeT > 0
      state.camo = u.camo
      state.shield = !!a.shielded
      state.firing = a.firedAt != null && a.firedAt > game.time - STEP * 1.5
      state.aim = wrap(a.aim - a.facing)
      state.carrying = !!a.data?.carrying || !!a.tag
      state.hp = a.hp / a.maxHp
      try { u.model.update(dt, state) } catch (e) { game.warn("actor update", e) }
    }
    things.update(time)
    for (const z of game.zoneList) z.view.update?.(dt)
    const p = game.player
    ahead.set(ahead.x + (p.vx * 0.22 - ahead.x) * (1 - Math.exp(-dt * 3)), ahead.y + (p.vz * 0.22 - ahead.y) * (1 - Math.exp(-dt * 3)))
    const at = keepIn(p.view.x + ahead.x, p.view.z + ahead.y)
    focus.position.set(at.x, 0, at.z)
    built.update?.(dt, time)
    try { own?.update?.(dt, time) } catch (e) { game.warn("world.build update", e) }
    fx3d.update(dt)
    hud.place(game.actors)
    vitals.update()
    if (core.takeStandings()) hud.standings(game.ranked(), game.words.standings)
    clock.set(game.phase === "title" ? rules.roundSeconds ?? 120 : game.timeLeft)
  }

  let acc = 0, steps = 0, lastScores = ""
  stage.onFrame((dt, time) => {
    if (input.pressed("dash")) pendingDash = true
    if (input.pressed("use")) pendingUse = true
    if (input.pressed("ability")) pendingAbility = true
    if (ui.paused) return
    acc += dt
    let n = 0
    while (acc >= STEP && n < 6) { core.step(STEP); acc -= STEP; n++; steps++ }
    if (n === 6) acc = 0
    // Scores the rules changed by hand (a.score += n) still reach the board.
    if (steps % 12 === 0) {
      const s = game.actors.map((a) => Math.round(a.score)).join()
      if (s !== lastScores) {
        lastScores = s
        core.markStandings()
        if (core.scoreCounter.value !== game.player.score) core.scoreCounter.set(game.player.score)
      }
    }
    draw(acc / STEP, dt, time)
  })

  // ---- ?watch: the round on autopilot, its state in the page's title
  const clockText = (s) => { const n = Math.ceil(s - 1e-6); return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, "0")}` }
  const updateTitle = () => {
    const board = [...game.ranked()].sort((x, y) => y.score - x.score).slice(0, 5).map((a) => `${a.name} ${Math.round(a.score)}`)
    const head = game.phase === "end" ? ["end", game.result?.title ?? ""] : [`${game.phase} ${clockText(game.timeLeft)}`]
    const problems = errors.slice(0, 3).map((e) => `error: ${String(e).slice(0, 120)}`)
    document.title = [...problems, ...head, ...board].filter(Boolean).join(" · ")
  }

  core.resetRound()
  game.phase = "title"
  for (const a of game.actors) a.frozen = false

  if (watch) {
    // No fades or slides: a picture taken at once shows the end screen whole.
    const still = document.createElement("style")
    still.textContent = "*,*::before,*::after{animation:none!important;transition:none!important}"
    document.head.append(still)
    core.startRound()
    core.countdown = 0 // no countdown: the first step is GO
    steps += core.fastForward(Math.max(Number(params.get("t")) || 0, STEP))
    // The picture, drawn now, before this returns: a page that is looked at as soon as it has
    // loaded shows the round, never the attract mode or a blank.
    draw(1, 0.3, 0)
    stage.render({ snap: true })
    core.markStandings()
    updateTitle()
    setInterval(updateTitle, 200)
    return game
  }
  draw(1, 0, 0)
  if (params.has("play")) core.startRound()
  else {
    const title = { name: rules.name ?? "Arena", tagline: rules.tagline ?? "", controls: rules.controls, words: worldFile.title }
    const pick = game.combat.on || Object.keys(game.combat.abilities).length ? loadout(ui, game, title, audio) : ui.title({ ...title, controls: title.controls ?? ["WASD move", "Space dash", "E use"] })
    pick.then(() => core.startRound())
  }
  return game
}
