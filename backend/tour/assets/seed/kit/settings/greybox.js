// The plain starter: a grey floor, white boxes, nothing lit. It is what a game looks like before
// anyone chose where it's played, so a team's first version always reads as a change.
// A setting is { name, look, layout(seed, params), build({ THREE, stage, look, layout, params }) }:
// layout is pure data (kit/sim.mjs reads it in node), build draws it.

const mulberry32 = (seed) => () => {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const SIZES = { small: [30, 24], medium: [36, 28], large: [44, 34] }

export default {
  name: "Greybox",
  look: {
    sky: 0x6b6f78, horizon: 0x9aa0aa, fog: 0x8a8f98, ground: 0x7c8088,
    accent: 0xe8e8e8, accent2: 0xbfc4cc, light: 0xffffff, shadow: 0x50545c,
    sun: [0.4, 0.8, 0.35], sunPower: 2.4, fogDensity: 0.006, bloom: 0.15, exposure: 1, saturation: 0.6, night: false,
    weather: null, camera: { height: 26, tilt: 0.62 },
  },

  // Rows of cells (cell 2): `#` wall, `=` cover, `.` floor. Boxes are mirrored four ways, so no
  // start is nearer the middle than another.
  layout(seed = 1, params = {}) {
    const [W, D] = SIZES[params.size] ?? SIZES.medium
    const random = mulberry32(seed * 7919 + 13)
    const cell = 2
    const g = Array.from({ length: D }, (_, j) => Array.from({ length: W }, (_, i) => (i === 0 || j === 0 || i === W - 1 || j === D - 1 ? "#" : ".")))
    const cx = (W - 1) / 2, cz = (D - 1) / 2
    const at = (i, j) => ({ x: (i + 0.5) * cell - (W * cell) / 2, z: (j + 0.5) * cell - (D * cell) / 2 })

    // Places kept open: the points, the starts.
    const points = [[cx, cz], [cx - W / 4, cz - D / 4], [cx + W / 4, cz - D / 4], [cx - W / 4, cz + D / 4], [cx + W / 4, cz + D / 4]].map(([i, j]) => [Math.round(i), Math.round(j)])
    const starts = [[Math.round(cx), D - 2], [2, 2], [W - 3, 2], [2, D - 3], [W - 3, D - 3], [Math.round(cx), 1 + 1], [1 + 1, Math.round(cz)], [W - 3, Math.round(cz)]]
    const keep = (i, j) => points.some(([pi, pj]) => Math.abs(pi - i) <= 2 && Math.abs(pj - j) <= 2) || starts.some(([si, sj]) => Math.abs(si - i) <= 1 && Math.abs(sj - j) <= 1)
    const density = params.density ?? 0.5
    const boxes = Math.round(4 + density * 6)
    for (let n = 0; n < boxes; n++) {
      const w = 1 + Math.floor(random() * 3), d = 1 + Math.floor(random() * 3)
      const i0 = 2 + Math.floor(random() * (W / 2 - 3 - w)), j0 = 2 + Math.floor(random() * (D / 2 - 3 - d))
      const ch = random() < 0.4 ? "=" : "#"
      for (let j = j0; j < j0 + d; j++) for (let i = i0; i < i0 + w; i++) {
        for (const [a, b] of [[i, j], [W - 1 - i, j], [i, D - 1 - j], [W - 1 - i, D - 1 - j]]) if (!keep(a, b)) g[b][a] = ch
      }
    }
    const rows = g.map((r) => r.join(""))
    const open = []
    for (let j = 1; j < D - 1; j++) for (let i = 1; i < W - 1; i++) if (g[j][i] === "." && !keep(i, j)) open.push([i, j])
    const take = (n) => { const out = []; for (let k = 0; k < n && open.length; k++) out.push(at(...open.splice(Math.floor(random() * open.length), 1)[0])); return out }
    const spots = {
      player: [at(...starts[0])],
      bot: starts.slice(1).map((s) => at(...s)),
      point: points.map((p) => at(...p)),
      center: [at(Math.round(cx), Math.round(cz))],
      item: take(18),
      pickup: take(8),
    }
    // Boxes for build: one per solid cell, merged along rows.
    const walls = []
    rows.forEach((row, j) => {
      for (let i = 0; i < row.length; ) {
        const ch = row[i]
        if (ch !== "#" && ch !== "=") { i++; continue }
        let k = i
        while (k < row.length && row[k] === ch) k++
        const a = at(i, j), b = at(k - 1, j)
        const edge = j === 0 || j === D - 1 || i === 0 || k === W
        walls.push({ x: (a.x + b.x) / 2, z: a.z, w: (k - i) * cell, d: cell, h: ch === "=" ? 1 : edge ? 1.6 : 2.4, kind: ch === "=" ? "cover" : "wall" })
        i = k
      }
    })
    return { cell, rows, spots, size: { w: W * cell, d: D * cell }, walls }
  },

  build({ THREE, layout }) {
    const group = new THREE.Group()
    const { w, d } = layout.size
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(w + 60, d + 60).rotateX(-Math.PI / 2), new THREE.MeshLambertMaterial({ color: 0x8b8f97 }))
    group.add(floor)
    const grid = new THREE.GridHelper(Math.max(w, d), Math.max(w, d) / layout.cell, 0x9da1a8, 0x9da1a8)
    grid.position.y = 0.01
    grid.material.transparent = true
    grid.material.opacity = 0.35
    group.add(grid)
    const box = new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0)
    const white = new THREE.MeshLambertMaterial({ color: 0xf2f2f2 }), low = new THREE.MeshLambertMaterial({ color: 0xd2d4d8 })
    for (const b of layout.walls) {
      const m = new THREE.Mesh(box, b.kind === "cover" ? low : white)
      m.position.set(b.x, 0, b.z)
      m.scale.set(b.w, b.h, b.d)
      group.add(m)
    }
    // A mark: a flat ring on the floor, its colour the game's.
    const ring = new THREE.RingGeometry(0.86, 1, 48).rotateX(-Math.PI / 2)
    const disc = new THREE.CircleGeometry(0.86, 48).rotateX(-Math.PI / 2)
    const mark = (spot, o = {}) => {
      const color = new THREE.Color(o.color ?? 0xffffff)
      const m = new THREE.Group()
      const rim = new THREE.Mesh(ring, new THREE.MeshBasicMaterial({ color }))
      const fillMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.12 })
      const inner = new THREE.Mesh(disc, fillMat)
      m.add(rim, inner)
      m.position.set(spot.x, 0.03, spot.z)
      m.scale.setScalar(o.radius ?? 3)
      group.add(m)
      let pulse = 0, fill = 0
      const paint = () => { rim.material.color.copy(color); fillMat.color.copy(color); fillMat.opacity = 0.12 + fill * 0.3 + pulse * 0.3 }
      return {
        color,
        set: (c) => { color.set(c ?? o.color ?? 0xffffff); paint() },
        fill: (k) => { fill = Math.max(0, Math.min(1, k)); paint() },
        pulse: () => { pulse = 1; paint() },
        update: (dt) => { if (pulse > 0) { pulse = Math.max(0, pulse - dt * 2.5); paint() } },
        remove: () => group.remove(m),
      }
    }
    return { group, update() {}, mark }
  },
}
