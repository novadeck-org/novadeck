// Streets: rainy night city blocks, after NIGHTHAUL's city.js. Wet asphalt that mirrors the neon,
// towers with lit windows and shopfronts, signs, rooftop clutter and beacons, parked cars and
// market stalls for cover, steam from the grates, sky traffic and rain.
// params: { size, density (0..1: how much cover in the streets), height (towers' scale, 1) }
import { createGrid, createRandom, finish } from "./grid.js"
import { partsFor } from "../parts.js"

const AVENUE = 4 // street width in cells

// Splits n cells into street and block bands: [[a, b], ...] are the blocks.
const bands = (rng, n, blockSize) => {
  const inner = n - 2
  const blocks = Math.max(2, Math.round((inner - AVENUE) / (blockSize + AVENUE)))
  let remaining = inner - (blocks + 1) * AVENUE
  const out = []
  let p = 1 + AVENUE
  for (let i = 0; i < blocks; i++) {
    const left = blocks - i
    const s = left === 1 ? remaining : Math.max(4, Math.round(remaining / left + rng.range(-1.5, 1.5)))
    out.push([p, p + s])
    remaining -= s
    p += s + AVENUE
  }
  return out
}

export const layout = (seed = 1, params = {}) => {
  const rng = createRandom(seed * 7919 + 11)
  const g = createGrid(params, { aspect: 0.8 })
  const density = params.density ?? 0.5
  const scale = params.height ?? 1
  // Perimeter: tall at the back, low at the front (the camera looks from +z).
  g.fill(0, 0, g.cols, 1, "#", 10 * scale, "edge")
  g.fill(0, g.depth - 1, g.cols, g.depth, "#", 2.5, "edge")
  g.fill(0, 1, 1, g.depth - 1, "#", 6 * scale, "edge")
  g.fill(g.cols - 1, 1, g.cols, g.depth - 1, "#", 6 * scale, "edge")

  const xs = bands(rng, g.cols, 9), zs = bands(rng, g.depth, 7)
  const blocks = []
  for (let b = 0; b < zs.length; b++) for (let a = 0; a < xs.length; a++) blocks.push({ a, b, kind: "towers" })
  const mid = blocks.reduce((best, k) => {
    const d = Math.abs(k.a - (xs.length - 1) / 2) + Math.abs(k.b - (zs.length - 1) / 2)
    return d < best.d ? { k, d } : best
  }, { k: blocks[0], d: Infinity }).k
  mid.kind = "plaza"
  const others = rng.shuffle(blocks.filter((k) => k !== mid))
  others.slice(0, blocks.length > 10 ? 2 : 1).forEach((k) => (k.kind = "plaza"))
  others.slice(-(blocks.length > 12 ? 2 : 1)).forEach((k) => (k.kind = "market"))

  const buildings = [], plazas = [], props = []
  const tall = () => (rng.range(3.6, 6.8) + (rng.chance(0.15) ? rng.range(1.5, 3) : 0)) * scale
  const prop = (i, j, w, d, kind) => {
    if (!g.free(i, j, i + w, j + d)) return false
    g.fill(i, j, i + w, j + d, "=", kind === "stall" ? 1 : 1.1, kind)
    props.push({ i0: i, j0: j, i1: i + w, j1: j + d, kind, seed: rng.int(0, 1e9) })
    return true
  }
  for (const k of blocks) {
    const [i0, i1] = xs[k.a], [j0, j1] = zs[k.b]
    const w = i1 - i0, d = j1 - j0
    if (k.kind === "plaza") {
      plazas.push({ i0, j0, i1, j1, core: k === mid })
      const ci = i0 + Math.floor(w / 2), cj = j0 + Math.floor(d / 2)
      const oi = Math.max(2, Math.floor(w / 2) - 2), oj = Math.max(2, Math.floor(d / 2) - 2)
      for (const si of [-1, 1]) for (const sj of [-1, 1]) {
        prop(ci + si * oi - (si > 0 ? 1 : 0), cj + sj * oj, 2, 1, "barrier")
        if (rng.chance(0.5 + density * 0.3)) prop(ci + si * 2 - (si > 0 ? 0 : 0), cj + sj * 2 - (sj > 0 ? 0 : 1), 1, 1, "pylon")
      }
    } else if (k.kind === "market") {
      const vertical = rng.chance(0.5)
      const span = vertical ? w : d, len = vertical ? d : w
      for (let a = 1; a < span - 1; a += 3) {
        let c = 1
        while (c < len - 1) {
          const s = Math.min(rng.int(2, 3), len - 1 - c)
          if (s >= 1) vertical ? prop(i0 + a, j0 + c, 1, s, "stall") : prop(i0 + c, j0 + a, s, 1, "stall")
          c += s + rng.int(2, 3)
        }
      }
    } else {
      // Towers: the block split into one to three buildings with alleys between.
      const split = w > 7 && rng.chance(0.7) ? "x" : d > 6 && rng.chance(0.5) ? "z" : null
      const parts = []
      if (split === "x") { const s = i0 + rng.int(3, w - 5); parts.push([i0, j0, s, j1], [s + 2, j0, i1, j1]) }
      else if (split === "z") { const s = j0 + rng.int(2, d - 4); parts.push([i0, j0, i1, s], [i0, s + 2, i1, j1]) }
      else parts.push([i0, j0, i1, j1])
      for (const [a0, b0, a1, b1] of parts) {
        if (a1 - a0 < 2 || b1 - b0 < 2) continue
        const h = tall()
        g.fill(a0, b0, a1, b1, "#", h, "building")
        buildings.push({ i0: a0, j0: b0, i1: a1, j1: b1, h, seed: rng.int(0, 1e9) })
      }
    }
  }
  // Parked cars and barriers along the avenues: cover in the open.
  const cars = Math.round((g.cols * g.depth) / 120 * (0.4 + density))
  for (let n = 0, tries = 0; n < cars && tries < cars * 30; tries++) {
    const along = rng.chance(0.5)
    const i = rng.int(2, g.cols - 4), j = rng.int(2, g.depth - 4)
    if (prop(i, j, along ? 2 : 1, along ? 1 : 2, rng.chance(0.8) ? "car" : "barrier")) n++
  }
  for (const b of buildings) b.h = g.height(b.i0, b.j0)
  // Objective places: the plazas' middles, then the widest crossings.
  const point = plazas.map((p) => g.centre(Math.floor((p.i0 + p.i1) / 2), Math.floor((p.j0 + p.j1) / 2)))
  const crossings = []
  for (let b = 0; b <= zs.length; b++) for (let a = 0; a <= xs.length; a++) {
    const i = a === 0 ? 1 + AVENUE / 2 : xs[a - 1][1] + AVENUE / 2
    const j = b === 0 ? 1 + AVENUE / 2 : zs[b - 1][1] + AVENUE / 2
    if (a > 0 && a < xs.length && b > 0 && b < zs.length) crossings.push(g.centre(i - 0.5, j - 0.5))
  }
  rng.shuffle(crossings)
  while (point.length < 5 && crossings.length) point.push(crossings.pop())
  return finish(g, rng, { setting: "streets", seed, buildings, plazas, props, xs, zs }, { point: point.slice(0, 6) })
}

const ACCENTS = [0x00e5ff, 0xff2bd6, 0xffb000, 0x8b5cff, 0x29ffa8, 0xff3b5c]

export const look = {
  sky: 0x05020f, horizon: 0x2a0d55, fog: 0x0e0620, ground: 0x0b0716,
  accent: 0xff2bd6, accent2: 0x00e5ff, light: 0x69d9ff, shadow: 0x0d0524,
  sun: [-0.6, 1, 0.5], sunPower: 1.5, fogDensity: 0.012, bloom: 0.72, exposure: 1.1, saturation: 1.12, night: true,
  hemi: [0x7a78ff, 0x220a2e, 1.5], rim: [0xff3fbf, 1.3],
  weather: "rain", camera: { height: 24, tilt: 0.62 },
}

export const build = ({ THREE, stage, layout: L, params = {} }) => {
  const P = partsFor(THREE)
  const rng = createRandom((L.seed ?? 1) * 31 + 5)
  const group = new THREE.Group()
  const W = L.size.w, D = L.size.d, cell = L.cell
  const X = (i) => i * cell - W / 2, Z = (j) => j * cell - D / 2
  const light = P.createLightmap(W, D, { px: 640, margin: 20 })

  // ---- towers (the arena's and the skyline's), one draw call
  const facade = P.worldMaterial({
    vary: "attribute vec4 aRect; attribute vec3 aInfo; attribute vec3 aAccent; varying vec4 vRect; varying vec3 vInfo; varying vec3 vAccent;",
    copy: "vRect = aRect; vInfo = aInfo; vAccent = aAccent;",
    head: P.CUTOUT,
    main: FACADE,
  })
  const geos = []
  const signs = [], roofBits = [], blinkers = []
  for (const b of L.buildings) {
    const x0 = X(b.i0), z0 = Z(b.j0), x1 = X(b.i1), z1 = Z(b.j1)
    const accent = ACCENTS[b.seed % ACCENTS.length]
    geos.push(P.facadeBox(x0, z0, x1, z1, 0, b.h, [b.h, (b.seed % 1000) / 37, 0], accent))
    const w = x1 - x0, d = z1 - z0
    if (b.h > 5 && w > 7 && d > 7 && rng.chance(0.55)) {
      const ix = rng.range(1.4, w * 0.28), iz = rng.range(1.4, d * 0.28), top = b.h + rng.range(0.8, 1.8)
      geos.push(P.facadeBox(x0 + ix, z0 + iz, x1 - ix, z1 - iz, b.h, top, [top, (b.seed % 997) / 31, 0], accent))
    } else {
      const n = rng.int(1, Math.max(1, Math.floor((w * d) / 26)))
      for (let i = 0; i < n; i++) roofBits.push({ x: rng.range(x0 + 1.1, x1 - 1.1), z: rng.range(z0 + 1.1, z1 - 1.1), y: b.h, kind: rng.int(0, 2), rot: rng() * 6.28 })
    }
    if (rng.chance(0.4)) blinkers.push({ x: rng.range(x0 + 0.5, x1 - 0.5), z: z0 + 0.6, y: b.h, len: rng.range(1.4, 3.4) })
    const faces = [
      { nx: 0, nz: 1, x: (a) => x0 + a, z: () => z1, len: w, p: 0.85 },
      { nx: 1, nz: 0, x: () => x1, z: (a) => z0 + a, len: d, p: 0.45 },
      { nx: -1, nz: 0, x: () => x0, z: (a) => z0 + a, len: d, p: 0.45 },
      { nx: 0, nz: -1, x: (a) => x0 + a, z: () => z0, len: w, p: 0.2 },
    ]
    for (const f of faces) {
      if (f.len < 4 || !rng.chance(f.p)) continue
      const a = rng.range(1.8, f.len - 1.8)
      signs.push({ x: f.x(a), z: f.z(a), nx: f.nx, nz: f.nz, color: rng.pick(ACCENTS), vertical: rng.chance(0.4), h: b.h, room: f.len })
    }
    // shopfront spill on the pavement
    for (let u = 2; u < w - 1; u += 4) {
      if (rng.chance(0.6)) light.splat(x0 + u, z1 + 0.9, rng.range(2.4, 4.2), rng.pick(ACCENTS), 0.36)
      if (rng.chance(0.35)) light.splat(x0 + u, z0 - 0.9, rng.range(2, 3.4), rng.pick(ACCENTS), 0.26)
    }
    for (let u = 2; u < d - 1; u += 4) {
      if (rng.chance(0.4)) light.splat(x1 + 0.9, z0 + u, rng.range(2, 3.8), rng.pick(ACCENTS), 0.3)
      if (rng.chance(0.4)) light.splat(x0 - 0.9, z0 + u, rng.range(2, 3.8), rng.pick(ACCENTS), 0.3)
    }
  }
  // the arena's own edge: a ring of towers, tall at the back
  for (const wall of L.walls.filter((w) => w.kind === "edge")) {
    geos.push(P.facadeBox(wall.x - wall.w / 2, wall.z - wall.d / 2, wall.x + wall.w / 2, wall.z + wall.d / 2, 0, wall.h, [wall.h, rng() * 27, 0], rng.pick(ACCENTS)))
  }
  // the skyline beyond: blocks of towers out into the haze
  for (let n = 0; n < 150; n++) {
    const side = rng.int(0, 3)
    const along = side < 2 ? rng.range(-W / 2 - 30, W / 2 + 30) : rng.range(-D / 2 - 30, D / 2 + 30)
    const out = rng.range(2, 34), w = rng.range(5, 12)
    const x = side === 2 ? -W / 2 - out - w : side === 3 ? W / 2 + out : along
    const z = side === 0 ? -D / 2 - out - w : side === 1 ? D / 2 + out : along
    if (x + w > -W / 2 && x < W / 2 && z + w > -D / 2 && z < D / 2) continue
    const h = side === 1 ? rng.range(1, 3) : rng.range(4, 16)
    geos.push(P.facadeBox(x, z, x + w, z + w, -2, h, [h, rng() * 27, 0], rng.pick(ACCENTS)))
  }
  group.add(new THREE.Mesh(P.mergeGeometries(geos), facade))
  for (const g of geos) g.dispose()

  // ---- signs
  for (const s of signs) {
    const word = s.vertical ? rng.pick(P.WORDS_JP) : rng.pick(P.WORDS)
    let height = s.vertical ? Math.max(1.6, Math.min(s.h - 1.2, rng.range(2.4, 4.2))) : rng.range(0.85, 1.3)
    const m = P.signMesh(word, s.color, { height, vertical: s.vertical })
    const width = m.geometry.parameters.width
    if (!s.vertical && width > s.room - 1) m.scale.setScalar((s.room - 1) / width)
    const y = s.vertical ? Math.min(s.h - height / 2 - 0.3, rng.range(2.4 + height / 2, 2.6 + height / 2 + 1.5)) : rng.range(2.8, Math.max(2.9, Math.min(s.h - 0.9, 4.8)))
    m.position.set(s.x + s.nx * 0.12, y, s.z + s.nz * 0.12)
    m.rotation.y = Math.atan2(s.nx, s.nz)
    m.userData.phase = rng() * 100
    m.userData.broken = rng.chance(0.08)
    group.add(m)
    light.splat(s.x + s.nx * 1.8, s.z + s.nz * 1.8, rng.range(3.4, 6), s.color, 0.5)
  }
  const flickers = group.children.filter((o) => o.userData.base !== undefined || o.material?.userData?.base)

  // ---- rooftop clutter and beacons
  const clutterMat = new THREE.MeshLambertMaterial({ color: 0x232038, emissive: 0x07060d })
  const dummy = new THREE.Object3D()
  ;[
    new THREE.BoxGeometry(1.6, 0.7, 1.1).translate(0, 0.35, 0),
    new THREE.CylinderGeometry(0.7, 0.7, 1.4, 10).translate(0, 0.7, 0),
    new THREE.CylinderGeometry(0.9, 0.9, 0.35, 14).translate(0, 0.18, 0),
  ].forEach((geo, kind) => {
    const list = roofBits.filter((r) => r.kind === kind)
    if (!list.length) return
    const mesh = new THREE.InstancedMesh(geo, clutterMat, list.length)
    list.forEach((r, i) => { dummy.position.set(r.x, r.y, r.z); dummy.rotation.set(0, r.rot, 0); dummy.updateMatrix(); mesh.setMatrixAt(i, dummy.matrix) })
    group.add(mesh)
  })
  const beacons = []
  const beaconMat = new THREE.MeshBasicMaterial({ color: P.hdr(0xff2244, 3) })
  const mastGeo = new THREE.CylinderGeometry(0.04, 0.07, 1, 5).translate(0, 0.5, 0), bulb = new THREE.SphereGeometry(0.13, 8, 6)
  for (const a of blinkers) {
    const m = new THREE.Mesh(mastGeo, clutterMat)
    m.position.set(a.x, a.y, a.z)
    m.scale.y = a.len
    const l = new THREE.Mesh(bulb, beaconMat)
    l.position.set(a.x, a.y + a.len, a.z)
    group.add(m, l)
  }
  beacons.push(beaconMat)

  // ---- street props: cars, barriers, pylons, stalls
  const dark = new THREE.MeshLambertMaterial({ color: 0x201d33, emissive: 0x0a0814 })
  const neonMats = new Map()
  const neon = (color, k = 2) => {
    const key = `${color}:${k}`
    if (!neonMats.has(key)) neonMats.set(key, new THREE.MeshBasicMaterial({ color: P.hdr(color, k) }))
    return neonMats.get(key)
  }
  const paints = [0x2a2f55, 0x43204f, 0x16404a, 0x4a3018, 0x25252f].map((c) => new THREE.MeshLambertMaterial({ color: c, emissive: 0x070610 }))
  const props = new THREE.Group()
  const bx = P.box
  for (const p of L.props) {
    const x0 = X(p.i0), z0 = Z(p.j0), x1 = X(p.i1), z1 = Z(p.j1)
    const w = x1 - x0, d = z1 - z0, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2
    const r = createRandom(p.seed)
    const color = r.pick(ACCENTS)
    if (p.kind === "car") {
      const along = w >= d, L0 = Math.max(w, d) - 0.3
      const car = new THREE.Group()
      car.position.set(cx, 0, cz)
      car.rotation.y = along ? 0 : Math.PI / 2
      bx(r.pick(paints), L0, 0.55, 1.6, 0, 0.62, 0, car)
      bx(dark, L0 * 0.52, 0.46, 1.42, -0.15, 1.1, 0, car)
      bx(neon(0x7fdcff, 0.5), L0 * 0.54, 0.1, 1.44, -0.15, 1.14, 0, car)
      bx(neon(color, 2.2), L0 * 0.86, 0.06, 1.66, 0, 0.36, 0, car)
      for (const z of [-0.52, 0.52]) {
        bx(neon(0xe8f6ff, 2.4), 0.06, 0.14, 0.32, L0 / 2 + 0.01, 0.68, z, car)
        bx(neon(0xff2244, 2.4), 0.06, 0.12, 0.4, -L0 / 2 - 0.01, 0.68, z, car)
      }
      props.add(car)
      light.splat(cx, cz, 3, color, 0.35)
    } else if (p.kind === "barrier") {
      bx(dark, w - 0.2, 1.05, d - 0.2, cx, 0.52, cz, props)
      const amber = neon(0xffb000, 1.1)
      for (const s of [-1, 1]) {
        bx(amber, w - 0.2, 0.07, 0.09, cx, 1.08, cz + s * (d / 2 - 0.14), props)
        bx(amber, 0.09, 0.07, d - 0.2, cx + s * (w / 2 - 0.14), 1.08, cz, props)
      }
      const stripe = neon(0xffb000, 0.45)
      for (let u = 0.45; u < w - 0.4; u += 0.7) bx(stripe, 0.24, 0.5, 0.04, x0 + u, 0.58, z1 - 0.08, props).rotation.z = -0.5
      light.splat(cx, cz, 2.6, 0xffb000, 0.2)
    } else if (p.kind === "pylon") {
      bx(dark, w - 0.5, 2.1, d - 0.5, cx, 1.05, cz, props)
      for (const y of [0.5, 1.15, 1.8]) bx(neon(0x00e5ff, 1.2), w - 0.46, 0.07, d - 0.46, cx, y, cz, props)
      bx(dark, w - 0.7, 0.3, d - 0.7, cx, 2.25, cz, props)
      light.splat(cx, cz, 4, 0x00e5ff, 0.4)
    } else {
      bx(dark, w - 0.2, 0.92, d - 0.2, cx, 0.46, cz, props)
      bx(neon(color, 0.8), w - 0.35, 0.08, d - 0.35, cx, 0.96, cz, props)
      const n = Math.max(2, Math.round(Math.max(w, d) / 0.7))
      const canopy = [new THREE.MeshLambertMaterial({ color: new THREE.Color(color).multiplyScalar(0.34) }), dark]
      for (let i = 0; i < n; i++) {
        const t = (i + 0.5) / n
        if (w >= d) bx(canopy[i % 2], w / n, 0.1, d + 0.2, x0 + t * w, 2.0, cz, props)
        else bx(canopy[i % 2], w + 0.2, 0.1, d / n, cx, 2.0, z0 + t * d, props)
      }
      for (let i = 0; i < Math.max(w, d) / 2; i++) {
        const lx = w >= d ? x0 + 1 + i * 2 : x1, lz = w >= d ? z1 : z0 + 1 + i * 2
        bx(neon(r.chance(0.5) ? 0xff5a36 : color, 2.4), 0.26, 0.34, 0.26, lx, 1.68, lz, props)
      }
      light.splat(cx, cz + 0.8, 3.4, color, 0.42)
    }
  }
  group.add(P.mergeByMaterial(props))

  // ---- lamps and plazas pool colour on the asphalt
  const open = []
  L.rows.forEach((row, j) => { for (let i = 0; i < row.length; i++) if (row[i] === ".") open.push([i, j]) })
  for (let n = 0; n < Math.round(open.length / 18); n++) {
    const [i, j] = rng.pick(open)
    light.splat(X(i + 0.5), Z(j + 0.5), rng.range(5, 9), rng.pick([0x5a4dff, 0x00a8ff, 0xff3fbf, 0xff9a3c]), rng.range(0.12, 0.26))
  }
  for (const p of L.plazas) light.splat((X(p.i0) + X(p.i1)) / 2, (Z(p.j0) + Z(p.j1)) / 2, 12, p.core ? 0x00b4ff : 0x7a3dff, 0.32)

  // ---- the ground: wet asphalt, kerbs, markings, plazas, puddles that mirror the light map
  const occ = new Uint8Array(L.cols * L.depth)
  L.rows.forEach((row, j) => { for (let i = 0; i < row.length; i++) occ[j * L.cols + i] = row[i] === "#" ? 255 : row[i] === "=" ? 140 : 0 })
  const occTex = new THREE.DataTexture(occ, L.cols, L.depth, THREE.RedFormat)
  occTex.magFilter = occTex.minFilter = THREE.LinearFilter
  occTex.needsUpdate = true
  // painted markings (lane dashes, zebras, plaza borders) as a texture rather than shader loops
  const paint = document.createElement("canvas")
  const pxu = 6
  paint.width = W * pxu; paint.height = D * pxu
  const pg = paint.getContext("2d")
  pg.fillStyle = "#000"; pg.fillRect(0, 0, paint.width, paint.height)
  const mids = (list, n) => { const out = []; let prev = 1; for (const [a, b] of list) { out.push((prev + a) / 2); prev = b } out.push((prev + n - 1) / 2); return out }
  const mx = mids(L.xs, L.cols), mz = mids(L.zs, L.depth)
  pg.fillStyle = "rgb(255,0,0)"
  for (const m of mx) for (let z = 0; z < D; z += 3.2) pg.fillRect((m * cell - 0.08) * pxu, z * pxu, 0.16 * pxu, 1.6 * pxu)
  for (const m of mz) for (let x = 0; x < W; x += 3.2) pg.fillRect(x * pxu, (m * cell - 0.08) * pxu, 1.6 * pxu, 0.16 * pxu)
  pg.fillStyle = "rgb(150,0,0)"
  for (const [a] of L.xs.concat([[L.cols - 1]])) for (const m of mz) {
    for (let k = -3; k < 3; k++) pg.fillRect((a * cell - 2.6) * pxu, (m * cell + k * 0.9) * pxu, 1.6 * pxu, 0.45 * pxu)
  }
  pg.fillStyle = "rgb(0,255,0)"
  pg.strokeStyle = "rgb(0,255,0)"; pg.lineWidth = 0.18 * pxu
  for (const p of L.plazas) {
    pg.strokeRect((p.i0 * cell + 0.5) * pxu, (p.j0 * cell + 0.5) * pxu, ((p.i1 - p.i0) * cell - 1) * pxu, ((p.j1 - p.j0) * cell - 1) * pxu)
  }
  pg.fillStyle = "rgb(0,0,255)"
  for (const p of L.plazas) pg.fillRect(p.i0 * cell * pxu, p.j0 * cell * pxu, (p.i1 - p.i0) * cell * pxu, (p.j1 - p.j0) * cell * pxu)
  const paintTex = new THREE.CanvasTexture(paint)
  paintTex.colorSpace = THREE.NoColorSpace
  paintTex.flipY = false

  const lightTex = light.texture()
  const groundMat = P.worldMaterial({
    uniforms: { uOcc: { value: occTex }, uPaint: { value: paintTex }, uSize: { value: new THREE.Vector2(W, D) }, ...light.uniforms(lightTex) },
    head: `${P.LIGHT_GLSL}\n${GROUND_HEAD}`,
    main: GROUND,
  })
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(W + 140, D + 140).rotateX(-Math.PI / 2), groundMat)
  group.add(ground)

  // ---- weather, traffic, steam
  const rain = P.createWeather(params.weather === null ? null : "rain", { count: stage?.quality === "low" ? 1400 : 2600, color: 0x5a80d8, strength: 0.2, box: [70, 30, 60] })
  if (rain) group.add(rain)
  const traffic = makeTraffic(THREE, P, rng, W, D, mz.map((m) => m * cell - D / 2), mx.map((m) => m * cell - W / 2))
  group.add(traffic.group)
  const vents = []
  for (let n = 0; n < 8; n++) {
    const [i, j] = rng.pick(open)
    const x = X(i + 0.5), z = Z(j + 0.5)
    const puffs = []
    for (let k = 0; k < 3; k++) {
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: P.glowTexture(), color: 0x5c6a99, transparent: true, opacity: 0.1, depthWrite: false, blending: THREE.AdditiveBlending }))
      group.add(sp)
      puffs.push({ sp, t: k / 3 })
    }
    const grate = P.floorGlow(0x2a3560, 1.8, 0.4)
    grate.position.set(x, 0.04, z)
    group.add(grate)
    vents.push({ x, z, puffs })
  }

  const markStyle = { shape: "ring", base: 0x0a0716, column: 18 }
  return {
    group,
    update(dt, t) {
      P.tick(stage, t)
      traffic.update(dt)
      for (const f of flickers) {
        const m = f.material, u = f.userData
        let k = 0.93 + 0.07 * Math.sin(t * 13 + u.phase)
        if (u.broken) k = Math.sin(t * 31 + u.phase) + Math.sin(t * 7.3 + u.phase * 2) > 0.2 ? 1 : 0.25
        m.color.setScalar(m.userData.base * k)
      }
      beaconMat.color.setRGB(Math.sin(t * 2.4) > 0.75 ? 4 : 0.25, 0.02, 0.05)
      for (const v of vents) for (const p of v.puffs) {
        p.t = (p.t + dt * 0.28) % 1
        p.sp.position.set(v.x + p.t * 1.6, 0.3 + p.t * 4.2, v.z)
        p.sp.scale.setScalar(1.2 + p.t * 3.8)
        p.sp.material.opacity = 0.13 * Math.sin(p.t * Math.PI)
      }
    },
    mark: (spot, opts = {}) => {
      const m = P.createMark(spot, opts, markStyle)
      group.add(m.object)
      return m
    },
  }
}

const makeTraffic = (THREE, P, rng, W, D, lanesZ, lanesX) => {
  const group = new THREE.Group()
  const cars = []
  const geo = new THREE.BoxGeometry(2.2, 0.35, 0.9)
  const body = new THREE.MeshBasicMaterial({ color: 0x0b0a16 })
  const strip = new THREE.BoxGeometry(0.15, 0.2, 0.8)
  const trail = new THREE.PlaneGeometry(6, 0.35).rotateX(-Math.PI / 2)
  const head = new THREE.MeshBasicMaterial({ color: P.hdr(0xcfe8ff, 1.4) })
  for (let i = 0; i < 8; i++) {
    const car = new THREE.Group()
    const color = rng.pick([0x00e5ff, 0xff2bd6, 0xffb000])
    car.add(new THREE.Mesh(geo, body))
    const h = new THREE.Mesh(strip, head)
    h.position.x = 1.15
    const tail = new THREE.Mesh(strip, new THREE.MeshBasicMaterial({ color: P.hdr(color, 1.6) }))
    tail.position.x = -1.15
    const tr = new THREE.Mesh(trail, P.additive(color, 0.1, { map: P.glowTexture() }))
    tr.position.x = -4
    car.add(h, tail, tr)
    const axis = i % 2, dir = rng.chance(0.5) ? 1 : -1
    car.rotation.y = axis === 0 ? (dir > 0 ? 0 : Math.PI) : dir > 0 ? -Math.PI / 2 : Math.PI / 2
    group.add(car)
    const span = (axis === 0 ? W : D) + 60
    cars.push({ car, axis, dir, lane: rng.pick(axis === 0 ? lanesZ : lanesX) + rng.range(-0.8, 0.8), pos: rng() * span, span, speed: rng.range(13, 24), y: rng.range(5.2, 6.6) })
  }
  return {
    group,
    update(dt) {
      for (const c of cars) {
        c.pos = (c.pos + c.speed * dt) % c.span
        const along = (c.dir > 0 ? c.pos : c.span - c.pos) - c.span / 2
        if (c.axis === 0) c.car.position.set(along, c.y, c.lane)
        else c.car.position.set(c.lane, c.y, along)
      }
    },
  }
}

// NIGHTHAUL's building shader: plated roofs with a neon lip and skylights; facades with lit
// windows in three grid styles, a shopfront band at street level, neon seams and a crown line.
const FACADE = /* glsl */ `
  cutout(1.2);
  float h = vInfo.x, seed = vInfo.y;
  if (vN.y > 0.5) {
    vec2 lp = vW.xz - vRect.xy, size = vRect.zw - vRect.xy;
    float edge = min(min(lp.x, size.x - lp.x), min(lp.y, size.y - lp.y));
    float n = vnoise(vW.xz * 0.7 + seed);
    vec2 plate = abs(fract(vW.xz / 2.0 + seed * 0.37) - 0.5);
    float seam = smoothstep(0.47, 0.5, max(plate.x, plate.y));
    col = vec3(0.016, 0.015, 0.032) * (0.75 + n * 0.6) - seam * 0.006;
    col += vec3(0.02, 0.018, 0.04) * (1.0 - smoothstep(0.25, 0.9, edge));
    float lip = 1.0 - smoothstep(0.06, 0.17, abs(edge - 0.14));
    float lit = step(0.28, fract(seed * 7.13));
    col += vAccent * lip * (0.12 + 0.62 * lit);
    col += vAccent * exp(-edge * 1.4) * 0.05 * lit;
    vec2 cell = floor(vW.xz / 3.0);
    float r = hash12(cell + seed);
    vec2 f = fract(vW.xz / 3.0) - 0.5;
    if (r > 0.86 && edge > 1.2) {
      float bx = step(abs(f.x), 0.24) * step(abs(f.y), 0.14);
      float slat = step(0.5, fract(f.y * 18.0));
      col = mix(col, mix(vec3(0.02, 0.03, 0.05), vec3(0.18, 0.42, 0.55), slat * step(0.93, r)), bx);
    }
  } else {
    float u = abs(vN.x) > 0.5 ? vW.z : vW.x;
    float face = vN.x * 1.3 + vN.z * 2.7;
    float v = vW.y;
    float style = fract(seed * 3.71 + 0.1);
    vec2 grid = style < 0.33 ? vec2(1.0, 1.15) : style < 0.66 ? vec2(2.4, 0.9) : vec2(0.62, 1.5);
    vec2 cell = floor(vec2(u / grid.x, (v - 2.6) / grid.y));
    vec2 f = fract(vec2(u / grid.x, (v - 2.6) / grid.y));
    float win = step(0.16, f.x) * step(f.x, 0.84) * step(0.22, f.y) * step(f.y, 0.76);
    float r = hash12(cell + seed + face * 13.0);
    float flick = step(0.995, hash12(cell + floor(uTime * 3.0))) * 0.6;
    float on = step(0.72, r) + flick;
    vec3 warm = vec3(1.0, 0.58, 0.24), cool = vec3(0.35, 0.75, 1.0);
    vec3 lightCol = r > 0.93 ? vAccent : (hash12(cell.yx + seed) > 0.5 ? warm : cool);
    col = vec3(0.022, 0.018, 0.042) * (0.7 + 0.6 * vnoise(vec2(u * 0.4, v * 0.4) + seed));
    col *= 1.0 - 0.25 * step(0.92, f.y);
    float above = step(2.6, v) * step(v, h - 0.5);
    col += win * above * (vec3(0.012, 0.018, 0.034) + on * lightCol * (0.22 + 0.55 * hash12(cell * 1.7 + seed)));
    if (v < 2.6) {
      float shop = floor(u / 4.0);
      float sr = hash12(vec2(shop, seed + face));
      float sf = fract(u / 4.0);
      float glass = step(0.08, sf) * step(sf, 0.92) * step(0.25, v) * step(v, 1.9);
      vec3 sc = sr > 0.66 ? vec3(0.1, 0.65, 0.8) : sr > 0.4 ? vec3(0.85, 0.12, 0.6) : vec3(0.9, 0.5, 0.14);
      float shutter = 0.75 + 0.25 * step(0.4, fract(v * 4.0));
      col += glass * sc * step(0.3, sr) * (0.16 + 0.3 * (1.0 - v / 2.0)) * shutter;
      float awning = 1.0 - smoothstep(0.03, 0.09, abs(v - 2.25));
      col += awning * sc * 0.9 * step(0.55, sr);
    }
    float len = abs(vN.x) > 0.5 ? vRect.w - vRect.y : vRect.z - vRect.x;
    float lu = u - (abs(vN.x) > 0.5 ? vRect.y : vRect.x);
    float corner = min(lu, len - lu);
    float seam = (1.0 - smoothstep(0.03, 0.1, abs(corner - 0.22))) * step(0.62, fract(seed * 11.9 + face));
    col += vAccent * seam * 0.65;
    float crown = 1.0 - smoothstep(0.03, 0.12, abs(v - (h - 0.18)));
    col += vAccent * crown * 0.35;
    col += vAccent * exp(-max(v, 0.0) * 0.9) * 0.025;
    col *= vN.z > 0.5 ? 1.0 : 0.72;
    col *= 0.55 + 0.45 * smoothstep(0.0, 2.0, v + 0.6);
  }
`

const GROUND_HEAD = /* glsl */ `
  uniform sampler2D uOcc; uniform sampler2D uPaint; uniform vec2 uSize;
  float ripple(vec2 p) {
    vec2 c = floor(p), f = fract(p) - 0.5;
    float r = hash12(c);
    vec2 off = vec2(hash12(c + 3.1), hash12(c + 7.7)) * 0.5 - 0.25;
    float t = fract(uTime * (0.8 + r * 0.7) + r * 11.0);
    float d = length(f - off);
    return (1.0 - smoothstep(0.0, 0.035, abs(d - t * 0.38))) * (1.0 - t);
  }
`
const GROUND = /* glsl */ `
  vec2 p = vW.xz;
  vec2 uv = p / uSize + 0.5;
  float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
  float grain = vnoise(p * 5.0);
  float puddle = smoothstep(0.46, 0.66, fbm(p * 0.13 + 3.0));
  col = vec3(0.0115, 0.0105, 0.023) * (0.75 + grain * 0.5);
  float occ = texture2D(uOcc, uv).r * inside;
  float wide = 0.0;
  for (int i = 0; i < 6; i++) {
    float a = float(i) * 1.0472;
    wide += texture2D(uOcc, uv + vec2(cos(a), sin(a)) * 2.2 / uSize).r;
  }
  wide = wide / 6.0 * inside;
  float kerb = smoothstep(0.05, 0.12, wide);
  vec2 tile = abs(fract(p) - 0.5);
  float joint = smoothstep(0.44, 0.5, max(tile.x, tile.y));
  col = mix(col, vec3(0.02, 0.017, 0.035) * (0.8 + grain * 0.4) - joint * 0.008, kerb);
  col += (1.0 - smoothstep(0.0, 0.025, abs(wide - 0.07))) * vec3(0.018, 0.02, 0.045);
  vec3 paint = texture2D(uPaint, uv).rgb * inside;
  if (paint.b > 0.5) {
    vec2 g = abs(fract(p / 3.0) - 0.5);
    col = vec3(0.017, 0.015, 0.032) * (0.8 + grain * 0.4) - smoothstep(0.46, 0.5, max(g.x, g.y)) * 0.008;
  }
  col += vec3(0.02, 0.25, 0.35) * paint.g * 0.9;
  col += vec3(0.075, 0.07, 0.11) * paint.r * (0.5 + 0.5 * grain) * (1.0 - kerb);
  vec2 wob = vec2(vnoise(p * 2.3 + uTime * 0.35), vnoise(p * 2.3 - uTime * 0.3)) - 0.5;
  vec3 diff = lightAt(p);
  vec3 refl = vec3(0.0); float total = 0.0;
  for (int i = 0; i < 5; i++) {
    float k = float(i), w = 1.0 - k / 5.0;
    refl += lightAt(p + vec2(wob.x * 0.7, -k * 1.0 + wob.y * 0.5)) * w;
    total += w;
  }
  refl /= total;
  col += diff * diff * 0.42 * (0.6 + grain * 0.6);
  float streak = 0.55 + 0.9 * smoothstep(0.3, 0.8, vnoise(vec2(p.x * 3.2, p.y * 0.35) + wob * 1.5));
  col += refl * refl * puddle * streak * 0.85;
  col *= 1.0 - puddle * 0.12;
  float rip = ripple(p * 1.1) + ripple(p * 1.7 + 4.3);
  col += rip * (puddle * 0.8 + 0.2) * (vec3(0.025, 0.03, 0.06) + diff * 0.18);
  col *= 1.0 - smoothstep(0.0, 0.55, wide) * 0.72;
  col *= 1.0 - smoothstep(0.15, 0.6, occ) * 0.5;
`

export default { name: "streets", label: "Streets", look, layout, build }
