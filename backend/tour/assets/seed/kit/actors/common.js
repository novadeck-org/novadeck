// What every actor shares, round its own model: the ring, glow and shadow underfoot, the shield
// bubble, the spawn-protection halo, the data it carries orbiting it, the hit flash, camouflage
// and the stun wobble. After NIGHTHAUL's RunnerModel. An actor file builds its model into
// base.model (facing +z, feet at y = 0) and calls base.update(dt, s) from its own update.
//   s = { time, speed (0..1.5 of top speed), dashing, hurt (0..1), stunned, alive, safe,
//         camo (0..1), shield, firing, aim (radians, relative to the body), carrying }
import { partsFor } from "../parts.js"

export const createBase = (THREE, { tint = 0x19e6ff, player = false, radius = 0.6, height = 1.8, scale = 1 } = {}) => {
  const P = partsFor(THREE)
  const color = new THREE.Color(tint)
  const root = new THREE.Group()
  const model = new THREE.Group() // the actor's own parts go here
  root.add(model)
  const fade = [] // materials that camouflage fades
  const flash = [] // { mat, base } lit white on a hit

  // A rim of the actor's colour round its silhouette, so it reads on any floor (NIGHTHAUL's
  // runners pop the same way, from their coloured key and rim lights).
  const rim = { value: color.clone().multiplyScalar(player ? 1.1 : 0.9) }
  const lambert = (c, emissive = 0x0b0915) => {
    const m = new THREE.MeshLambertMaterial({ color: c, emissive })
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uRim = rim
      shader.fragmentShader = shader.fragmentShader
        .replace("void main() {", "uniform vec3 uRim;\nvoid main() {")
        .replace("#include <opaque_fragment>", "outgoingLight += uRim * pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 2.2);\n#include <opaque_fragment>")
    }
    m.customProgramCacheKey = () => "actor-rim"
    fade.push(m)
    flash.push({ mat: m, base: new THREE.Color(emissive) })
    return m
  }
  const glow = (c, k = 2) => {
    const m = new THREE.MeshBasicMaterial({ color: P.hdr(c, k) })
    m.userData.k = k
    fade.push(m)
    return m
  }
  const outline = new THREE.MeshBasicMaterial({ color: 0x030108, side: THREE.BackSide })
  fade.push(outline)
  // A dark hull round each solid part, so actors read against any floor (NIGHTHAUL's outline).
  const outlineAll = (skip = []) => {
    const shells = []
    model.traverse((o) => { if (o.isMesh && !skip.includes(o.material) && o.material.isMeshLambertMaterial) shells.push(o) })
    for (const part of shells) {
      const hull = new THREE.Mesh(part.geometry, outline)
      const s = part.scale
      hull.scale.set(1 + 0.08 / Math.max(0.15, s.x * scale), 1 + 0.08 / Math.max(0.15, s.y * scale), 1 + 0.08 / Math.max(0.15, s.z * scale))
      part.add(hull)
    }
  }

  const shadow = new THREE.Mesh(P.GEO.disc, new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.55, depthWrite: false }))
  shadow.scale.setScalar(radius * 1.4)
  shadow.position.y = 0.05
  shadow.renderOrder = 3
  root.add(shadow)
  const ring = new THREE.Mesh(P.GEO.ring, P.additive(P.hdr(color, player ? 1.6 : 1.35), 0.9))
  ring.scale.setScalar(radius * 1.5)
  ring.position.y = 0.09
  root.add(ring)
  const pool = P.floorGlow(color, radius * (player ? 8 : 7), player ? 0.3 : 0.28)
  root.add(pool)

  const shield = new THREE.Mesh(P.GEO.shield, P.additive(P.hdr(0x7fe9ff, 1.1), 0.22, { wireframe: true }))
  const shieldFill = new THREE.Mesh(P.GEO.shield, P.additive(0x2a8fb0, 0.08))
  for (const m of [shield, shieldFill]) { m.position.y = height * 0.6; m.scale.setScalar(Math.max(radius * 2.4, height * 0.75)); m.visible = false; root.add(m) }
  const halo = new THREE.Mesh(P.GEO.thinRing, P.additive(P.hdr(0xffffff, 2), 0.8))
  halo.scale.setScalar(radius * 2)
  halo.visible = false
  root.add(halo)
  const orbit = new THREE.Group()
  root.add(orbit)
  const cubeMat = P.additive(P.hdr(0x29ffa8, 1.2), 0.9)
  const cubes = Array.from({ length: 5 }, () => { const c = new THREE.Mesh(P.GEO.cube, cubeMat); orbit.add(c); return c })
  orbit.visible = false

  let ghost = 0, opacity = 1, hurtK = 0
  const tmp = new THREE.Color()
  const base = {
    THREE, P, root, model, color, player, radius, height, lambert, glow, outlineAll,
    update(dt, s = {}) {
      const t = s.time ?? 0
      root.visible = s.alive !== false
      // camouflage: a shimmer for others, a faint ghost of yourself
      ghost += ((s.camo ?? 0) - ghost) * Math.min(1, dt * 12 || 1)
      const want = 1 - ghost * (player ? 0.72 : 0.88 + 0.06 * Math.sin(t * 17))
      if (Math.abs(want - opacity) > 0.002) {
        opacity = want
        for (const m of fade) {
          const tr = opacity < 0.995
          if (m.transparent !== tr) { m.transparent = tr; m.needsUpdate = true }
          m.opacity = opacity
          m.depthWrite = !tr
        }
      }
      const solid = 1 - ghost
      pool.material.opacity = (player ? 0.3 : 0.28) * (player ? 0.4 + 0.6 * solid : solid) * (1 + hurtK * 0.6)
      ring.material.opacity = 0.9 * (player ? 0.35 + 0.65 * solid : solid * solid)
      ring.scale.setScalar(radius * 1.5 * (s.dashing ? 1.35 : 1))
      // the hit flash: everything solid washes towards white, then back
      const hv = s.hurt ?? s.hit
      const hurt = typeof hv === "number" ? Math.min(1, hv) : hv ? 1 : 0
      hurtK = Math.max(hurt, hurtK - dt * 5)
      for (const f of flash) f.mat.emissive.copy(f.base).lerp(tmp.setRGB(0.9, 0.9, 1.0), hurtK * 0.7)
      // shield, spawn protection, carried data
      shield.visible = shieldFill.visible = !!s.shield
      if (s.shield) {
        shield.rotation.set(t * 1.7, t * 2.3, 0)
        shieldFill.rotation.copy(shield.rotation)
      }
      halo.visible = !!s.safe
      if (s.safe) { halo.position.y = 0.2 + ((t * 2.4) % 1) * height * 1.3 }
      orbit.visible = !!s.carrying && ghost < 0.5
      if (orbit.visible) cubes.forEach((c, i) => {
        const a = t * 2 + (i / cubes.length) * Math.PI * 2
        c.position.set(Math.cos(a) * radius * 2.2, height * 0.65 + Math.sin(a * 2 + i) * 0.25, Math.sin(a) * radius * 2.2)
        c.rotation.set(a * 2, a, 0)
      })
      model.rotation.z = s.stunned ? Math.sin(t * 50) * 0.08 : 0
    },
  }
  return base
}

// Turns an angle towards another by at most `rate` a second.
export const approach = (from, to, k) => from + Math.atan2(Math.sin(to - from), Math.cos(to - from)) * Math.min(1, k)
