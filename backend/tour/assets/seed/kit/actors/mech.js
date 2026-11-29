// Mech: a heavy two-legged walker. Hips on stomping legs (thigh, shin, a wide foot), a
// cockpit torso with a visor slit that turns to aim, a cannon arm and a missile pod. Each step
// drops the body and kicks up a ring of dust; firing kicks the cannon back; a dash leans it
// in, jump jets lit.
import { createBase, approach } from "./common.js"

export const create = ({ THREE, tint = 0xffb000, name = "", player = false, scale = 1 } = {}) => {
  const base = createBase(THREE, { tint, player, radius: 0.85, height: 2.6 })
  base.root.scale.setScalar(scale)
  const { P, lambert, glow } = base
  const color = base.color
  const mesh = (g, m, x, y, z, parent) => { const o = new THREE.Mesh(g, m); o.position.set(x, y, z); parent.add(o); return o }
  const G = geometries(THREE)

  const armour = lambert(new THREE.Color(0x4a4a5e).lerp(color, 0.22), 0x0f0e16)
  const frame = lambert(0x2a2836, 0x08070c)
  const paint = lambert(new THREE.Color(0x3c3850).lerp(color, 0.55), 0x140f1c)
  const trim = glow(color, 1.6)
  const hot = glow(color, 2.6)

  const hips = new THREE.Group()
  hips.position.y = 1.35
  base.model.add(hips)
  mesh(G.pelvis, frame, 0, 0, 0, hips)
  // legs: hip joint → thigh → knee → shin → foot
  const legs = [-1, 1].map((side) => {
    const hip = new THREE.Group()
    hip.position.set(side * 0.42, 0, 0)
    hips.add(hip)
    mesh(G.joint, frame, 0, 0, 0, hip)
    mesh(G.thigh, armour, 0, -0.32, 0.05, hip)
    const knee = new THREE.Group()
    knee.position.set(0, -0.66, 0.1)
    hip.add(knee)
    mesh(G.joint, frame, 0, 0, 0, knee).scale.setScalar(0.8)
    mesh(G.shin, paint, 0, -0.32, -0.04, knee)
    mesh(P.GEO.unit, trim, side * 0.14, -0.3, 0.05, knee).scale.set(0.03, 0.4, 0.05)
    const ankle = new THREE.Group()
    ankle.position.set(0, -0.66, -0.06)
    knee.add(ankle)
    mesh(G.foot, frame, 0, -0.03, 0.12, ankle)
    return { hip, knee, ankle, side }
  })

  // the torso, which turns to aim
  const torso = new THREE.Group()
  torso.position.y = 0.25
  hips.add(torso)
  mesh(G.chest, paint, 0, 0.45, 0, torso)
  mesh(G.cowl, armour, 0, 0.82, 0.12, torso)
  mesh(G.visor, hot, 0, 0.62, 0.48, torso)
  for (const s of [-1, 1]) mesh(G.vent, frame, s * 0.35, 0.45, -0.42, torso)
  const jets = [-0.22, 0.22].map((x) => {
    const f = new THREE.Mesh(G.flame, P.additive(P.hdr(color, 2.4), 0))
    f.position.set(x, 0.2, -0.5)
    torso.add(f)
    return f
  })
  // the cannon arm (right) and the missile pod (left shoulder)
  const arm = new THREE.Group()
  arm.position.set(0.68, 0.55, 0.05)
  torso.add(arm)
  mesh(G.shoulder, armour, 0, 0.05, 0, arm)
  const cannon = new THREE.Group()
  arm.add(cannon)
  mesh(G.cannon, frame, 0, -0.18, 0.45, cannon)
  mesh(P.GEO.unit, trim, 0, -0.05, 0.45, cannon).scale.set(0.05, 0.03, 0.8)
  const muzzleMat = P.additive(P.hdr(color, 1.8), 0)
  const muzzle = mesh(G.flash, muzzleMat, 0, -0.18, 1.05, cannon)
  const pod = new THREE.Group()
  pod.position.set(-0.62, 0.78, -0.05)
  torso.add(pod)
  mesh(G.pod, armour, 0, 0, 0, pod)
  for (let r = 0; r < 2; r++) for (let c = 0; c < 3; c++) mesh(G.tube, hot, -0.1 + c * 0.1, -0.06 + r * 0.12, 0.27, pod)
  mesh(G.antenna, frame, -0.3, 1.25, -0.2, torso)
  const tip = mesh(G.tip, hot, -0.3, 1.52, -0.2, torso)
  base.outlineAll([trim, hot])

  const dust = new THREE.Mesh(P.GEO.ring, P.additive(0xb8b0c8, 0))
  dust.position.y = 0.08
  base.root.add(dust)
  let walk = Math.random() * 6, aim = 0, recoil = 0, lean = 0, stomp = 0, lastStep = 0, jet = 0
  return {
    object: base.root, kind: "mech", name, radius: base.radius, height: base.height,
    update(dt, s = {}) {
      base.update(dt, s)
      const t = s.time ?? 0
      const sp = Math.min(1.5, Math.max(0, s.speed ?? 0))
      walk += sp * 5.2 * dt
      const k = Math.min(1, sp * 1.4)
      for (const L of legs) {
        const ph = walk + (L.side > 0 ? Math.PI : 0)
        const swing = Math.sin(ph) * 0.5 * k
        const liftK = Math.max(0, Math.cos(ph)) * k
        L.hip.rotation.x = -swing - liftK * 0.35
        L.knee.rotation.x = liftK * 0.8 + 0.05
        L.ankle.rotation.x = swing - liftK * 0.45 - 0.05
      }
      // the body drops as each foot lands
      const step = Math.floor((walk + Math.PI / 2) / Math.PI)
      if (step !== lastStep && sp > 0.2) { lastStep = step; stomp = 1 }
      stomp = Math.max(0, stomp - dt * 5)
      hips.position.y = 1.35 - Math.abs(Math.sin(walk)) * 0.1 * k - stomp * 0.05 + Math.sin(t * 1.8) * 0.015
      dust.material.opacity = stomp * 0.25
      dust.scale.setScalar(0.9 + (1 - stomp) * 1.4)
      aim = approach(aim, s.aim ?? 0, dt * 6) // heavy: it turns slowly
      torso.rotation.y = aim
      lean += ((s.dashing ? 0.3 : sp * 0.06) - lean) * Math.min(1, dt * 8)
      hips.rotation.x = lean
      jet += ((s.dashing ? 1 : 0) - jet) * Math.min(1, dt * (s.dashing ? 20 : 5))
      for (const f of jets) { f.material.opacity = jet * 0.9; f.scale.set(1, 1, 0.5 + jet * 1.6 + Math.sin(t * 60) * 0.1) }
      if (s.firing) recoil = 1
      recoil = Math.max(0, recoil - dt * 6)
      cannon.position.z = -recoil * 0.22
      arm.rotation.x = -recoil * 0.15
      muzzleMat.opacity = recoil > 0.55 ? recoil * 0.7 : 0
      muzzle.scale.setScalar(0.7 + recoil * 1.2)
      tip.material.color.copy(color).multiplyScalar(Math.sin(t * 3) > 0.6 ? 3 : 0.6)
    },
  }
}

let cached = null
const geometries = (THREE) => cached ??= {
  pelvis: new THREE.BoxGeometry(0.75, 0.3, 0.5),
  joint: new THREE.CylinderGeometry(0.17, 0.17, 0.3, 10).rotateZ(Math.PI / 2),
  thigh: new THREE.BoxGeometry(0.3, 0.62, 0.36),
  shin: new THREE.BoxGeometry(0.26, 0.62, 0.32),
  foot: new THREE.BoxGeometry(0.42, 0.14, 0.62),
  chest: new THREE.BoxGeometry(1.0, 0.7, 0.85),
  cowl: new THREE.BoxGeometry(0.8, 0.18, 0.7),
  visor: new THREE.BoxGeometry(0.6, 0.08, 0.04),
  vent: new THREE.BoxGeometry(0.22, 0.4, 0.12),
  shoulder: new THREE.BoxGeometry(0.34, 0.32, 0.45),
  cannon: new THREE.BoxGeometry(0.2, 0.22, 1.0),
  pod: new THREE.BoxGeometry(0.4, 0.36, 0.52),
  tube: new THREE.CylinderGeometry(0.035, 0.035, 0.04, 8).rotateX(Math.PI / 2),
  antenna: new THREE.CylinderGeometry(0.015, 0.02, 0.55, 4),
  tip: new THREE.SphereGeometry(0.05, 6, 4),
  flame: new THREE.ConeGeometry(0.12, 0.6, 10).rotateX(-Math.PI / 2 - 0.6).translate(0, -0.15, -0.25),
  flash: new THREE.OctahedronGeometry(0.2).scale(0.7, 0.7, 2),
}

export default { kind: "mech", label: "Mech", create }
