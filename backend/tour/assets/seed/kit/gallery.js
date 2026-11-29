// The gallery: one setting with one kind of actor, seeded, from the game's own camera, drawn at
// once (the title says `ready · first frame N ms` when it is). kit/gallery.html says the query.
import * as THREE from "three"
import { createStage } from "./stage.js"

const SETTINGS = ["streets", "rooftops", "vault", "docks", "wasteland", "greybox"]
const ACTORS = ["runner", "hoverbike", "drone", "mech"]
const q = new URLSearchParams(location.search)
const started = performance.now()

const index = () => {
  document.title = "gallery"
  const div = document.createElement("div")
  div.id = "index"
  div.innerHTML = SETTINGS.map((s) => `<p><b>${s}</b><br>${ACTORS.map((a) => `<a href="?setting=${s}&actor=${a}&seed=1">${a}</a>`).join("")}</p>`).join("")
  document.body.append(div)
}

const run = async () => {
  const name = q.get("setting")
  if (!name) return index()
  const seed = Number(q.get("seed") ?? 1)
  const params = { size: q.get("size") ?? "medium" }
  const setting = (await import(`./settings/${name}.js`)).default
  const kind = q.get("actor") ?? "runner"
  const actorKit = await import(`./actors/${kind}.js`).then((m) => m.default).catch(() => null)
  const fxKit = q.get("fx") === "0" ? null : await import("./fx3d.js").catch(() => null)

  const layout = setting.layout(seed, params)
  const look = setting.look
  const stage = createStage({ look, camera: "top", softwareScale: q.get("pr") ?? undefined })
  const view = setting.build({ THREE, stage, look, layout, params, seed })
  stage.scene.add(view.group)

  // Where the shot looks: the centre spot, and the objective nearest it lit up.
  const centre = layout.spots.center?.[0] ?? { x: 0, z: 0 }
  const points = [...(layout.spots.point ?? [])].sort((a, b) => Math.hypot(a.x - centre.x, a.z - centre.z) - Math.hypot(b.x - centre.x, b.z - centre.z))
  const marks = []
  // the shot looks where the most is going on: walls and open floor both in view
  const cellAt = (i, j) => ({ x: (i + 0.5) * layout.cell - layout.size.w / 2, z: (j + 0.5) * layout.cell - layout.size.d / 2 })
  const busy = (p) => {
    let solid = 0, open = 0
    layout.rows.forEach((row, j) => { for (let i = 0; i < row.length; i++) {
      const c = cellAt(i, j)
      if (Math.abs(c.x - p.x) > 15 || c.z - p.z < -12 || c.z - p.z > 7) continue
      if (row[i] === "#" && layout.kinds?.[j * layout.cols + i] !== "edge") solid++; else if (row[i] === "." || row[i] === "~") open++
    } })
    return Math.min(solid * 1.2, open)
  }
  let target = centre
  if (!q.has("centre")) {
    let best = -1
    layout.rows.forEach((row, j) => { for (let i = 2; i < row.length - 2; i += 2) {
      if (j % 2 || row[i] !== ".") continue
      const c = cellAt(i, j), sc = busy(c) - Math.hypot(c.x, c.z) * 0.15
      if (sc > best) { best = sc; target = c }
    } })
  }
  const byNear = (a, b) => Math.hypot(a.x - target.x, a.z - target.z) - Math.hypot(b.x - target.x, b.z - target.z)
  const lit = [...points].sort(byNear)[0]
  if (lit) { const m = view.mark(lit, { color: look.accent2, radius: 3.4 }); m.fill(0.62); marks.push(m) }
  const other = points.filter((p) => p !== lit).sort(byNear)[0]
  if (other) marks.push(view.mark(other, { color: look.accent, radius: 3.4 }))
  const focus = new THREE.Object3D()
  focus.position.set(target.x, 0, target.z + 2)
  stage.scene.add(focus)
  stage.follow(focus, { lag: 0.1 })
  const aspect = innerWidth / Math.max(1, innerHeight)
  stage.cam.height = (look.camera?.height ?? 24) * Math.min(1.8, Math.max(1, 1.45 / aspect))
  stage.cam.tilt = look.camera?.tilt ?? 0.62

  // Actors on open floor round the focus, in the kit's palette, each doing something.
  const tints = [0x19e6ff, 0xff2bd6, 0xffb000, 0x29ffa8, 0x8b5cff, 0xff3b5c]
  const open = []
  layout.rows.forEach((row, j) => { for (let i = 0; i < row.length; i++) if (row[i] === "." || row[i] === "~") open.push({ x: (i + 0.5) * layout.cell - layout.size.w / 2, z: (j + 0.5) * layout.cell - layout.size.d / 2 }) })
  const near = open
    .map((p) => ({ ...p, d: Math.hypot(p.x - focus.position.x, p.z - focus.position.z) }))
    .filter((p) => p.d > 2.5 && p.d < 11 && p.z > focus.position.z - 7) // in front, where walls don't hide them
    .sort((a, b) => a.d - b.d)
  const places = []
  for (const p of near) if (places.every((o) => Math.hypot(o.x - p.x, o.z - p.z) > 3.2)) { places.push(p); if (places.length === 6) break }
  const actors = actorKit
    ? places.map((p, i) => {
        const a = actorKit.create({ THREE, tint: tints[i % tints.length], name: `R${i}`, player: i === 0 })
        a.object.position.set(p.x, 0, p.z)
        const facing = Math.atan2(target.z - p.z, target.x - p.x) + (i % 2 ? 0.9 : -0.6)
        a.object.rotation.y = Math.PI / 2 - facing
        stage.scene.add(a.object)
        const state = { speed: [1, 0.8, 0.2, 1.2, 0, 0.9][i], dashing: i === 3, aim: [0, -0.5, 0.7, 0, 0.3, -0.2][i], firing: false, hurt: i === 2 ? 1 : 0, shield: i === 4, carrying: i === 1, alive: true, safe: i === 5 }
        return { a, state, facing, p }
      })
    : []

  const fx = fxKit?.createFx3d?.(stage.scene)
  let t = 0
  const step = (dt) => {
    t += dt
    view.update(dt, t)
    for (const m of marks) m.update?.(dt)
    for (const { a, state } of actors) { a.update(dt, { ...state, time: t, firing: state.speed > 0.5 && Math.floor(t * 8) % 3 === 0, hurt: state.hurt ? 0.6 + 0.4 * Math.sin(t * 9) : 0 }); }
    fx?.update(dt)
  }
  for (let i = 0; i < 40; i++) step(1 / 60)
  if (fx && actors.length > 2) {
    // a firefight caught mid-frame: tracers, a rail beam, sparks, an explosion
    const [a, b, c] = actors
    const dir = (from, to) => { const dx = to.p.x - from.p.x, dz = to.p.z - from.p.z, l = Math.hypot(dx, dz) || 1; return { dx: dx / l, dz: dz / l, l } }
    const ab = dir(a, b), ca = dir(c, a)
    for (let k = 0; k < 3; k++) fx.tracer({ x: a.p.x, z: a.p.z, dx: ab.dx, dz: ab.dz, speed: 70, range: ab.l, color: tints[0], kind: "smg", t: 0.06 + k * 0.05 })
    fx.muzzle(a.p.x, a.p.z, ab.dx, ab.dz, tints[0], false)
    fx.beam(c.p.x, c.p.z, a.p.x + ca.dx * -1, a.p.z + ca.dz * -1, tints[2])
    fx.spark(b.p.x, b.p.z, tints[0], -ab.dx, -ab.dz, 10)
    if (actors[4]) fx.explosion(actors[4].p.x + 2, actors[4].p.z + 1.5, look.accent, false)
    for (let i = 0; i < 6; i++) step(1 / 60)
  }
  stage.render({ snap: true })
  // wait for the GPU to have drawn it (a pixel read back), so the time is the frame's, not the queue's
  const glc = stage.renderer.getContext()
  glc.readPixels(0, 0, 1, 1, glc.RGBA, glc.UNSIGNED_BYTE, new Uint8Array(4))
  const ms = Math.round(performance.now()) // since the page began to load
  const built = Math.round(performance.now() - started)
  const label = document.createElement("div")
  label.id = "label"
  label.textContent = `${setting.label ?? name} · ${actorKit?.label ?? kind} · seed ${seed}`
  document.body.append(label)
  const gl = stage.renderer.getContext(), info = gl.getExtension("WEBGL_debug_renderer_info")
  window.gallery = { stage, view, layout, actors, ms, built, renderer: String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) }
  // how long a frame takes from here on (the page keeps drawing): window.gallery.frameMs
  const frames = []
  stage.onFrame(() => { frames.push(performance.now()); if (frames.length > 1) window.gallery.frameMs = Math.round((frames.at(-1) - frames[0]) / (frames.length - 1)) })
  document.title = `ready · first frame ${ms} ms`
  if (!q.has("live")) stage.timeScale = 0 // a still shot: the frame loop draws the same moment
  else stage.onFrame((dt) => step(dt))
}

run().catch((error) => {
  console.error(error)
  document.title = `error: ${error?.message ?? error}`
  const pre = document.createElement("pre")
  pre.style.cssText = "position:fixed;left:12px;bottom:12px;color:#ff8da1;z-index:3"
  pre.textContent = String(error?.stack ?? error)
  document.body.append(pre)
})
