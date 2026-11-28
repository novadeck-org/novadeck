// Actors: the player and the bots, one kind of thing. Each is a neon runner on the floor with
// a body, a visor and a ring in its colour, moved by the same physics: acceleration towards
// where the stick points, friction when it's let go, a dash, knockback and stuns.
// Movement after swarm-test4's physics (accel/friction, sub-stepped dash); knockback after
// NIGHTHAUL's sim.js.
import * as THREE from "three"

// What every actor moves like unless the rules say otherwise (`rules.moves`, `rules.player`).
export const MOVES = {
  speed: 9, // units a second at full stick
  accel: 12, // how fast it gets up to speed (higher = snappier)
  friction: 7, // how fast it stops once let go (lower = icier)
  dashSpeed: 28,
  dashTime: 0.16, // seconds
  dashCooldown: 1.2,
  radius: 0.55,
  maxHp: 100,
}

const glowMat = (color, k = 3) => new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(k), toneMapped: false, fog: true })
const geos = {}
const geo = (key, make) => (geos[key] ??= make())

let ringTex = null
const softTexture = () => {
  if (ringTex) return ringTex
  const c = document.createElement("canvas")
  c.width = c.height = 64
  const g = c.getContext("2d"), grd = g.createRadialGradient(32, 32, 0, 32, 32, 32)
  grd.addColorStop(0, "rgba(255,255,255,1)"); grd.addColorStop(0.35, "rgba(255,255,255,.45)"); grd.addColorStop(1, "rgba(255,255,255,0)")
  g.fillStyle = grd; g.fillRect(0, 0, 64, 64)
  ringTex = new THREE.CanvasTexture(c)
  return ringTex
}

// A flat glow on the floor: the cheap stand-in for a point light (adding a real light at run
// time would recompile every shader).
export const floorGlow = (color, size, opacity = 0.5) => {
  const m = new THREE.Mesh(geo("splat", () => new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)),
    new THREE.MeshBasicMaterial({ color, map: softTexture(), transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }))
  m.scale.set(size, 1, size)
  m.position.y = 0.04
  m.renderOrder = 2
  return m
}

// The runner model: a dark capsule body, an HDR visor and collar that bloom, a ring underfoot.
export const runnerModel = (color, { player = false } = {}) => {
  const g = new THREE.Group()
  const tilt = new THREE.Group() // leans into the run
  g.add(tilt)
  const shell = new THREE.MeshStandardMaterial({ color: new THREE.Color(color).lerp(new THREE.Color(0x0a0814), 0.5), roughness: 0.32, metalness: 0.5, emissive: new THREE.Color(color), emissiveIntensity: 0.18 })
  const body = new THREE.Mesh(geo("body", () => new THREE.CapsuleGeometry(0.42, 0.55, 4, 12)), shell)
  body.position.y = 0.75
  body.castShadow = true
  tilt.add(body)
  const visor = new THREE.Mesh(geo("visor", () => new THREE.BoxGeometry(0.62, 0.13, 0.3)), glowMat(color, 3.2))
  visor.position.set(0, 1.08, 0.28)
  tilt.add(visor)
  const collar = new THREE.Mesh(geo("collar", () => new THREE.TorusGeometry(0.44, 0.045, 6, 24).rotateX(Math.PI / 2)), glowMat(color, 2.2))
  collar.position.y = 0.62
  tilt.add(collar)
  const pack = new THREE.Mesh(geo("pack", () => new THREE.BoxGeometry(0.42, 0.42, 0.18)), shell)
  pack.position.set(0, 0.82, -0.4)
  tilt.add(pack)
  const lamp = new THREE.Mesh(geo("lamp", () => new THREE.BoxGeometry(0.3, 0.05, 0.05)), glowMat(color, 2.6))
  lamp.position.set(0, 0.95, -0.5)
  tilt.add(lamp)
  const ring = new THREE.Mesh(geo("ring", () => new THREE.RingGeometry(0.62, player ? 0.82 : 0.74, 32).rotateX(-Math.PI / 2)),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(player ? 2.4 : 1.4), transparent: true, opacity: player ? 0.95 : 0.7, depthWrite: false, toneMapped: false }))
  ring.position.y = 0.05
  g.add(ring)
  const shadow = new THREE.Mesh(geo("shadow", () => new THREE.CircleGeometry(0.8, 20).rotateX(-Math.PI / 2)), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.45, depthWrite: false }))
  shadow.position.y = 0.03
  g.add(shadow)
  const glow = floorGlow(color, player ? 5 : 3.6, player ? 0.55 : 0.4)
  g.add(glow)
  tilt.scale.setScalar(1.25)
  g.userData = { tilt, body, shell, visor, ring, glow, tint: shell.emissive.clone() }
  return g
}

// Turns an actor's input into movement for one fixed step. Returns what happened ("dash").
export const stepActor = (a, input, dt, world) => {
  const events = []
  const dec = (k) => { a[k] = a[k] > dt ? a[k] - dt : 0 }
  dec("dashT"); dec("dashCd"); dec("stunT")
  let mx = input?.mx || 0, mz = input?.mz || 0
  const len = Math.hypot(mx, mz)
  if (len > 1) { mx /= len; mz /= len }
  if (a.stunT > 0 || !a.alive || a.frozen) { mx = 0; mz = 0 }

  if (input?.dash && a.dashCd === 0 && a.stunT === 0 && a.alive && !a.frozen && a.dashSpeed > 0) {
    const moving = Math.hypot(mx, mz) > 0.1
    a.dashX = moving ? mx / Math.hypot(mx, mz) : Math.cos(a.facing)
    a.dashZ = moving ? mz / Math.hypot(mx, mz) : Math.sin(a.facing)
    a.dashT = a.dashTime
    a.dashCd = a.dashCooldown
    events.push("dash")
  }
  const speed = a.speed * (a.slow ?? 1)
  if (a.dashT > 0) {
    a.vx = a.dashX * a.dashSpeed
    a.vz = a.dashZ * a.dashSpeed
    if (a.dashT <= dt) { a.vx = a.dashX * speed; a.vz = a.dashZ * speed }
  } else {
    const moving = mx || mz
    const k = 1 - Math.exp(-(moving ? a.accel : a.friction) * dt)
    a.vx += (mx * speed - a.vx) * k
    a.vz += (mz * speed - a.vz) * k
  }
  const damp = Math.exp(-7 * dt)
  a.kx = Math.abs(a.kx) < 0.2 ? 0 : a.kx * damp
  a.kz = Math.abs(a.kz) < 0.2 ? 0 : a.kz * damp
  const before = { x: a.x, z: a.z }
  if (world.moveCircle(a, (a.vx + a.kx) * dt, (a.vz + a.kz) * dt, a.radius) && a.dashT > 0) events.push("wall")
  // What it actually moved, so a wall soaks up speed instead of storing it.
  if (dt > 0) { a.vx = a.dashT > 0 ? a.vx : (a.x - before.x) / dt - a.kx; a.vz = a.dashT > 0 ? a.vz : (a.z - before.z) / dt - a.kz }
  const moved = Math.hypot(a.vx, a.vz)
  if (moved > 0.6) a.facing = Math.atan2(a.vz, a.vx)
  return events
}
