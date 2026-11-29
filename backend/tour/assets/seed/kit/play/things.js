// What lies on the floor, drawn: glowing shapes that spin and bob over a glow, for the rules'
// things (game.spawn) and the kit's pickups. Shapes: gem, cube, orb, coin, ring, crystal,
// shard, star, cross. A setting draws the floor; this draws what's on it.

const shapes = (THREE) => ({
  gem: () => new THREE.OctahedronGeometry(0.42),
  cube: () => new THREE.BoxGeometry(0.55, 0.55, 0.55),
  orb: () => new THREE.SphereGeometry(0.36, 16, 12),
  coin: () => new THREE.CylinderGeometry(0.38, 0.38, 0.1, 20).rotateX(Math.PI / 2),
  ring: () => new THREE.TorusGeometry(0.36, 0.09, 8, 24),
  crystal: () => new THREE.ConeGeometry(0.3, 0.9, 6),
  shard: () => new THREE.TetrahedronGeometry(0.45),
  star: () => new THREE.IcosahedronGeometry(0.4, 0),
  cross: () => {
    const a = new THREE.BoxGeometry(0.7, 0.22, 0.22), b = new THREE.BoxGeometry(0.22, 0.7, 0.22)
    const g = new THREE.BufferGeometry()
    const pos = [...a.toNonIndexed().attributes.position.array, ...b.toNonIndexed().attributes.position.array]
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3))
    g.computeVertexNormals()
    return g
  },
})

export const createThings = ({ THREE, stage, random = Math.random }) => {
  const group = new THREE.Group()
  stage.scene.add(group)
  const make = shapes(THREE)
  const geos = {}
  const glowTex = (() => {
    const c = document.createElement("canvas")
    c.width = c.height = 64
    const x = c.getContext("2d"), g = x.createRadialGradient(32, 32, 0, 32, 32, 32)
    g.addColorStop(0, "rgba(255,255,255,1)"); g.addColorStop(0.35, "rgba(255,255,255,.35)"); g.addColorStop(1, "rgba(255,255,255,0)")
    x.fillStyle = g; x.fillRect(0, 0, 64, 64)
    return new THREE.CanvasTexture(c)
  })()
  const glowGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)
  const live = new Set()

  const add = (thing, style = {}) => {
    const kind = make[style.shape] ? style.shape : "gem"
    const color = new THREE.Color(style.color ?? 0xffffff)
    const size = style.size ?? 1, height = style.height ?? 1
    const mesh = new THREE.Group()
    const core = new THREE.Mesh((geos[kind] ??= make[kind]()), new THREE.MeshBasicMaterial({ color: color.clone().multiplyScalar(style.glow ?? 2.6), toneMapped: false }))
    core.scale.setScalar(size)
    const shell = new THREE.Mesh(geos[kind], new THREE.MeshBasicMaterial({ color, wireframe: true, transparent: true, opacity: 0.5, toneMapped: false }))
    shell.scale.setScalar(size * 1.35)
    const glow = new THREE.Mesh(glowGeo, new THREE.MeshBasicMaterial({ map: glowTex, color, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }))
    glow.scale.setScalar(2.8 * size)
    glow.position.y = 0.04
    mesh.add(core, shell, glow)
    mesh.position.set(thing.x, 0, thing.z)
    const phase = random() * 6.28
    mesh.userData.update = (t) => {
      const y = height + (style.bob === false ? 0 : Math.sin(t * 2.4 + phase) * 0.14)
      core.position.y = shell.position.y = y
      if (style.spin !== false) { core.rotation.y = t * 1.8 + phase; shell.rotation.y = -t * 0.9; shell.rotation.x = t * 0.5 }
    }
    mesh.userData.update(0)
    group.add(mesh)
    live.add(mesh)
    return mesh
  }
  const remove = (mesh) => {
    if (!live.delete(mesh)) return
    group.remove(mesh)
    mesh.traverse((n) => n.material?.dispose?.())
  }
  return { group, add, remove, update: (t) => { for (const m of live) m.userData.update(t) } }
}
