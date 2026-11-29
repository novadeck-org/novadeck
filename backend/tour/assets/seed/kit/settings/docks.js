// Docks: a flooded harbour at night in the fog. Black water that mirrors the sodium lamps,
// concrete quays and piers, stacked shipping containers, gantry cranes with red lights high
// above, bollards and crates, a freighter's hull looming past the edge, a drizzle.
// The water is `=` (stops running, not sight or shots): a game may make it a fall.
// params: { size, density (0..1: how many containers), piers (2..6) }
import { createGrid, createRandom, finish } from "./grid.js"
import { partsFor } from "../parts.js"

export const layout = (seed = 1, params = {}) => {
  const rng = createRandom(seed * 3571 + 17)
  const g = createGrid(params, { aspect: 0.8 })
  const density = params.density ?? 0.5
  g.fill(1, 1, g.cols - 1, g.depth - 1, "=", 0, "water")
  const land = (i0, j0, i1, j1, kind = "quay") => g.fill(i0, j0, i1, j1, ".", 0, kind)
  const qa = rng.int(4, 5), qb = rng.int(4, 6)
  land(1, 1, g.cols - 1, 1 + qa)
  land(1, g.depth - 1 - qb, g.cols - 1, g.depth - 1)
  // piers out from both quays, alternating, and a container island in the middle
  const piers = []
  const n = Math.max(2, Math.min(6, Math.round(params.piers ?? (g.cols - 4) / 9)))
  const step = (g.cols - 4) / n
  for (let k = 0; k < n; k++) {
    const w = rng.int(3, 4)
    const i0 = Math.round(2 + step * k + rng.range(1, step - w - 1))
    const fromTop = k % 2 === 0
    const len = Math.round((g.depth - qa - qb - 2) * rng.range(0.55, 0.72))
    const j0 = fromTop ? 1 + qa : g.depth - 1 - qb - len
    land(i0, j0, i0 + w, j0 + len, "pier")
    piers.push({ i0, j0, i1: i0 + w, j1: j0 + len, fromTop })
  }
  const ci = Math.floor(g.cols / 2), cj = Math.floor(g.depth / 2)
  const isle = { i0: ci - rng.int(4, 6), j0: cj - 2, i1: ci + rng.int(4, 6), j1: cj + 2 }
  land(isle.i0, isle.j0, isle.i1, isle.j1, "isle")
  // pontoon walkways across the water: each pier to the island's row where it can
  for (const p of piers) {
    const j = Math.min(Math.max(cj - 1, p.j0 + 1), p.j1 - 2)
    if (j < p.j0 || j + 2 > p.j1) continue
    const [a, b] = p.i1 <= isle.i0 ? [p.i1, isle.i0] : p.i0 >= isle.i1 ? [isle.i1, p.i0] : [0, 0]
    if (b - a > 0 && b - a < 14) for (let i = a; i < b; i++) for (let jj = j; jj < j + 2; jj++) if (g.get(i, jj) === "=") g.set(i, jj, ".", 0, "pontoon")
  }
  // and two pontoons from the island to the quays, so everything joins up
  for (const up of [true, false]) {
    const i = rng.int(isle.i0 + 1, isle.i1 - 3)
    const [a, b] = up ? [1 + qa, isle.j0] : [isle.j1, g.depth - 1 - qb]
    for (let j = a; j < b; j++) for (let ii = i; ii < i + 2; ii++) if (g.get(ii, j) === "=") g.set(ii, j, ".", 0, "pontoon")
  }
  // cranes on the quays: four legs, the gantry high over a lane
  const cranes = []
  for (const [j0, j1] of [[1, 1 + qa], [g.depth - 1 - qb, g.depth - 1]]) {
    for (let k = 0, tries = 0; k < 2 && tries < 30; tries++) {
      const i = rng.int(3, g.cols - 8)
      if (cranes.some((c) => Math.abs(c.i0 - i) < 9)) continue
      const a = j0, b = j1 - 1
      if (b - a < 3) continue
      for (const [ii, jj] of [[i, a], [i + 4, a], [i, b], [i + 4, b]]) g.set(ii, jj, "#", 10, "crane")
      cranes.push({ i0: i, i1: i + 5, j0: a, j1: b + 1 })
      k++
    }
  }
  // containers: stacks on the quays, the piers and the island, lanes left between
  const boxes = []
  const tryBox = (i, j, w, d, stack) => {
    if (!g.free(i, j, i + w, j + d)) return false
    for (let jj = j - 1; jj <= j + d; jj++) for (let ii = i - 1; ii <= i + w; ii++) if (g.kindAt(ii, jj) === "crane" || g.kindAt(ii, jj) === "pontoon") return false
    g.fill(i, j, i + w, j + d, "#", 2.6 * stack, "container")
    boxes.push({ i0: i, j0: j, i1: i + w, j1: j + d, stack, seed: rng.int(0, 1e9) })
    return true
  }
  const want = Math.round((g.cols * g.depth) / 55 * (0.5 + density))
  for (let k = 0, tries = 0; k < want && tries < want * 25; tries++) {
    const along = rng.chance(0.65)
    const w = along ? 3 : 1, d = along ? 1 : 3
    const i = rng.int(2, g.cols - 2 - w), j = rng.int(2, g.depth - 2 - d)
    const kind = g.kindAt(i, j)
    if (kind !== "quay" && kind !== "pier" && kind !== "isle") continue
    if (tryBox(i, j, w, d, rng.chance(0.35) ? 2 : 1)) k++
  }
  // bollards and crates: low cover
  const bits = []
  for (let k = 0, tries = 0; k < 14 && tries < 300; tries++) {
    const i = rng.int(2, g.cols - 3), j = rng.int(2, g.depth - 3)
    if (g.get(i, j) !== "." || g.kindAt(i, j) === "pontoon") continue
    const shore = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([a, b]) => g.kindAt(i + a, j + b) === "water")
    if (!g.free(i, j, i + 1, j + 1)) continue
    const kind = shore ? "bollard" : "crates"
    g.set(i, j, "=", kind === "bollard" ? 0.8 : 1.2, kind)
    bits.push({ i, j, kind, seed: rng.int(0, 1e9) })
    k++
  }
  const point = [g.centre(ci, cj), ...piers.map((p) => g.centre(Math.floor((p.i0 + p.i1) / 2), p.fromTop ? p.j1 - 2 : p.j0 + 1))]
  rng.shuffle(point)
  const crane = cranes.map((c) => g.centre(c.i0 + 2, Math.floor((c.j0 + c.j1) / 2)))
  return finish(g, rng, { setting: "docks", seed, piers, isle, cranes, boxes, bits, spots: { crane } }, { point: point.slice(0, 6) })
}

export const look = {
  sky: 0x030809, horizon: 0x16302e, fog: 0x0b1716, ground: 0x0c1212,
  accent: 0xffa040, accent2: 0x20e0c0, light: 0xffc890, shadow: 0x041010,
  sun: [-0.4, 1, 0.6], sunPower: 1.4, fogDensity: 0.016, bloom: 1.05, exposure: 1.12, saturation: 1.05, night: true,
  hemi: [0x6a9a98, 0x1a1408, 1.4], rim: [0xffa040, 1.0],
  weather: "rain", camera: { height: 24, tilt: 0.62 },
}

const WATER_Y = -0.9

export const build = ({ THREE, stage, layout: L, params = {} }) => {
  const P = partsFor(THREE)
  const rng = createRandom((L.seed ?? 1) * 23 + 3)
  const group = new THREE.Group()
  const W = L.size.w, D = L.size.d, cell = L.cell
  const X = (i) => i * cell - W / 2, Z = (j) => j * cell - D / 2
  const light = P.createLightmap(W, D, { px: 512, margin: 24 })
  const lightTex = light.texture()
  const kindAt = (i, j) => (i < 0 || j < 0 || i >= L.cols || j >= L.depth ? "water" : L.kinds[j * L.cols + i])
  const wet = (i, j) => { const k = kindAt(i, j); return k === "water" || k === "sealed" || k === "edge" }

  // ---- land: concrete slabs standing out of the water, merged into rectangles
  const used = new Uint8Array(L.cols * L.depth)
  const slabs = []
  for (let j = 0; j < L.depth; j++) for (let i = 0; i < L.cols; i++) {
    if (used[j * L.cols + i] || wet(i, j)) continue
    const pont = kindAt(i, j) === "pontoon"
    const same = (a, b) => !used[b * L.cols + a] && !wet(a, b) && (kindAt(a, b) === "pontoon") === pont
    let i1 = i + 1
    while (i1 < L.cols && same(i1, j)) i1++
    let j1 = j + 1
    grow: while (j1 < L.depth) { for (let a = i; a < i1; a++) if (!same(a, j1)) break grow; j1++ }
    for (let b = j; b < j1; b++) for (let a = i; a < i1; a++) used[b * L.cols + a] = 1
    slabs.push({ i0: i, j0: j, i1, j1, pont })
  }
  const geos = []
  for (const s of slabs) geos.push(P.facadeBox(X(s.i0), Z(s.j0), X(s.i1), Z(s.j1), s.pont ? -0.6 : -4, s.pont ? -0.05 : 0, [0, rng() * 30, s.pont ? 1 : 0], 0xffa040))
  const landMat = P.worldMaterial({
    uniforms: { ...light.uniforms(lightTex) },
    vary: "attribute vec4 aRect; attribute vec3 aInfo; attribute vec3 aAccent; varying vec4 vRect; varying vec3 vInfo; varying vec3 vAccent;",
    copy: "vRect = aRect; vInfo = aInfo; vAccent = aAccent;",
    head: P.LIGHT_GLSL,
    main: LAND,
  })
  group.add(new THREE.Mesh(P.mergeGeometries(geos), landMat))
  for (const g of geos) g.dispose()
  // a yellow edge stripe along every shore, and pontoon floats
  const edgeMat = new THREE.MeshBasicMaterial({ color: P.hdr(0x20e0c0, 1.3) })
  const steel = new THREE.MeshLambertMaterial({ color: 0x2c3236, emissive: 0x060808 })
  const shore = new THREE.Group()
  for (let j = 0; j < L.depth; j++) for (let i = 0; i < L.cols; i++) {
    if (wet(i, j)) continue
    const x = X(i) + cell / 2, z = Z(j) + cell / 2
    const pont = kindAt(i, j) === "pontoon"
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (!wet(i + di, j + dj)) continue
      const along = dj !== 0
      if (pont) P.box(steel, along ? cell : 0.06, 0.7, along ? 0.06 : cell, x + di * 0.95, 0.3, z + dj * 0.95, shore)
      else P.box(edgeMat, along ? cell : 0.18, 0.03, along ? 0.18 : cell, x + di * 0.85, 0.02, z + dj * 0.85, shore)
    }
  }
  group.add(P.mergeByMaterial(shore))

  // ---- containers: corrugated steel in faded paint, some with a neon stripe
  const PAINT = [0x7a2a1c, 0x1d4a6a, 0x2a5a3a, 0x8a6a1c, 0x4a4a52, 0x6a2a4a, 0x1a5a5a]
  const boxGeos = []
  for (const b of L.boxes) {
    const r = createRandom(b.seed)
    for (let s = 0; s < b.stack; s++) {
      const inset = s ? r.range(0, 0.15) : 0
      boxGeos.push(P.facadeBox(X(b.i0) + 0.1 + inset, Z(b.j0) + 0.15, X(b.i1) - 0.1 + inset, Z(b.j1) - 0.15, s * 2.6, s * 2.6 + 2.55, [s * 2.6 + 2.55, r() * 30, r.chance(0.25) ? 1 : 0], r.pick(PAINT)))
    }
    light.shade((X(b.i0) + X(b.i1)) / 2 + 0.6, (Z(b.j0) + Z(b.j1)) / 2 + 0.8, X(b.i1) - X(b.i0) + 0.8, Z(b.j1) - Z(b.j0) + 0.8, 0.35)
  }
  const boxMat = P.worldMaterial({
    vary: "attribute vec4 aRect; attribute vec3 aInfo; attribute vec3 aAccent; varying vec4 vRect; varying vec3 vInfo; varying vec3 vAccent;",
    copy: "vRect = aRect; vInfo = aInfo; vAccent = aAccent;",
    head: P.CUTOUT,
    main: CONTAINER,
  })
  group.add(new THREE.Mesh(P.mergeGeometries(boxGeos), boxMat))
  for (const g of boxGeos) g.dispose()

  // ---- cranes: four legs, a gantry, a cab, the spreader on its cables, lights
  const craneMat = new THREE.MeshLambertMaterial({ color: 0x9a6a1a, emissive: 0x1a1004 })
  const dark = new THREE.MeshLambertMaterial({ color: 0x1e2224, emissive: 0x040606 })
  const red = new THREE.MeshBasicMaterial({ color: P.hdr(0xff2a2a, 3) })
  const sodium = new THREE.MeshBasicMaterial({ color: P.hdr(0xffb060, 2.6) })
  const rig = new THREE.Group()
  const H = 10
  for (const c of L.cranes) {
    const x0 = X(c.i0) + 1, x1 = X(c.i0 + 4) + 1, z0 = Z(c.j0) + 1, z1 = Z(c.j1 - 1) + 1
    for (const [x, z] of [[x0, z0], [x1, z0], [x0, z1], [x1, z1]]) P.box(craneMat, 0.6, H, 0.6, x, H / 2, z, rig)
    for (const x of [x0, x1]) {
      P.box(craneMat, 0.3, 0.3, z1 - z0, x, 1.6, (z0 + z1) / 2, rig)
      const brace = P.box(craneMat, 0.18, Math.hypot(z1 - z0, H - 3), 0.18, x, (H + 1.6) / 2, (z0 + z1) / 2, rig)
      brace.rotation.x = Math.atan2(z1 - z0, H - 3)
    }
    const len = (x1 - x0) + 14
    for (const z of [z0, z1]) P.box(craneMat, len, 0.7, 0.5, (x0 + x1) / 2 + 3, H + 0.35, z, rig)
    P.box(dark, 2.4, 1.6, 2, x1 + 2, H - 0.6, (z0 + z1) / 2, rig)
    P.box(sodium, 1.4, 0.12, 0.1, x1 + 2, H - 0.5, (z0 + z1) / 2 + 1.02, rig)
    const sx = (x0 + x1) / 2 + rng.range(-2, 6), sz = (z0 + z1) / 2
    P.box(dark, 0.04, H - 4, 0.04, sx - 0.8, H / 2 + 2, sz, rig)
    P.box(dark, 0.04, H - 4, 0.04, sx + 0.8, H / 2 + 2, sz, rig)
    P.box(craneMat, 2.6, 0.3, 1.2, sx, 4, sz, rig)
    for (const [x, z] of [[x0, z0], [x1, z1], [x0 + len - 0.5, z0]]) P.box(red, 0.3, 0.3, 0.3, x, H + 0.9, z, rig)
    for (let x = x0; x <= x1; x += (x1 - x0) / 2) {
      P.box(sodium, 0.6, 0.08, 0.3, x, H - 0.1, (z0 + z1) / 2, rig)
      light.splat(x, (z0 + z1) / 2, 7, 0xffa040, 0.55)
    }
  }
  // lamp posts along the quays: sodium pools on the concrete and in the water
  const lampHeads = []
  for (let k = 0, tries = 0; k < 26 && tries < 400; tries++) {
    const i = rng.int(1, L.cols - 2), j = rng.int(1, L.depth - 2)
    if (L.rows[j][i] !== "." || kindAt(i, j) === "pontoon") continue
    const onShore = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([a, b]) => wet(i + a, j + b))
    if (!onShore && rng() < 0.7) continue
    k++
    const x = X(i) + cell / 2, z = Z(j) + cell / 2
    P.box(dark, 0.14, 4.6, 0.14, x, 2.3, z, rig)
    P.box(dark, 0.9, 0.12, 0.14, x + 0.4, 4.6, z, rig)
    P.box(sodium, 0.6, 0.1, 0.3, x + 0.7, 4.5, z, rig)
    lampHeads.push({ x: x + 0.7, z })
    light.splat(x + 0.7, z, rng.range(7, 10), 0xffa040, 0.8)
    light.splat(x + 0.7, z, 2.5, 0xffe0b0, 0.5)
  }
  // bollards and crates
  for (const b of L.bits) {
    const x = X(b.i) + cell / 2, z = Z(b.j) + cell / 2
    if (b.kind === "bollard") { P.box(dark, 0.6, 0.7, 0.6, x, 0.35, z, rig); P.box(dark, 0.8, 0.12, 0.8, x, 0.72, z, rig) }
    else {
      const crate = new THREE.MeshLambertMaterial({ color: 0x5a4028, emissive: 0x0a0604 })
      P.box(crate, 1.5, 1.1, 1.5, x, 0.55, z, rig).rotation.y = rng.range(-0.3, 0.3)
      P.box(crate, 0.9, 0.8, 0.9, x + 0.2, 1.5, z - 0.1, rig).rotation.y = rng.range(-0.5, 0.5)
    }
  }
  group.add(P.mergeByMaterial(rig))
  // teal marker lights on the pier ends, in the water
  for (const p of L.piers) {
    const x = (X(p.i0) + X(p.i1)) / 2, z = p.fromTop ? Z(p.j1) + 0.6 : Z(p.j0) - 0.6
    light.splat(x, z, 5, 0x20e0c0, 0.5)
  }

  // ---- the freighter past the far edge, and buoys
  const hullMat = P.worldMaterial({ main: HULL, uniforms: { uLen: { value: W + 40 } } })
  const hull = new THREE.Mesh(new THREE.BoxGeometry(W + 40, 9, 14), hullMat)
  hull.position.set(-6, 2, -D / 2 - 12)
  group.add(hull)
  const buoyMat = new THREE.MeshBasicMaterial({ color: P.hdr(0x20e0c0, 3) })
  const buoys = []
  for (let k = 0; k < 8; k++) {
    let x, z, tries = 0
    do { x = rng.range(-W / 2, W / 2); z = rng.range(-D / 2, D / 2); tries++ } while (tries < 30 && !wet(Math.floor((x + W / 2) / cell), Math.floor((z + D / 2) / cell)))
    const b = new THREE.Mesh(new THREE.SphereGeometry(0.22, 8, 6), buoyMat)
    b.position.set(x, WATER_Y + 0.3, z)
    group.add(b)
    buoys.push({ b, ph: rng() * 6 })
    light.splat(x, z, 2.5, 0x20e0c0, 0.4)
  }

  // ---- the water
  const shoreMask = new Uint8Array(L.cols * L.depth)
  for (let j = 0; j < L.depth; j++) for (let i = 0; i < L.cols; i++) shoreMask[j * L.cols + i] = wet(i, j) ? 0 : 255
  const shoreTex = new THREE.DataTexture(shoreMask, L.cols, L.depth, THREE.RedFormat)
  shoreTex.magFilter = shoreTex.minFilter = THREE.LinearFilter
  shoreTex.needsUpdate = true
  const waterMat = P.worldMaterial({
    uniforms: { ...light.uniforms(lightTex), uShore: { value: shoreTex }, uSize: { value: new THREE.Vector2(W, D) } },
    head: `${P.LIGHT_GLSL}\nuniform sampler2D uShore; uniform vec2 uSize;`,
    main: WATER,
  })
  const water = new THREE.Mesh(new THREE.PlaneGeometry(W + 220, D + 220).rotateX(-Math.PI / 2), waterMat)
  water.position.y = WATER_Y
  group.add(water)

  // ---- drizzle and fog banks
  const rain = P.createWeather("rain", { count: stage?.quality === "low" ? 900 : 1600, color: 0x80a8a0, strength: 0.13, box: [70, 26, 60], wind: [3, 1] })
  group.add(rain)
  const fogMat = new THREE.SpriteMaterial({ map: P.glowTexture(), color: 0x3a5652, transparent: true, opacity: 0.07, depthWrite: false })
  const banks = []
  for (let k = 0; k < 10; k++) {
    const s = new THREE.Sprite(fogMat)
    s.scale.set(rng.range(18, 30), rng.range(5, 8), 1)
    s.position.set(rng.range(-W / 2, W / 2), rng.range(1, 3), rng.range(-D / 2, D / 2))
    group.add(s)
    banks.push({ s, v: rng.range(0.4, 1.1) })
  }

  const markStyle = { shape: "square", base: 0x081414, column: 14, posts: 4 }
  return {
    group,
    update(dt, t) {
      P.tick(stage, t)
      red.color.setRGB(Math.sin(t * 1.7) > 0.5 ? 4 : 0.3, 0.05, 0.05)
      for (const b of buoys) b.b.position.y = WATER_Y + 0.3 + Math.sin(t * 1.4 + b.ph) * 0.08
      buoyMat.color.setRGB(0.2, Math.sin(t * 2) > 0 ? 3 : 0.4, Math.sin(t * 2) > 0 ? 2.6 : 0.35)
      for (const b of banks) { b.s.position.x += b.v * dt; if (b.s.position.x > W / 2 + 15) b.s.position.x = -W / 2 - 15 }
    },
    mark: (spot, opts = {}) => {
      const m = P.createMark(spot, opts, markStyle)
      group.add(m.object)
      return m
    },
  }
}

// Concrete quays (style 0): stained slabs with joints, painted lanes, tyre marks, a wet sheen
// that takes the lamps' light; quay walls with a slime line. Pontoons (1): steel grating.
const LAND = /* glsl */ `
  float seed = vInfo.y, style = vInfo.z;
  vec2 p = vW.xz;
  if (vN.y > 0.5) {
    float n = vnoise(p * 0.6 + seed) * 0.6 + vnoise(p * 3.1) * 0.4;
    if (style > 0.5) {
      vec2 g = abs(fract(p * vec2(4.0, 1.0)) - 0.5);
      col = vec3(0.05, 0.055, 0.058) * (0.7 + 0.5 * step(0.15, g.x)) * (0.8 + 0.4 * n);
    } else {
      col = vec3(0.045, 0.047, 0.046) * (0.65 + 0.6 * n);
      vec2 slab = abs(fract(p / 4.0) - 0.5);
      col -= smoothstep(0.47, 0.5, max(slab.x, slab.y)) * 0.015;
      float stain = smoothstep(0.55, 0.8, vnoise(p * 0.2 + 9.0));
      col *= 1.0 - stain * 0.35;
      float lane = (1.0 - smoothstep(0.04, 0.08, abs(fract(p.x / 7.0) - 0.5))) * step(0.5, fract(p.y / 2.0));
      col += vec3(0.32, 0.24, 0.04) * lane * 0.22 * (0.6 + 0.4 * n);
    }
    vec3 l = lightAt(p);
    float sheen = smoothstep(0.4, 0.7, vnoise(p * 0.25 + 3.0));
    col += l * l * (0.55 + sheen * 0.5) + l * 0.06;
  } else {
    float v = vW.y;
    float u = abs(vN.x) > 0.5 ? vW.z : vW.x;
    col = vec3(0.035, 0.038, 0.036) * (0.7 + 0.5 * vnoise(vec2(u, v) * 1.3 + seed));
    col = mix(col, vec3(0.012, 0.028, 0.02), smoothstep(-0.6, -1.0, v));
    col *= step(0.5, style) * 0.6 + (1.0 - step(0.5, style));
    col *= vN.z > 0.5 ? 1.0 : 0.75;
  }
`

const CONTAINER = /* glsl */ `
  cutout(1.6);
  float seed = vInfo.y, top = vInfo.x;
  vec3 paint = vAccent;
  if (vN.y > 0.5) {
    float rib = step(0.5, fract(vW.x * 2.5));
    col = paint * 0.22 * (0.85 + 0.15 * rib) * (0.75 + 0.5 * vnoise(vW.xz * 2.0 + seed));
    vec2 lp = vW.xz - vRect.xy, size = vRect.zw - vRect.xy;
    float edge = min(min(lp.x, size.x - lp.x), min(lp.y, size.y - lp.y));
    col *= 0.7 + 0.3 * smoothstep(0.05, 0.15, edge);
  } else {
    float u = abs(vN.x) > 0.5 ? vW.z : vW.x;
    float v = vW.y - (top - 2.55);
    float rib = 0.75 + 0.25 * smoothstep(0.3, 0.5, abs(fract(u * 3.0) - 0.5) * 2.0);
    float rust = smoothstep(0.55, 0.85, vnoise(vec2(u * 1.5, v * 3.0) + seed));
    col = mix(paint * 0.2, vec3(0.09, 0.04, 0.02), rust * 0.6) * rib;
    // the frame round each box, and doors on its ends
    float frame = 1.0 - smoothstep(0.05, 0.12, min(v, 2.55 - v));
    col = mix(col, vec3(0.02), frame * 0.7);
    float endFace = abs(vN.x) > 0.5 ? 1.0 : 0.0;
    float door = endFace * (1.0 - smoothstep(0.02, 0.05, abs(fract((u - vRect.y) / ((vRect.w - vRect.y) * 0.5)) - 0.5)));
    col *= 1.0 - door * 0.6;
    // a neon stripe on some
    col += vec3(0.1, 0.9, 0.8) * (1.0 - smoothstep(0.03, 0.07, abs(v - 1.9))) * vInfo.z * 1.4;
    col *= vN.z > 0.5 ? 1.0 : 0.72;
  }
`

const WATER = /* glsl */ `
  vec2 p = vW.xz;
  vec2 uv = p / uSize + 0.5;
  float n1 = vnoise(p * 0.5 + vec2(uTime * 0.25, uTime * 0.1));
  float n2 = vnoise(p * 1.7 - vec2(uTime * 0.4, -uTime * 0.2));
  vec2 wob = vec2(n1 - 0.5, n2 - 0.5);
  col = vec3(0.003, 0.008, 0.01) + vec3(0.0, 0.006, 0.006) * n2;
  // reflections: the light map streaked down towards the viewer and broken by waves
  vec3 refl = vec3(0.0); float total = 0.0;
  for (int i = 0; i < 6; i++) {
    float k = float(i), w = 1.0 - k / 6.0;
    refl += lightAt(p + vec2(wob.x * 1.4, -k * 1.1 + wob.y * 0.8)) * w;
    total += w;
  }
  refl /= total;
  float streak = 0.4 + 0.9 * smoothstep(0.35, 0.75, vnoise(vec2(p.x * 2.6, p.y * 0.3) + wob * 2.0));
  col += refl * refl * streak * 1.25 + refl * 0.03;
  // ripples of foam where the water meets the quays
  float s = 0.0;
  for (int i = 0; i < 4; i++) { float a = float(i) * 1.5708; s += texture2D(uShore, uv + vec2(cos(a), sin(a)) * 0.9 / uSize).r; }
  s /= 4.0;
  float foam = smoothstep(0.05, 0.4, s) * (0.5 + 0.5 * sin(s * 20.0 - uTime * 2.0 + n1 * 4.0));
  col += vec3(0.05, 0.08, 0.075) * foam * 0.6;
  // glints on the swell
  col += vec3(0.03, 0.05, 0.05) * pow(n2 * n1, 3.0);
`

const HULL = /* glsl */ `
  float u = vW.x, v = vW.y;
  col = vec3(0.025, 0.03, 0.032) * (0.7 + 0.5 * vnoise(vec2(u * 0.3, v)));
  col = mix(col, vec3(0.07, 0.015, 0.01), smoothstep(-1.0, -2.0, v));
  float port = step(0.5, fract(u / 2.2)) * (1.0 - smoothstep(0.12, 0.2, abs(fract(u / 2.2) - 0.75))) * (1.0 - smoothstep(0.1, 0.2, abs(v - 3.6)));
  col += vec3(1.0, 0.7, 0.35) * port * step(0.4, hash12(vec2(floor(u / 2.2), 1.0))) * 0.8;
  col += vec3(0.6, 0.4, 0.2) * (1.0 - smoothstep(0.05, 0.12, abs(v - 6.4))) * 0.25;
  if (vN.y > 0.5) col = vec3(0.03, 0.032, 0.035) + vec3(0.4, 0.3, 0.15) * step(0.97, hash12(floor(vW.xz)));
`

export default { name: "docks", label: "Docks", look, layout, build }
