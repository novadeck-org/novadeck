// Actors: the player and the bots, one kind of thing. Each is a neon runner on the floor with
// a body, a visor and a ring in its colour, moved by the same physics (kit/moves.js).
import * as THREE from "three"

export { MOVES, stepActor } from "./moves.js"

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
