// Runner: NIGHTHAUL's street runner robot. A suited body in a coat, helmet with a glowing visor,
// shoulder plates, a backpack with a data core, a gun in hand; legs that stride, a torso that
// turns to aim and bobs as it runs, a lean into the dash, recoil when it fires.
import { createBase, approach } from "./common.js"

export const create = ({ THREE, tint = 0x19e6ff, name = "", player = false, weapon = "smg", scale = 1 } = {}) => {
  const base = createBase(THREE, { tint, player, radius: 0.6, height: 2.6, scale: 1.25 })
  base.root.scale.setScalar(scale)
  const { P, lambert, glow } = base
  const geo = geometries(THREE)
  const color = base.color

  // NIGHTHAUL's runner faces +x: this turns it to face +z.
  const body = new THREE.Group()
  body.rotation.y = -Math.PI / 2
  body.scale.setScalar(1.25)
  base.model.add(body)
  const suit = lambert(0xa49ed4, 0x221d3c)
  const coat = lambert(new THREE.Color(0x4d4680).lerp(color, 0.25), 0x141028)
  coat.side = THREE.DoubleSide
  const trim = glow(color, 1.3)
  const mesh = (g, m, x, y, z, parent) => { const o = new THREE.Mesh(g, m); o.position.set(x, y, z); parent.add(o); return o }

  const legs = [-0.2, 0.2].map((z) => {
    const leg = mesh(geo.leg, suit, 0, 0.78, z, body)
    const stripe = mesh(P.GEO.unit, trim, 0.12, -0.45, 0, leg)
    stripe.scale.set(0.02, 0.3, 0.07)
    return leg
  })
  const upper = new THREE.Group()
  upper.position.y = 0.75
  body.add(upper)
  mesh(geo.torso, suit, 0, 0.42, 0, upper)
  mesh(geo.coat, coat, 0, 0.12, 0, upper)
  mesh(geo.hem, trim, 0, -0.22, 0, upper)
  mesh(geo.head, suit, 0.03, 1.12, 0, upper)
  mesh(geo.visor, trim, 0.22, 1.14, 0, upper)
  for (const z of [-0.46, 0.46]) {
    mesh(geo.shoulder, coat, 0, 0.78, z, upper)
    mesh(P.GEO.unit, trim, 0, 0.9, z, upper).scale.set(0.26, 0.03, 0.2)
  }
  mesh(geo.pack, coat, -0.44, 0.52, 0, upper)
  const coreMat = glow(0x29ffa8, 0.3)
  mesh(P.GEO.unit, coreMat, -0.6, 0.55, 0, upper).scale.set(0.06, 0.32, 0.26)

  const gun = new THREE.Group()
  gun.position.set(0.52, 0.38, 0.34)
  upper.add(gun)
  const metal = lambert(0x585470, 0x14111f)
  const part = (m, sx, sy, sz, x, y = 0, z = 0) => mesh(P.GEO.unit, m, x, y, z, gun).scale.set(sx, sy, sz)
  if (weapon === "rail") { part(metal, 1.5, 0.14, 0.16, 0.35); part(trim, 1.2, 0.04, 0.04, 0.5, 0.11); part(metal, 0.4, 0.24, 0.2, -0.15) }
  else if (weapon === "scatter") { part(metal, 0.7, 0.24, 0.34, 0.15); part(trim, 0.1, 0.12, 0.38, 0.5) }
  else { part(metal, 0.75, 0.2, 0.17, 0.18); part(metal, 0.14, 0.26, 0.12, 0.12, -0.18); part(trim, 0.3, 0.04, 0.19, 0.3, 0.08) }
  const flashMat = P.additive(P.hdr(color, 1.6), 0)
  const muzzle = new THREE.Mesh(geo.flash, flashMat)
  muzzle.position.set(weapon === "rail" ? 1.2 : 0.7, 0, 0)
  gun.add(muzzle)
  mesh(geo.shoulder, suit, 0.2, 0.42, 0.34, upper).scale.set(1.4, 0.7, 0.55)
  mesh(geo.shoulder, suit, 0.38, 0.36, -0.08, upper).scale.set(1.5, 0.6, 0.5)
  base.outlineAll([trim, coreMat])

  let walk = Math.random() * 6, aim = 0, recoil = 0, lean = 0, phase = Math.random() * 10
  return {
    object: base.root, kind: "runner", name, radius: base.radius, height: base.height,
    update(dt, s = {}) {
      base.update(dt, s)
      const t = s.time ?? 0
      const sp = Math.min(1.5, Math.max(0, s.speed ?? 0))
      walk += sp * 9 * dt * 1.05
      legs.forEach((leg, i) => { leg.rotation.z = Math.sin(walk + i * Math.PI) * Math.min(1, sp) * 0.8 })
      upper.position.y = 0.75 + Math.abs(Math.sin(walk)) * 0.08 * Math.min(1, sp) + Math.sin(t * 2.4 + phase) * 0.015
      aim = approach(aim, s.aim ?? 0, dt * 14)
      upper.rotation.y = aim
      lean += ((s.dashing ? 0.35 : sp * 0.1) - lean) * Math.min(1, dt * 10)
      body.rotation.z = -lean
      if (s.firing) recoil = 1
      recoil = Math.max(0, recoil - dt * 9)
      gun.position.x = 0.52 - recoil * 0.12
      flashMat.opacity = recoil > 0.5 ? recoil * 0.7 : 0
      muzzle.scale.setScalar(0.6 + recoil)
      coreMat.color.set(0x29ffa8).multiplyScalar(s.carrying ? 1.6 + Math.sin(t * 6) * 0.4 : 0.3)
    },
  }
}

let cached = null
const geometries = (THREE) => cached ??= {
  torso: new THREE.CylinderGeometry(0.42, 0.3, 0.85, 8),
  coat: new THREE.CylinderGeometry(0.34, 0.56, 0.7, 8, 1, true),
  hem: new THREE.TorusGeometry(0.555, 0.025, 4, 24).rotateX(Math.PI / 2),
  head: new THREE.SphereGeometry(0.27, 14, 10),
  visor: new THREE.BoxGeometry(0.2, 0.11, 0.4),
  shoulder: new THREE.BoxGeometry(0.36, 0.22, 0.34),
  leg: new THREE.BoxGeometry(0.22, 0.75, 0.22).translate(0, -0.37, 0),
  pack: new THREE.BoxGeometry(0.28, 0.55, 0.5),
  flash: new THREE.OctahedronGeometry(0.18).scale(2, 0.6, 0.6),
}

export default { kind: "runner", label: "Runner", create }
