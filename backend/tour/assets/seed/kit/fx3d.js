// Short-lived combat effects, after NIGHTHAUL's render/fx.js: glowing tracers with a halo and a
// light streak on the floor, rail beams, sparks, bursts, explosions with a shockwave ring,
// muzzle flashes, ground flashes. A few instanced meshes and one particle buffer: cheap on
// software GL.
//   const fx = createFx3d(stage.scene)
//   fx.tracer({ x, z, dx, dz, speed, range, color, kind }) → id   (range: already cut at a wall)
//   fx.endTracer(id, x, z)       the shot hit something there: the tracer stops at it
//   fx.beam(x1, z1, x2, z2, color)                    a rail shot
//   fx.spark(x, z, color, dx, dz, count)              an impact
//   fx.burst(x, y, z, color, count, speed, size, life, gravity)
//   fx.explosion(x, z, color, big)  fx.muzzle(x, z, dx, dz, color, big)
//   fx.ring(x, z, color, from, to, life)  fx.flash(x, z, color, size, life)  fx.glow(x, y, z, color, size, life)
//   fx.update(dt) every frame; fx.clear() drops everything (a new round).
import * as THREE from "three"
import { partsFor } from "./parts.js"

const MAX_PARTICLES = 3000
const MAX_TRACERS = 400
export const SHOT_Y = 1.15

export const createFx3d = (scene) => {
  const P = partsFor(THREE)
  const WHITE = new THREE.Color(0xffffff)
  const AMBER = new THREE.Color(0xffb000).multiplyScalar(2)

  // ---- particles: one Points buffer, recycled round robin
  const pos = new Float32Array(MAX_PARTICLES * 3), col = new Float32Array(MAX_PARTICLES * 3), size = new Float32Array(MAX_PARTICLES)
  const data = Array.from({ length: MAX_PARTICLES }, () => ({ life: 0, max: 1, vx: 0, vy: 0, vz: 0, grav: 0, drag: 0, size: 0, r: 0, g: 0, b: 0 }))
  let next = 0, live = 0
  const pg = new THREE.BufferGeometry()
  pg.setAttribute("position", new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage))
  pg.setAttribute("color", new THREE.BufferAttribute(col, 3).setUsage(THREE.DynamicDrawUsage))
  pg.setAttribute("size", new THREE.BufferAttribute(size, 1).setUsage(THREE.DynamicDrawUsage))
  const pmat = new THREE.ShaderMaterial({
    uniforms: { uScale: { value: 500 } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `attribute vec3 color; attribute float size; uniform float uScale; varying vec3 vC;
      void main(){ vC = color; vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = size * uScale / -mv.z; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `varying vec3 vC;
      void main(){ float d = length(gl_PointCoord - 0.5) * 2.0; float a = smoothstep(1.0, 0.0, d); gl_FragColor = vec4(vC * a * a, 1.0); }`,
  })
  const points = new THREE.Points(pg, pmat)
  points.frustumCulled = false
  points.renderOrder = 10
  scene.add(points)
  const emit = (x, y, z, vx, vy, vz, color, sz, life, grav = 0, drag = 1) => {
    const i = next
    next = (i + 1) % MAX_PARTICLES
    Object.assign(data[i], { life, max: life, vx, vy, vz, grav, drag, size: sz, r: color.r, g: color.g, b: color.b })
    pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z
    live = MAX_PARTICLES
  }
  const updateParticles = (dt) => {
    if (!live) return
    let alive = 0
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const d = data[i]
      if (d.life <= 0) { size[i] = 0; continue }
      alive++
      d.life -= dt
      const k = Math.exp(-d.drag * dt)
      d.vx *= k; d.vz *= k; d.vy = d.vy * k - d.grav * dt
      const o = i * 3
      pos[o] += d.vx * dt; pos[o + 1] += d.vy * dt; pos[o + 2] += d.vz * dt
      if (pos[o + 1] < 0.08) { pos[o + 1] = 0.08; d.vy *= -0.35; d.vx *= 0.6; d.vz *= 0.6 }
      const f = Math.max(0, d.life / d.max)
      col[o] = d.r * f; col[o + 1] = d.g * f; col[o + 2] = d.b * f
      size[i] = d.size * (0.4 + 0.6 * f)
    }
    live = alive
    const a = pg.attributes
    a.position.needsUpdate = a.color.needsUpdate = a.size.needsUpdate = true
  }

  // ---- tracers: a bright core, a halo and a streak of light on the floor, instanced
  const inst = (geo, mat) => {
    const m = new THREE.InstancedMesh(geo, mat, MAX_TRACERS)
    m.count = 0
    m.frustumCulled = false
    m.renderOrder = 8
    m.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_TRACERS * 3), 3)
    scene.add(m)
    return m
  }
  const cores = inst(new THREE.BoxGeometry(1, 1, 1).translate(-0.5, 0, 0), P.additive(0xffffff, 1))
  const halos = inst(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2).translate(-0.35, 0, 0), P.additive(0xffffff, 0.6, { map: P.glowTexture() }))
  const floor = inst(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), P.additive(0xffffff, 0.28, { map: P.glowTexture() }))
  const dummy = new THREE.Object3D(), color = new THREE.Color()
  let bullets = [], ids = 1
  const tracer = ({ x, z, dx, dz, speed = 60, range = 30, color: c = 0xffffff, kind = "smg", t = 0 } = {}) => {
    const l = Math.hypot(dx, dz) || 1
    const id = ids++
    bullets.push({
      id, x, z, dx: dx / l, dz: dz / l, speed, max: range, hitsWall: true, t: t * speed, color: new THREE.Color(c),
      width: kind === "drone" ? 0.34 : kind === "scatter" ? 0.15 : 0.13, length: kind === "drone" ? 0.8 : kind === "scatter" ? 1.3 : 2.4,
    })
    return id
  }
  const endTracer = (id, x, z) => {
    const b = bullets.find((o) => o.id === id)
    if (!b) return false
    b.max = Math.min(b.max, Math.max(0.1, (x - b.x) * b.dx + (z - b.z) * b.dz))
    b.hitsWall = false
    return true
  }
  const updateTracers = (dt) => {
    let n = 0
    const keep = []
    for (const b of bullets) {
      const prev = b.t
      b.t += b.speed * dt
      const head = Math.min(b.t, b.max), tail = Math.max(0, b.t - b.length)
      if (tail >= b.max) continue
      if (b.hitsWall && prev < b.max && b.t >= b.max) spark(b.x + b.dx * b.max, b.z + b.dz * b.max, b.color, -b.dx, -b.dz, 5)
      keep.push(b)
      if (n >= MAX_TRACERS || head <= 0.4) continue
      const hx = b.x + b.dx * head, hz = b.z + b.dz * head
      const len = Math.max(0.2, head - Math.max(tail, 0.6))
      dummy.rotation.set(0, -Math.atan2(b.dz, b.dx), 0)
      dummy.position.set(hx, SHOT_Y, hz)
      dummy.scale.set(len, b.width * 0.7, b.width * 0.7)
      dummy.updateMatrix()
      cores.setMatrixAt(n, dummy.matrix)
      cores.setColorAt(n, color.copy(b.color).lerp(WHITE, 0.35).multiplyScalar(2.2))
      dummy.scale.set(len * 1.7 + 0.6, 1, b.width * 8)
      dummy.updateMatrix()
      halos.setMatrixAt(n, dummy.matrix)
      halos.setColorAt(n, color.copy(b.color))
      dummy.position.set(hx - b.dx * len * 0.4, 0.07, hz - b.dz * len * 0.4)
      dummy.scale.set(len + 3, 1, 2.6)
      dummy.updateMatrix()
      floor.setMatrixAt(n, dummy.matrix)
      floor.setColorAt(n, color.copy(b.color).multiplyScalar(0.7))
      n++
    }
    bullets = keep
    for (const m of [cores, halos, floor]) {
      m.count = n
      m.instanceMatrix.needsUpdate = true
      m.instanceColor.needsUpdate = true
    }
  }

  // ---- one-shots: meshes that live a moment and fade
  let transients = []
  const add = (object, life, tickFn) => { scene.add(object); transients.push({ object, life, max: life, tick: tickFn }) }
  const drop = (t) => {
    scene.remove(t.object)
    t.object.traverse((o) => { if (o.material) o.material.dispose() })
  }
  const flash = (x, z, c, sz, life = 0.18, opacity = 0.9) => {
    const m = P.floorGlow(c, sz, opacity)
    m.position.set(x, 0.09, z)
    add(m, life, (k) => { m.material.opacity = opacity * k })
  }
  const glow = (x, y, z, c, sz, life = 0.15) => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: P.glowTexture(), color: P.hdr(c, 1.25), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }))
    s.position.set(x, y, z)
    s.scale.setScalar(sz)
    add(s, life, (k) => { s.material.opacity = k; s.scale.setScalar(sz * (1.4 - 0.4 * k)) })
  }
  const ringGeo = new THREE.RingGeometry(0.86, 1, 48).rotateX(-Math.PI / 2)
  const ring = (x, z, c, from, to, life = 0.45, y = 0.2, k0 = 1.8) => {
    const m = new THREE.Mesh(ringGeo, P.additive(P.hdr(c, k0), 1))
    m.position.set(x, y, z)
    m.scale.setScalar(from)
    add(m, life, (k) => { const t = 1 - k; m.scale.setScalar(from + (to - from) * (1 - (1 - t) ** 3)); m.material.opacity = k })
  }
  const beamGeo = new THREE.CylinderGeometry(1, 1, 1, 8, 1, true).rotateZ(Math.PI / 2).translate(0.5, 0, 0)
  const beam = (x1, z1, x2, z2, c) => {
    const len = Math.hypot(x2 - x1, z2 - z1)
    const g = new THREE.Group()
    g.position.set(x1, SHOT_Y, z1)
    g.rotation.y = -Math.atan2(z2 - z1, x2 - x1)
    const core = new THREE.Mesh(beamGeo, P.additive(P.hdr(0xffffff, 3), 1))
    const aura = new THREE.Mesh(beamGeo, P.additive(P.hdr(c, 2), 0.55))
    g.add(core, aura)
    add(g, 0.42, (k) => {
      core.scale.set(len, 0.09 * k * k, 0.09 * k * k)
      aura.scale.set(len, 0.18 + 0.28 * (1 - k), 0.18 + 0.28 * (1 - k))
      core.material.opacity = k
      aura.material.opacity = 0.55 * k * k
    })
    const cc = new THREE.Color(c).multiplyScalar(2.2)
    for (let d = 1; d < len; d += 0.8)
      emit(x1 + ((x2 - x1) * d) / len, SHOT_Y, z1 + ((z2 - z1) * d) / len, (Math.random() - 0.5) * 2.4, (Math.random() - 0.5) * 2.4, (Math.random() - 0.5) * 2.4, cc, 0.28, 0.3 + Math.random() * 0.4, 0, 3)
    flash(x2, z2, c, 7, 0.3)
  }
  const spark = (x, z, c, dx = 0, dz = 0, count = 8, y = SHOT_Y) => {
    const cc = new THREE.Color(c).multiplyScalar(2)
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2, s = 3 + Math.random() * 9
      emit(x, y, z, Math.cos(a) * s * 0.6 + dx * 6, Math.random() * 6, Math.sin(a) * s * 0.6 + dz * 6, cc, 0.3, 0.15 + Math.random() * 0.3, 22, 2)
    }
    glow(x, y, z, c, 0.9, 0.09)
  }
  const burst = (x, y, z, c, count, speed, sz = 0.45, life = 0.8, grav = 9) => {
    const cc = new THREE.Color(c).multiplyScalar(2.4)
    for (let i = 0; i < count; i++) {
      const u = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2, r = Math.sqrt(1 - u * u)
      const s = speed * (0.3 + Math.random() * 0.7)
      emit(x, y, z, Math.cos(a) * r * s, Math.abs(u) * s, Math.sin(a) * r * s, cc, sz * (0.5 + Math.random()), life * (0.4 + Math.random() * 0.8), grav, 2.2)
    }
  }
  const explosion = (x, z, c, big = false) => {
    // sized for the kit's camera, which sits closer than NIGHTHAUL's
    burst(x, 1.2, z, c, big ? 90 : 45, big ? 15 : 10, 0.38)
    burst(x, 1.2, z, 0xffffff, big ? 14 : 7, 7, 0.28, 0.35)
    ring(x, z, c, 0.4, big ? 7 : 4.5, 0.5)
    flash(x, z, c, big ? 13 : 8, 0.5, 0.6)
    glow(x, 1.4, z, c, big ? 5 : 3.2, 0.22)
  }
  const muzzle = (x, z, dx, dz, c, big = false) => {
    const px = x + dx * 1.25, pz = z + dz * 1.25
    glow(px, SHOT_Y, pz, c, big ? 1.8 : 0.9, 0.06)
    flash(px, pz, c, big ? 5.5 : 3.2, 0.08, 0.28)
    emit(x, SHOT_Y, z, -dz * 4 + Math.random(), 3 + Math.random() * 2, dx * 4 + Math.random(), AMBER, 0.2, 0.5, 20, 1)
  }

  return {
    tracer, endTracer, beam, spark, burst, explosion, muzzle, ring, flash, glow, emit: (x, y, z, vx, vy, vz, c, sz, life, grav, drag) => emit(x, y, z, vx, vy, vz, new THREE.Color(c), sz, life, grav, drag),
    // the particles' size follows the screen's height (call after a resize)
    resize(heightPx, fov = 45) { pmat.uniforms.uScale.value = heightPx / (2 * Math.tan((fov * Math.PI) / 360)) },
    update(dt) {
      updateTracers(dt)
      updateParticles(dt)
      transients = transients.filter((t) => {
        t.life -= dt
        if (t.life <= 0) { drop(t); return false }
        t.tick(t.life / t.max)
        return true
      })
    },
    clear() { bullets = []; for (const t of transients) drop(t); transients = []; for (const d of data) d.life = 0; live = MAX_PARTICLES },
  }
}
