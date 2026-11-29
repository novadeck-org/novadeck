// Spider drone: a low armoured pod on six jointed legs with a single glowing eye on a turret.
// The legs walk in alternating tripods (three down, three swinging), the pod sways over them,
// the eye turret tracks its aim and flares when it fires, an antenna blinks.
import { createBase, approach } from "./common.js"

export const create = ({ THREE, tint = 0xff3b5c, name = "", player = false, scale = 1 } = {}) => {
  const base = createBase(THREE, { tint, player, radius: 0.75, height: 1.3 })
  base.root.scale.setScalar(scale)
  const { P, lambert, glow } = base
  const color = base.color
  const mesh = (g, m, x, y, z, parent) => { const o = new THREE.Mesh(g, m); o.position.set(x, y, z); parent.add(o); return o }
  const G = geometries(THREE)

  const shell = lambert(new THREE.Color(0x3a3448).lerp(color, 0.35), 0x120c16)
  const frame = lambert(0x24222e, 0x07060a)
  const trim = glow(color, 1.6)
  const eyeMat = glow(color, 3)

  const pod = new THREE.Group()
  pod.position.y = 0.72
  base.model.add(pod)
  mesh(G.body, shell, 0, 0, 0, pod).scale.set(1, 0.55, 1.15)
  mesh(G.plate, frame, 0, 0.2, -0.05, pod)
  mesh(G.belt, trim, 0, -0.02, 0, pod)
  const abdomen = mesh(G.body, shell, 0, 0.05, -0.62, pod)
  abdomen.scale.set(0.62, 0.42, 0.7)
  for (const s of [-1, 1]) mesh(P.GEO.unit, trim, s * 0.16, 0.18, -0.68, pod).scale.set(0.04, 0.03, 0.4)
  // the eye turret
  const turret = new THREE.Group()
  turret.position.set(0, 0.22, 0.22)
  pod.add(turret)
  mesh(G.dome, frame, 0, 0, 0, turret)
  const eye = mesh(G.eye, eyeMat, 0, 0.04, 0.24, turret)
  mesh(G.gun, frame, 0.14, -0.02, 0.28, turret)
  mesh(G.gun, frame, -0.14, -0.02, 0.28, turret)
  const muzzleMat = P.additive(P.hdr(color, 1.6), 0)
  const muzzle = mesh(G.flash, muzzleMat, 0, -0.02, 0.62, turret)
  mesh(G.antenna, frame, -0.18, 0.42, -0.25, pod)
  const tip = mesh(G.tip, eyeMat, -0.18, 0.62, -0.25, pod)

  // six legs: a hip on the pod, an upper segment rising out, a lower one down to the floor
  const legs = []
  for (let k = 0; k < 6; k++) {
    const side = k < 3 ? -1 : 1, row = k % 3 // front, middle, back
    const yaw = side * (Math.PI / 2) + (row - 1) * side * -0.75
    const hip = new THREE.Group()
    hip.position.set(Math.sin(yaw) * 0.42, 0.66, Math.cos(yaw) * 0.42 * 1.1)
    hip.rotation.y = yaw
    base.model.add(hip)
    const upper = new THREE.Group()
    hip.add(upper)
    mesh(G.upper, frame, 0, 0, 0.32, upper)
    mesh(P.GEO.unit, trim, 0, 0.06, 0.32, upper).scale.set(0.03, 0.02, 0.4)
    const knee = new THREE.Group()
    knee.position.z = 0.64
    upper.add(knee)
    mesh(G.knee, shell, 0, 0, 0, knee)
    const lower = new THREE.Group()
    knee.add(lower)
    mesh(G.lower, frame, 0, -0.5, 0, lower)
    legs.push({ hip, upper, lower, yaw, phase: (k + row) % 2 ? 0 : Math.PI })
  }
  base.outlineAll([trim, eyeMat])

  let walk = Math.random() * 6, aim = 0, recoil = 0, sway = 0
  return {
    object: base.root, kind: "drone", name, radius: base.radius, height: base.height,
    update(dt, s = {}) {
      base.update(dt, s)
      const t = s.time ?? 0
      const sp = Math.min(1.5, Math.max(0, s.speed ?? 0))
      walk += sp * 11 * dt
      const k = Math.min(1, sp * 1.5)
      for (const L of legs) {
        const ph = walk + L.phase
        const liftK = Math.max(0, Math.sin(ph)) * k
        L.hip.rotation.y = L.yaw + Math.cos(ph) * 0.32 * k * Math.sign(Math.cos(L.yaw) || 1)
        L.upper.rotation.x = -0.55 - liftK * 0.45 + (s.stunned ? Math.sin(t * 40 + L.yaw) * 0.2 : 0)
        L.lower.rotation.x = 0.25 + liftK * 0.3
      }
      sway += ((s.dashing ? 0.25 : 0) - sway) * Math.min(1, dt * 10)
      pod.position.y = 0.72 + Math.sin(walk * 2) * 0.035 * k + Math.sin(t * 2.2) * 0.02 - sway * 0.15
      pod.rotation.z = Math.sin(walk) * 0.05 * k
      pod.rotation.x = sway
      aim = approach(aim, s.aim ?? 0, dt * 16)
      turret.rotation.y = aim
      if (s.firing) recoil = 1
      recoil = Math.max(0, recoil - dt * 10)
      eyeMat.color.copy(color).multiplyScalar(3 + recoil * 3)
      eye.scale.setScalar(1 + recoil * 0.3)
      muzzleMat.opacity = recoil > 0.5 ? recoil * 0.7 : 0
      muzzle.scale.setScalar(0.6 + recoil)
      tip.visible = Math.sin(t * 4) > 0.3
    },
  }
}

let cached = null
const geometries = (THREE) => cached ??= {
  body: new THREE.SphereGeometry(0.5, 14, 10),
  plate: new THREE.CylinderGeometry(0.36, 0.44, 0.1, 6),
  belt: new THREE.TorusGeometry(0.5, 0.03, 4, 28).rotateX(Math.PI / 2).scale(1, 1, 1.15),
  dome: new THREE.SphereGeometry(0.2, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2),
  eye: new THREE.SphereGeometry(0.1, 10, 8),
  gun: new THREE.BoxGeometry(0.06, 0.06, 0.34),
  flash: new THREE.OctahedronGeometry(0.14).scale(0.6, 0.6, 2),
  antenna: new THREE.CylinderGeometry(0.012, 0.02, 0.4, 4),
  tip: new THREE.SphereGeometry(0.04, 6, 4),
  upper: new THREE.BoxGeometry(0.09, 0.09, 0.68),
  knee: new THREE.SphereGeometry(0.07, 8, 6),
  lower: new THREE.CylinderGeometry(0.025, 0.055, 1.0, 6),
}

export default { kind: "drone", label: "Spider drone", create }
