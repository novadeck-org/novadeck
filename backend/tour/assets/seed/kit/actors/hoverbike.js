// Hoverbike: a long low racer floating over the floor, a rider hunched over it, a gun turret
// on the cowl. It bobs on its lift pads, banks into turns, noses up as it speeds up, its
// thrusters flare on a dash and leave a streak, and the turret swings to aim.
import { createBase, approach } from "./common.js"

export const create = ({ THREE, tint = 0x19e6ff, name = "", player = false, scale = 1 } = {}) => {
  const base = createBase(THREE, { tint, player, radius: 0.7, height: 1.6 })
  base.root.scale.setScalar(scale)
  const { P, lambert, glow } = base
  const color = base.color
  const mesh = (g, m, x, y, z, parent) => { const o = new THREE.Mesh(g, m); o.position.set(x, y, z); parent.add(o); return o }
  const G = geometries(THREE)

  const float = new THREE.Group() // bobs
  base.model.add(float)
  const bank = new THREE.Group() // rolls and pitches
  float.add(bank)
  const hull = lambert(0x2c2a44, 0x0d0b18)
  const paint = lambert(new THREE.Color(0x3a3560).lerp(color, 0.45), 0x120e22)
  const dark = lambert(0x17151f, 0x050408)
  const trim = glow(color, 1.5)
  const hot = glow(color, 2.6)

  // the body: a long wedge, nose forward (+z), cowl, seat, tail fins
  mesh(G.body, paint, 0, 0.62, 0.1, bank)
  mesh(G.belly, hull, 0, 0.42, 0, bank)
  mesh(G.nose, paint, 0, 0.62, 1.15, bank)
  mesh(G.seat, dark, 0, 0.86, -0.35, bank)
  for (const s of [-1, 1]) {
    const fin = mesh(G.fin, paint, s * 0.32, 0.9, -0.95, bank)
    fin.rotation.z = s * 0.35
    mesh(P.GEO.unit, trim, s * 0.37, 0.64, 0.3, bank).scale.set(0.04, 0.05, 1.7)
  }
  mesh(P.GEO.unit, trim, 0, 0.84, 0.95, bank).scale.set(0.5, 0.04, 0.05)
  // lift pads underneath, front and back, glowing on the floor
  const pads = [0.75, -0.7].map((z) => {
    const ring = mesh(G.pad, hot, 0, 0.3, z, bank)
    return ring
  })
  const lift = P.floorGlow(color, 3.2, 0.32)
  base.root.add(lift)
  // the thrusters at the back
  const nozzles = [-0.2, 0.2].map((x) => {
    mesh(G.nozzle, dark, x, 0.66, -1.2, bank)
    const flame = new THREE.Mesh(G.flame, P.additive(P.hdr(color, 2.2), 0.8))
    flame.position.set(x, 0.66, -1.38)
    bank.add(flame)
    return flame
  })
  const streak = new THREE.Mesh(G.streak, P.additive(P.hdr(color, 1.4), 0, { map: P.glowTexture() }))
  streak.position.set(0, 0.6, -2.6)
  bank.add(streak)

  // the rider: helmet with a visor, shoulders, arms to the bars
  const rider = new THREE.Group()
  rider.position.set(0, 0.95, -0.25)
  bank.add(rider)
  const suit = lambert(0x8a84b8, 0x1b1730)
  mesh(G.torso, suit, 0, 0.32, 0.12, rider).rotation.x = 0.7
  mesh(G.head, suit, 0, 0.62, 0.42, rider)
  mesh(G.visor, trim, 0, 0.64, 0.6, rider)
  for (const s of [-1, 1]) mesh(G.arm, suit, s * 0.27, 0.36, 0.45, rider).rotation.x = 1.1

  // the turret on the cowl, which turns to aim
  const turret = new THREE.Group()
  turret.position.set(0, 0.92, 0.7)
  bank.add(turret)
  mesh(G.turretBase, dark, 0, 0, 0, turret)
  const barrels = [-0.1, 0.1].map((x) => mesh(G.barrel, hull, x, 0.06, 0.32, turret))
  const muzzleMat = P.additive(P.hdr(color, 1.6), 0)
  const muzzle = mesh(G.flash, muzzleMat, 0, 0.06, 0.75, turret)
  base.outlineAll([trim, hot])

  let t0 = Math.random() * 10, roll = 0, pitch = 0, lastYaw = null, aim = 0, recoil = 0, speedWas = 0, dash = 0
  return {
    object: base.root, kind: "hoverbike", name, radius: base.radius, height: base.height,
    update(dt, s = {}) {
      base.update(dt, s)
      const t = s.time ?? 0
      const sp = Math.min(1.5, Math.max(0, s.speed ?? 0))
      // the turn rate, from how the kit turned it since last frame
      const yaw = base.root.rotation.y
      const turn = lastYaw === null || dt <= 0 ? 0 : Math.atan2(Math.sin(yaw - lastYaw), Math.cos(yaw - lastYaw)) / dt
      lastYaw = yaw
      roll += (Math.max(-0.6, Math.min(0.6, -turn * 0.12 * (0.3 + sp))) - roll) * Math.min(1, dt * 6)
      const accel = dt > 0 ? (sp - speedWas) / dt : 0
      speedWas = sp
      pitch += (Math.max(-0.12, Math.min(0.2, accel * 0.05)) - pitch) * Math.min(1, dt * 5)
      bank.rotation.set(-pitch, 0, roll)
      float.position.y = 0.1 + Math.sin(t * 3.2 + t0) * 0.06 + (s.stunned ? Math.sin(t * 40) * 0.05 : 0)
      dash += ((s.dashing ? 1 : 0) - dash) * Math.min(1, dt * (s.dashing ? 20 : 4))
      for (const f of nozzles) { f.scale.set(1, 1, 0.6 + sp * 0.9 + dash * 2.2 + Math.sin(t * 50) * 0.08); f.material.opacity = 0.5 + sp * 0.3 + dash * 0.4 }
      streak.material.opacity = Math.min(0.7, dash * 0.7 + Math.max(0, sp - 0.8) * 0.4)
      streak.scale.set(1, 1, 0.6 + dash * 1.4)
      for (const p of pads) p.scale.setScalar(1 + Math.sin(t * 9) * 0.04 + dash * 0.25)
      lift.material.opacity = 0.26 + Math.sin(t * 3.2 + t0) * 0.05 + dash * 0.2
      aim = approach(aim, s.aim ?? 0, dt * 12)
      turret.rotation.y = aim
      if (s.firing) recoil = 1
      recoil = Math.max(0, recoil - dt * 10)
      barrels.forEach((b, i) => { b.position.z = 0.32 - recoil * (i === Math.floor(t * 20) % 2 ? 0.14 : 0.04) })
      muzzleMat.opacity = recoil > 0.5 ? recoil * 0.7 : 0
      muzzle.scale.setScalar(0.6 + recoil)
      rider.rotation.x = dash * 0.25
    },
  }
}

let cached = null
const geometries = (THREE) => cached ??= {
  body: new THREE.BoxGeometry(0.62, 0.32, 1.9),
  belly: new THREE.BoxGeometry(0.5, 0.18, 2.1),
  nose: new THREE.CylinderGeometry(0.05, 0.31, 0.7, 4, 1).rotateX(Math.PI / 2).rotateZ(Math.PI / 4).scale(1, 0.55, 1),
  seat: new THREE.BoxGeometry(0.36, 0.12, 0.7),
  fin: new THREE.BoxGeometry(0.05, 0.35, 0.5),
  pad: new THREE.TorusGeometry(0.26, 0.05, 6, 20).rotateX(Math.PI / 2),
  nozzle: new THREE.CylinderGeometry(0.13, 0.16, 0.3, 10).rotateX(Math.PI / 2),
  flame: new THREE.ConeGeometry(0.12, 0.6, 10).rotateX(-Math.PI / 2).translate(0, 0, -0.3),
  streak: new THREE.PlaneGeometry(0.7, 3).rotateX(-Math.PI / 2),
  torso: new THREE.BoxGeometry(0.42, 0.5, 0.3),
  head: new THREE.SphereGeometry(0.17, 12, 8),
  visor: new THREE.BoxGeometry(0.24, 0.07, 0.06),
  arm: new THREE.BoxGeometry(0.1, 0.38, 0.1),
  turretBase: new THREE.CylinderGeometry(0.18, 0.22, 0.12, 10),
  barrel: new THREE.BoxGeometry(0.07, 0.07, 0.62),
  flash: new THREE.OctahedronGeometry(0.16).scale(0.6, 0.6, 2),
}

export default { kind: "hoverbike", label: "Hoverbike", create }
