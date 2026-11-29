// The arena game in the page: startGame({ rules, arena }) builds the stage, the arena's picture,
// the HUD, sound and input, and runs the round's logic (kit/core.js) on them: title (the bots play
// behind it) → countdown → play → end screen with the scores → again.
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
import { createArenaView } from "./arena3d.js"
import { runnerModel } from "./actors.js"
import { createHud } from "./hud.js"
import { STEP, createCore, mulberry32 } from "./core.js"

const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const lerpAngle = (a, b, k) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * k

export const startGame = async ({ rules = {}, arena = {} } = {}) => {
  const params = new URLSearchParams(location.search)
  // ?watch: an autopilot round for a viewer who can only look (kit/README.md, "Watching a round").
  const watch = params.has("watch")
  const errors = (window.watchErrors ??= [])
  const seed = Number(params.get("seed")) || (Date.now() & 0xffffff)
  const base = looks[arena.look] ?? looks.neon
  const look = { ...base, ...(arena.accent != null && { accent: arena.accent }), ...(arena.accent2 != null && { accent2: arena.accent2 }), ...(arena.fog != null && { fog: arena.fog }) }
  if (watch) document.title = "loading · the kit is starting"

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

  // The person's input in play, read once a step.
  let pendingDash = false, pendingUse = false, mouseSeen = false
  addEventListener("pointermove", (e) => { if (e.pointerType === "mouse") mouseSeen = true })
  const playerInput = () => {
    const m = input.move
    const aimAt = mouseSeen && input.aim ? input.aim : null
    const p = game.player
    const aim = aimAt && Math.hypot(aimAt.x - p.x, aimAt.z - p.z) > 0.5 ? Math.atan2(aimAt.z - p.z, aimAt.x - p.x) : p.facing
    const out = { mx: m.x, mz: m.y, dash: pendingDash, use: pendingUse, aim }
    pendingDash = pendingUse = false
    return out
  }

  // The end screen, then the next round once the person asks for it.
  const ended = async (result) => {
    if (!core.fast) await new Promise((r) => setTimeout(r, 900))
    const done = ui.end({ won: result.won, title: result.title, subtitle: result.subtitle })
    const screen = ui.root.querySelector(".kit-end")
    screen?.querySelector(".kit-btn")?.before(hud.results(game.ranked(), game.words))
    // Space or R plays again too (Enter does already).
    const again = (e) => { if (e.code === "KeyR" || e.code === "Space") { e.preventDefault(); screen?.querySelector(".kit-btn")?.click() } }
    addEventListener("keydown", again)
    await done
    removeEventListener("keydown", again)
  }

  // ---- the round's logic, on this picture
  let view = null, clock = null
  const shotGeo = new THREE.CapsuleGeometry(0.12, 0.7, 2, 6).rotateX(Math.PI / 2)
  const core = createCore({
    rules, arena, seed, watch,
    present: {
      THREE, stage, fx, juice, audio, ui, input, hud, look, errors,
      // The picture's decoration takes its own random numbers, so a seed plays the same round
      // here as in kit/sim.mjs, which draws nothing.
      makeView: (world) => (view = createArenaView(stage, world, arena, { low, random: mulberry32(seed ^ 0x5bd1e995) })),
      actorMesh: (color, o) => runnerModel(color, o),
      shotMesh: (s, angle) => {
        const mesh = new THREE.Mesh(shotGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color(s.color).multiplyScalar(3), toneMapped: false }))
        mesh.position.set(s.x, 1, s.z)
        mesh.rotation.y = Math.PI / 2 - angle
        stage.scene.add(mesh)
        return mesh
      },
      dropShot: (s) => { stage.scene.remove(s.mesh); s.mesh.material.dispose() },
      moveShot: (s) => s.mesh.position.set(s.x, 1, s.z),
      // HUD pieces that live all game, made before rules.init adds its own.
      ready: (g) => { clock = ui.timer(g.words.time, g.timeLeft).stop() },
      idle: () => { pendingDash = pendingUse = false }, // a click on Play isn't a shot
      playerInput,
      ended,
    },
  })
  const game = core.game
  const world = game.world
  window.game = game // for the console and for tests: game.player, game.bots, game.phase
  if (!low && arena.weather !== null) fx.weather(arena.weather ?? "rain")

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

  // Where the camera may look: never so far that the view shows past the arena's outer wall (a
  // little past it ahead), as far as the view fits in it (an arena smaller than it stays
  // centred). The camera looks down from behind (+z), so the view reaches further ahead (-z).
  const keepIn = (x, z) => {
    const aspect = innerWidth / Math.max(1, innerHeight)
    const h = stage.cam.height, tilt = stage.cam.tilt ?? 0.38, half = (stage.camera.fov * Math.PI) / 360
    const pitch = Math.atan2(1, tilt) // how steeply it looks down
    const near = h * tilt - h / Math.tan(pitch + half) // the screen's bottom edge, behind the point looked at
    const far = pitch > half ? h * tilt - h / Math.tan(pitch - half) : -Infinity // its top edge, ahead
    const side = h * Math.hypot(1, tilt) * Math.tan(half) * aspect
    const span = (lo, hi) => (lo > hi ? (lo + hi) / 2 : null)
    const w = world.width / 2, d = world.height / 2
    // Ahead, a little past the wall, so a runner at the far edge isn't under the HUD.
    const top = Number.isFinite(far) ? -d - far - 9 : -Infinity
    const xs = span(-w + side, w - side), zs = span(top, d - near)
    return {
      x: xs ?? clamp(x, -w + side, w - side),
      z: zs ?? clamp(z, top, d - near),
    }
  }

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
    for (const t of game.things()) t.mesh.userData.update?.(time)
    for (const z of game.zoneList) z.view.update(dt)
    const p = game.player
    ahead.set(ahead.x + (p.vx * 0.22 - ahead.x) * (1 - Math.exp(-dt * 3)), ahead.y + (p.vz * 0.22 - ahead.y) * (1 - Math.exp(-dt * 3)))
    const at = keepIn(p.view.x + ahead.x, p.view.z + ahead.y)
    focus.position.set(at.x, 0, at.z)
    view.update(dt, time)
    hud.place(game.actors)
    if (core.takeStandings()) hud.standings(game.ranked(), game.words.standings)
    clock.set(game.phase === "title" ? rules.roundSeconds ?? 120 : game.timeLeft)
  }

  let acc = 0, steps = 0, lastScores = ""
  stage.onFrame((dt, time) => {
    if (input.pressed("dash")) pendingDash = true
    if (input.pressed("use")) pendingUse = true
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
    core.startRound()
    core.countdown = 0 // no countdown: the first step is GO
    steps += core.fastForward(Math.max(Number(params.get("t")) || 0, STEP))
    // The picture, drawn now: a hidden or background page may never get an animation frame, and
    // the camera starts where the round is, not where it was.
    draw(1, 0.3, 0)
    stage.render({ snap: true })
    core.markStandings()
    updateTitle()
    setInterval(updateTitle, 200)
  } else if (params.has("play")) core.startRound()
  else {
    await ui.title({ name: rules.name ?? "Arena", tagline: rules.tagline ?? "", controls: rules.controls ?? ["WASD move", "Space dash", "E use"] })
    core.startRound()
  }
  return game
}
