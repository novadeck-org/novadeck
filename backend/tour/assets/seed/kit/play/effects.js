// The weapons' and abilities' effects in the picture, as game.fx3d: rail beams, muzzle flashes,
// sparks, shock rings, flashes, explosions. Plain additive meshes that fade, plus the kit's
// particle bursts (kit/particles.js); kit/core.js and kit/play/* call these and headless runs
// get `nothing` instead. Points are (x, z) on the floor; effects sit at gun height.
//   game.fx3d.beam(x1, z1, x2, z2, color) · muzzle(x, z, dx, dz, color, big) · spark(x, z, color, dx, dz, n)
//   ring(x, z, color, from, to) · flash(x, z, color, size) · explosion(x, z, color, big) · glow(x, y, z, color, size)
const Y = 1.1

export const createFx3d = ({ THREE, stage, fx }) => {
  const group = new THREE.Group()
  stage.scene.add(group)
  const live = []
  const add = (mesh, life, step) => { group.add(mesh); live.push({ mesh, life, t: 0, step }); return mesh }
  const additive = (color, opacity = 1) => new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(2.2), transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, side: THREE.DoubleSide })
  const beamGeo = new THREE.BoxGeometry(1, 1, 1)
  const ringGeo = new THREE.RingGeometry(0.88, 1, 48).rotateX(-Math.PI / 2)
  const discGeo = new THREE.CircleGeometry(1, 32).rotateX(-Math.PI / 2)
  const flashGeo = new THREE.SphereGeometry(1, 12, 8)
  const at = (x, z, y = Y) => ({ x, y, z })

  const api = {
    beam(x1, z1, x2, z2, color) {
      const len = Math.hypot(x2 - x1, z2 - z1)
      const core = add(new THREE.Mesh(beamGeo, additive(0xffffff, 0.9)), 0.12, (m, k) => { m.material.opacity = 0.9 * (1 - k); m.scale.y = m.scale.z = 0.08 * (1 - k * 0.6) })
      const halo = add(new THREE.Mesh(beamGeo, additive(color, 0.6)), 0.3, (m, k) => { m.material.opacity = 0.6 * (1 - k); m.scale.y = m.scale.z = 0.3 * (1 + k) })
      for (const m of [core, halo]) {
        m.position.set((x1 + x2) / 2, Y, (z1 + z2) / 2)
        m.rotation.y = -Math.atan2(z2 - z1, x2 - x1)
        m.scale.set(len, 0.1, 0.1)
      }
    },
    muzzle(x, z, dx, dz, color, big) {
      const m = add(new THREE.Mesh(flashGeo, additive(color, 0.9)), 0.07, (m, k) => { m.material.opacity = 0.9 * (1 - k); m.scale.setScalar((big ? 0.55 : 0.32) * (1 + k)) })
      m.position.set(x, Y, z)
      if (big) fx.burst("sparks", at(x, z), { color, count: 6 })
    },
    spark(x, z, color, dx, dz, n = 8) { fx.burst("sparks", at(x, z), { color, count: n }) },
    ring(x, z, color, from = 0.4, to = 4) {
      const m = add(new THREE.Mesh(ringGeo, additive(color, 0.9)), 0.45, (m, k) => { m.material.opacity = 0.9 * (1 - k); m.scale.setScalar(from + (to - from) * (1 - (1 - k) ** 3)) })
      m.position.set(x, 0.12, z)
    },
    flash(x, z, color, size = 3) {
      const m = add(new THREE.Mesh(discGeo, additive(color, 0.5)), 0.3, (m, k) => { m.material.opacity = 0.5 * (1 - k); m.scale.setScalar(size * (0.6 + k * 0.4)) })
      m.position.set(x, 0.1, z)
    },
    explosion(x, z, color, big) { fx.burst("explosion", at(x, z, 0.8), { color, count: big ? 80 : 50 }); api.ring(x, z, color, 0.5, big ? 5 : 3) },
    glow(x, y, z, color, size = 1) { fx.burst("magic", { x, y, z }, { color, count: Math.round(10 * size) }) },
    tracer() { return null },
    endTracer() {},
    update(dt) {
      for (let i = live.length - 1; i >= 0; i--) {
        const e = live[i]
        e.t += dt
        const k = Math.min(1, e.t / e.life)
        e.step(e.mesh, k)
        if (k >= 1) { group.remove(e.mesh); e.mesh.material.dispose(); live.splice(i, 1) }
      }
    },
  }
  return api
}
