// Rooftops: the tops of skyscrapers high over a glowing abyss, joined by narrow bridges. Lit
// windows fall away into a teal-and-amber haze; holo billboards stand on frames; air traffic
// slides between the towers far below; the wind streaks past.
// The gaps are `=` (they stop running, not sight or shots): a game may make them a fall.
// params: { size, density (0..1: roof clutter), gaps (cells between roofs, 2..4) }
import { createGrid, createRandom, finish } from "./grid.js"
import { partsFor } from "../parts.js"

// Splits [lo, hi) into n spans with gaps between them.
const spans = (rng, lo, hi, n, gap) => {
  const free = hi - lo - gap * (n - 1)
  const out = []
  let p = lo, left = free
  for (let k = 0; k < n; k++) {
    const s = k === n - 1 ? left : Math.max(4, Math.round(left / (n - k) + rng.range(-1.5, 1.5)))
    out.push([p, p + s])
    p += s + gap
    left -= s
  }
  return out
}

export const layout = (seed = 1, params = {}) => {
  const rng = createRandom(seed * 104729 + 3)
  const g = createGrid(params, { aspect: 0.8 })
  const density = params.density ?? 0.5
  const gap = Math.max(2, Math.min(4, Math.round(params.gaps ?? 3)))
  g.fill(1, 1, g.cols - 1, g.depth - 1, "=", 0, "void")
  const nx = Math.max(2, Math.round((g.cols - 4) / 11)), nz = Math.max(2, Math.round((g.depth - 4) / 10))
  const xs = spans(rng, 3, g.cols - 3, nx, gap), zs = spans(rng, 3, g.depth - 3, nz, gap)
  const roofs = []
  const at = []
  for (let b = 0; b < nz; b++) {
    at.push([])
    for (let a = 0; a < nx; a++) {
      let [i0, i1] = xs[a], [j0, j1] = zs[b]
      // some roofs shrink, so the skyline is ragged
      if (rng.chance(0.5)) i0 += rng.int(0, 1)
      if (rng.chance(0.5)) i1 -= rng.int(0, 1)
      if (rng.chance(0.5)) j0 += rng.int(0, 1)
      if (rng.chance(0.5)) j1 -= rng.int(0, 1)
      const roof = { i0, j0, i1, j1, a, b, h: rng.range(0, 0), seed: rng.int(0, 1e9), style: rng.int(0, 2) }
      g.fill(i0, j0, i1, j1, ".", 0, "roof")
      roofs.push(roof)
      at[b].push(roof)
    }
  }
  // Bridges: a spanning tree over neighbouring roofs, then a few more for loops.
  const bridges = []
  const link = (r1, r2) => {
    if (r1.a !== r2.a) {
      const [L, R] = r1.a < r2.a ? [r1, r2] : [r2, r1]
      const lo = Math.max(L.j0, R.j0) + 1, hi = Math.min(L.j1, R.j1) - 3
      if (hi < lo) return false
      const j = rng.int(lo, hi)
      for (let i = L.i1; i < R.i0; i++) for (let jj = j; jj < j + 2; jj++) g.set(i, jj, ".", 0, "bridge")
      bridges.push({ i0: L.i1, j0: j, i1: R.i0, j1: j + 2, axis: "x" })
    } else {
      const [T, B] = r1.b < r2.b ? [r1, r2] : [r2, r1]
      const lo = Math.max(T.i0, B.i0) + 1, hi = Math.min(T.i1, B.i1) - 3
      if (hi < lo) return false
      const i = rng.int(lo, hi)
      for (let j = T.j1; j < B.j0; j++) for (let ii = i; ii < i + 2; ii++) g.set(ii, j, ".", 0, "bridge")
      bridges.push({ i0: i, j0: T.j1, i1: i + 2, j1: B.j0, axis: "z" })
    }
    return true
  }
  const pairs = []
  for (let b = 0; b < nz; b++) for (let a = 0; a < nx; a++) {
    if (a + 1 < nx) pairs.push([at[b][a], at[b][a + 1]])
    if (b + 1 < nz) pairs.push([at[b][a], at[b + 1][a]])
  }
  rng.shuffle(pairs)
  const parent = new Map(roofs.map((r) => [r, r]))
  const find = (r) => (parent.get(r) === r ? r : find(parent.get(r)))
  const extra = []
  for (const [r1, r2] of pairs) {
    if (find(r1) !== find(r2)) { if (link(r1, r2)) parent.set(find(r1), find(r2)) }
    else extra.push([r1, r2])
  }
  for (const [r1, r2] of extra) if (rng.chance(0.45)) link(r1, r2)

  // Roof clutter: stair huts and billboard frames (walls), vents and tanks (cover).
  const props = []
  const put = (i, j, w, d, ch, h, kind) => {
    if (!g.free(i, j, i + w, j + d)) return false
    // leave a cell of roof round it so the way across stays open
    for (let jj = j - 1; jj <= j + d; jj++) for (let ii = i - 1; ii <= i + w; ii++) if (g.kindAt(ii, jj) === "bridge") return false
    g.fill(i, j, i + w, j + d, ch, h, kind)
    props.push({ i0: i, j0: j, i1: i + w, j1: j + d, kind, h, seed: rng.int(0, 1e9) })
    return true
  }
  for (const r of roofs) {
    const w = r.i1 - r.i0, d = r.j1 - r.j0
    const n = Math.round((w * d) / 22 * (0.5 + density))
    for (let k = 0, tries = 0; k < n && tries < 40; tries++) {
      const roll = rng()
      const i = rng.int(r.i0 + 1, r.i1 - 3), j = rng.int(r.j0 + 1, r.j1 - 3)
      const ok = roll < 0.18 ? put(i, j, 2, 2, "#", 2.6, "hut")
        : roll < 0.34 ? put(i, j, rng.chance(0.5) ? 3 : 1, rng.chance(0.5) ? 1 : 3, "#", 2.2, "billboard")
        : roll < 0.62 ? put(i, j, 1, 1, "=", 1.4, "tank")
        : put(i, j, rng.chance(0.5) ? 2 : 1, 1, "=", 1, "vent")
      if (ok) k++
    }
  }
  const point = roofs.filter((r) => (r.i1 - r.i0) * (r.j1 - r.j0) >= 40).map((r) => g.centre(Math.floor((r.i0 + r.i1) / 2), Math.floor((r.j0 + r.j1) / 2)))
  rng.shuffle(point)
  return finish(g, rng, { setting: "rooftops", seed, roofs, bridges, props }, { point: point.slice(0, 6) })
}

export const look = {
  sky: 0x020611, horizon: 0x0b2a3c, fog: 0x06121c, ground: 0x0a0d16,
  accent: 0xff8a1f, accent2: 0x2de2e6, light: 0x9cc8ff, shadow: 0x050b18,
  sun: [0.5, 1, 0.35], sunPower: 1.2, fogDensity: 0.0085, bloom: 0.82, exposure: 1.15, saturation: 1.1, night: true,
  hemi: [0x6a90d8, 0x1a1020, 1.4], rim: [0xff8a1f, 1.1],
  weather: "wind", camera: { height: 24, tilt: 0.58 },
}

const DEEP = 70 // how far down the towers go

export const build = ({ THREE, stage, layout: L, params = {} }) => {
  const P = partsFor(THREE)
  const rng = createRandom((L.seed ?? 1) * 17 + 9)
  const group = new THREE.Group()
  const W = L.size.w, D = L.size.d, cell = L.cell
  const X = (i) => i * cell - W / 2, Z = (j) => j * cell - D / 2
  const light = P.createLightmap(W, D, { px: 512, margin: 24 })
  const lightTex = light.texture()
  const BILL = [0xff8a1f, 0x2de2e6, 0xff3fa4, 0xffd23f]

  // ---- the towers: roofs on top, windows falling away into the haze
  const tower = P.worldMaterial({
    uniforms: { ...light.uniforms(lightTex), uHaze: { value: new THREE.Color(0x0d3b4a) }, uHaze2: { value: new THREE.Color(0x6a2a08) } },
    vary: "attribute vec4 aRect; attribute vec3 aInfo; attribute vec3 aAccent; varying vec4 vRect; varying vec3 vInfo; varying vec3 vAccent;",
    copy: "vRect = aRect; vInfo = aInfo; vAccent = aAccent;",
    head: `${P.LIGHT_GLSL}\nuniform vec3 uHaze; uniform vec3 uHaze2;`,
    main: TOWER,
  })
  const geos = []
  for (const r of L.roofs) geos.push(P.facadeBox(X(r.i0), Z(r.j0), X(r.i1), Z(r.j1), -DEEP, 0, [0, (r.seed % 1000) / 37, r.style], rng.pick(BILL)))
  // more towers out past the edge, some taller, some far below: the city goes on
  for (let n = 0; n < 70; n++) {
    const side = rng.int(0, 3)
    const along = side < 2 ? rng.range(-W / 2 - 30, W / 2 + 30) : rng.range(-D / 2 - 30, D / 2 + 30)
    const out = rng.range(4, 40), w = rng.range(7, 15)
    const x = side === 2 ? -W / 2 - out - w : side === 3 ? W / 2 + out : along
    const z = side === 0 ? -D / 2 - out - w : side === 1 ? D / 2 + out : along
    if (x + w > -W / 2 - 2 && x < W / 2 + 2 && z + w > -D / 2 - 2 && z < D / 2 + 2) continue
    const top = side === 1 ? rng.range(-30, -6) : rng.chance(0.3) ? rng.range(2, 14) : rng.range(-26, -2)
    geos.push(P.facadeBox(x, z, x + w, z + w, -DEEP, top, [top, rng() * 27, rng.int(0, 2)], rng.pick(BILL)))
  }
  group.add(new THREE.Mesh(P.mergeGeometries(geos), tower))
  for (const g of geos) g.dispose()

  // ---- parapets round the roofs and rails along the bridges, with a glowing cap
  const steel = new THREE.MeshLambertMaterial({ color: 0x2a2f44, emissive: 0x080a12 })
  const capMat = new THREE.MeshBasicMaterial({ color: P.hdr(0x2de2e6, 1.4) })
  const warmCap = new THREE.MeshBasicMaterial({ color: P.hdr(0xff8a1f, 1.6) })
  const deckMat = new THREE.MeshLambertMaterial({ color: 0x3a4460, emissive: 0x0a0d18 })
  const rails = new THREE.Group()
  const kindAt = (i, j) => (i < 0 || j < 0 || i >= L.cols || j >= L.depth ? "void" : L.kinds[j * L.cols + i])
  const isVoid = (i, j) => { const k = kindAt(i, j); return k === "void" || k === "edge" || k === "sealed" }
  for (let j = 0; j < L.depth; j++) for (let i = 0; i < L.cols; i++) {
    const k = kindAt(i, j)
    if (isVoid(i, j)) continue
    const bridge = k === "bridge"
    const x = X(i) + cell / 2, z = Z(j) + cell / 2
    if (bridge) {
      P.box(deckMat, cell, 0.25, cell, x, -0.13, z, rails)
      P.box(steel, cell * 0.2, 1.8, cell * 0.2, x, -1.1, z, rails) // a strut under it
    }
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      if (!isVoid(i + di, j + dj)) continue
      const h = bridge ? 0.9 : 0.42
      const ex = x + (di * cell) / 2, ez = z + (dj * cell) / 2
      const along = dj !== 0
      if (bridge) {
        P.box(steel, along ? cell : 0.08, 0.08, along ? 0.08 : cell, ex - di * 0.05, h, ez - dj * 0.05, rails)
        P.box(steel, 0.08, h, 0.08, ex - di * 0.05, h / 2, ez - dj * 0.05, rails)
        P.box(warmCap, along ? cell : 0.05, 0.04, along ? 0.05 : cell, ex - di * 0.05, 0.12, ez - dj * 0.05, rails)
      } else {
        P.box(steel, along ? cell + 0.25 : 0.25, h, along ? 0.25 : cell + 0.25, ex - di * 0.12, h / 2, ez - dj * 0.12, rails)
        P.box(capMat, along ? cell + 0.26 : 0.27, 0.05, along ? 0.27 : cell + 0.26, ex - di * 0.12, h + 0.02, ez - dj * 0.12, rails)
      }
    }
    if (bridge && rng.chance(0.25)) light.splat(x, z, 2.6, 0xff8a1f, 0.3)
  }
  group.add(P.mergeByMaterial(rails))

  // ---- roof props: stair huts, billboards on frames, water tanks, vents; beacons on masts
  const props = new THREE.Group()
  const dark = new THREE.MeshLambertMaterial({ color: 0x252a3c, emissive: 0x07080f })
  const doorMats = BILL.map((c) => new THREE.MeshBasicMaterial({ color: P.hdr(c, 1.8) }))
  const billboards = []
  for (const p of L.props) {
    const x0 = X(p.i0), z0 = Z(p.j0), x1 = X(p.i1), z1 = Z(p.j1)
    const w = x1 - x0, d = z1 - z0, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2
    const r = createRandom(p.seed)
    if (p.kind === "hut") {
      P.box(dark, w - 0.3, p.h, d - 0.3, cx, p.h / 2, cz, props)
      P.box(dark, w, 0.15, d, cx, p.h, cz, props)
      const door = r.pick(doorMats)
      P.box(door, 0.9, 1.6, 0.05, cx, 0.8, z1 - 0.13, props)
      light.splat(cx, z1 + 1.2, 3, door.color.getHex(), 0.4)
    } else if (p.kind === "billboard") {
      // legs on the footprint, the screen above, tilted to the street below the camera
      const across = w >= d
      for (const s of [-0.4, 0.4]) P.box(dark, across ? 0.2 : 0.2, p.h + 1.4, 0.2, cx + (across ? s * w : 0), (p.h + 1.4) / 2, cz + (across ? 0 : s * d), props)
      const color = r.pick(BILL)
      const word = r.pick([...P.WORDS, "SKYLINE", "ASCEND", "GRAVITY CO", "WINDWARD"])
      const sign = P.signMesh(word, color, { height: 1.8, k: 1.8 })
      const sw = sign.geometry.parameters.width
      sign.scale.setScalar(Math.min(1, (Math.max(w, d) + 1.5) / sw))
      sign.position.set(cx, p.h + 1.6, cz)
      sign.rotation.y = across ? 0 : Math.PI / 2
      sign.rotation.x = across ? -0.35 : 0
      if (!across) sign.rotation.z = 0
      group.add(sign)
      billboards.push({ sign, phase: r() * 10 })
      light.splat(cx, cz + 2, 6, color, 0.55, 1.4, 1)
    } else if (p.kind === "tank") {
      const tank = new THREE.Mesh(tankGeo(THREE), dark)
      tank.position.set(cx, 0, cz)
      props.add(tank)
    } else {
      P.box(dark, w - 0.3, p.h * 0.7, d - 0.3, cx, p.h * 0.35, cz, props)
      P.box(steel, w - 0.5, 0.06, d - 0.5, cx, p.h * 0.7 + 0.02, cz, props)
      light.splat(cx, cz, 1.6, 0x2de2e6, 0.18)
    }
  }
  group.add(P.mergeByMaterial(props))
  // masts with red beacons on some corners, and floodlit roof edges
  const beaconMat = new THREE.MeshBasicMaterial({ color: P.hdr(0xff2244, 3) })
  const mastGeo = new THREE.CylinderGeometry(0.05, 0.08, 1, 5).translate(0, 0.5, 0), bulb = new THREE.SphereGeometry(0.15, 8, 6)
  for (const r of L.roofs) {
    const corner = [[r.i0, r.j0], [r.i1, r.j0], [r.i0, r.j1], [r.i1, r.j1]][rng.int(0, 3)]
    const x = X(corner[0]) + (corner[0] === r.i0 ? 0.6 : -0.6), z = Z(corner[1]) + (corner[1] === r.j0 ? 0.6 : -0.6)
    const len = rng.range(2.5, 5)
    const m = new THREE.Mesh(mastGeo, steel)
    m.position.set(x, 0, z); m.scale.y = len
    const b = new THREE.Mesh(bulb, beaconMat)
    b.position.set(x, len, z)
    group.add(m, b)
    // the roof's own light: a cool wash, warmer at a door
    light.splat((X(r.i0) + X(r.i1)) / 2, (Z(r.j0) + Z(r.j1)) / 2, Math.max(X(r.i1) - X(r.i0), Z(r.j1) - Z(r.j0)) * 0.55, rng.pick([0x1c5a78, 0x2a3c78, 0x1c6060]), 0.42)
  }
  lightTex.needsUpdate = true

  // ---- the abyss: a glowing street grid far below, and drifting haze between the towers
  const floorMat = P.worldMaterial({ main: ABYSS })
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(W + 200, D + 200).rotateX(-Math.PI / 2), floorMat)
  floor.position.y = -DEEP + 2
  group.add(floor)
  const hazeMat = new THREE.ShaderMaterial({
    uniforms: { ...P.shared, uColor: { value: P.hdr(0x1f7f98, 1) }, uWarm: { value: P.hdr(0xb04a12, 1) } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: "varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }",
    fragmentShader: `${P.NOISE} uniform float uTime; uniform vec3 uColor, uWarm; varying vec3 vW;
      void main(){ vec2 p = vW.xz * 0.035 + vec2(uTime * 0.02, uTime * 0.008) + vW.y * 0.1;
        float n = fbm(p) * fbm(p * 2.3 + 4.0);
        vec3 c = mix(uColor, uWarm, smoothstep(0.25, 0.6, vnoise(vW.xz * 0.02 + 7.0)));
        gl_FragColor = vec4(c * n * 0.2, 1.0); }`,
  })
  for (const y of [-8, -22, -42]) {
    const h = new THREE.Mesh(new THREE.PlaneGeometry(W + 160, D + 160).rotateX(-Math.PI / 2), hazeMat)
    h.position.y = y
    h.renderOrder = -1
    group.add(h)
  }

  // ---- air traffic far below, between the towers
  const traffic = []
  const carGeo = new THREE.BoxGeometry(2.4, 0.4, 1)
  const carBody = new THREE.MeshBasicMaterial({ color: 0x0b0d16 })
  const trailGeo = new THREE.PlaneGeometry(8, 0.5).rotateX(-Math.PI / 2)
  const gapsX = [...new Set(L.roofs.map((r) => r.i1))].map((i) => X(i) + cell * 1.5)
  const gapsZ = [...new Set(L.roofs.map((r) => r.j1))].map((j) => Z(j) + cell * 1.5)
  for (let k = 0; k < 14; k++) {
    const axis = k % 2, color = rng.pick([0xff8a1f, 0x2de2e6, 0xffffff])
    const car = new THREE.Group()
    car.add(new THREE.Mesh(carGeo, carBody))
    const tail = new THREE.Mesh(trailGeo, P.additive(color, 0.35, { map: P.glowTexture() }))
    tail.position.x = -4.5
    const lamp = P.box(new THREE.MeshBasicMaterial({ color: P.hdr(color, 3) }), 0.2, 0.25, 0.9, -1.25, 0, 0, car)
    car.add(tail, lamp)
    const dir = rng.chance(0.5) ? 1 : -1
    car.rotation.y = axis === 0 ? (dir > 0 ? 0 : Math.PI) : dir > 0 ? -Math.PI / 2 : Math.PI / 2
    group.add(car)
    const lanes = axis === 0 ? gapsZ : gapsX
    const span = (axis === 0 ? W : D) + 100
    traffic.push({ car, axis, dir, lane: lanes.length ? rng.pick(lanes) : 0, y: rng.range(-30, -9), pos: rng() * span, span, speed: rng.range(10, 22) })
  }

  const wind = P.createWeather("wind", { count: stage?.quality === "low" ? 500 : 900, color: 0x9cc8ff, strength: 0.22, box: [80, 26, 64] })
  group.add(wind)

  const markStyle = { shape: "hex", base: 0x0b1220, column: 22 }
  return {
    group,
    update(dt, t) {
      P.tick(stage, t)
      for (const c of traffic) {
        c.pos = (c.pos + c.speed * dt) % c.span
        const along = (c.dir > 0 ? c.pos : c.span - c.pos) - c.span / 2
        if (c.axis === 0) c.car.position.set(along, c.y, c.lane)
        else c.car.position.set(c.lane, c.y, along)
      }
      beaconMat.color.setRGB(Math.sin(t * 2.1) > 0.7 ? 4 : 0.2, 0.02, 0.05)
      for (const b of billboards) b.sign.material.color.setScalar(1.8 * (Math.sin(t * 23 + b.phase) > 0.97 ? 0.4 : 1))
    },
    mark: (spot, opts = {}) => {
      const m = P.createMark(spot, opts, markStyle)
      group.add(m.object)
      return m
    },
  }
}

let tank = null
const tankGeo = (THREE) => {
  if (tank) return tank
  const parts = [new THREE.CylinderGeometry(0.75, 0.75, 1.2, 12).translate(0, 1.2, 0), new THREE.ConeGeometry(0.8, 0.4, 12).translate(0, 2.0, 0)]
  for (const [x, z] of [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]]) parts.push(new THREE.BoxGeometry(0.1, 0.6, 0.1).translate(x, 0.3, z))
  const g = new THREE.BufferGeometry()
  const merged = parts.map((p) => p.toNonIndexed())
  const count = merged.reduce((n, p) => n + p.attributes.position.count, 0)
  const pos = new Float32Array(count * 3), nor = new Float32Array(count * 3)
  let o = 0
  for (const p of merged) { pos.set(p.attributes.position.array, o * 3); nor.set(p.attributes.normal.array, o * 3); o += p.attributes.position.count }
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3))
  g.setAttribute("normal", new THREE.BufferAttribute(nor, 3))
  return (tank = g)
}

// Tower shader. Roof (top face, y = 0): tar and gravel, plated walkways, a painted helipad on
// some, lit by the light map. Sides: rows of windows, cooler and sparser as they fall, fading
// into the abyss's haze.
const TOWER = /* glsl */ `
  float seed = vInfo.y, style = vInfo.z, top = vInfo.x;
  if (vN.y > 0.5) {
    vec2 lp = vW.xz - vRect.xy, size = vRect.zw - vRect.xy;
    float edge = min(min(lp.x, size.x - lp.x), min(lp.y, size.y - lp.y));
    float n = vnoise(vW.xz * 2.7 + seed) * 0.5 + vnoise(vW.xz * 0.5 + seed) * 0.5;
    col = vec3(0.028, 0.032, 0.045) * (0.7 + n * 0.6);
    vec2 plate = abs(fract(vW.xz / vec2(1.0, 3.0) + seed) - 0.5);
    float walk = step(abs(fract((vW.x - vRect.x) / 6.0) - 0.5), 0.08);
    col = mix(col, vec3(0.05, 0.055, 0.07) - smoothstep(0.45, 0.5, plate.y) * 0.02, walk * step(0.5, fract(seed * 3.1)));
    // helipad: a ring and an H
    vec2 c = (vRect.xy + vRect.zw) * 0.5;
    vec2 q = vW.xz - c;
    float pad = step(fract(seed * 5.3), 0.4) * step(8.0, min(size.x, size.y));
    float rr = length(q);
    float ring = 1.0 - smoothstep(0.08, 0.16, abs(rr - 2.6));
    float H = step(abs(q.x), 1.0) * step(abs(q.y), 1.1) * (step(0.75, abs(q.x)) + step(abs(q.y), 0.15)) ;
    col += vec3(0.5, 0.42, 0.25) * (ring + min(H, 1.0)) * pad * 0.35;
    // the roof's edge: a worn band, then a warning stripe
    float band = 1.0 - smoothstep(0.4, 0.9, edge);
    col = mix(col, vec3(0.04, 0.04, 0.05), band);
    float stripe = step(0.5, fract((vW.x + vW.z) * 1.2)) * (1.0 - smoothstep(0.55, 0.62, edge)) * step(0.42, edge);
    col += vec3(0.35, 0.2, 0.02) * stripe * 0.25;
    vec3 l = lightAt(vW.xz);
    col += l * l * 0.9 + l * 0.05;
  } else {
    float u = abs(vN.x) > 0.5 ? vW.z : vW.x;
    float face = vN.x * 1.3 + vN.z * 2.7;
    float v = vW.y;
    vec2 grid = style < 0.5 ? vec2(1.1, 1.3) : style < 1.5 ? vec2(2.2, 0.9) : vec2(0.7, 1.6);
    vec2 cell = floor(vec2(u / grid.x, v / grid.y));
    vec2 f = fract(vec2(u / grid.x, v / grid.y));
    float win = step(0.15, f.x) * step(f.x, 0.85) * step(0.25, f.y) * step(f.y, 0.75);
    float r = hash12(cell + seed + face * 13.0);
    float depth = clamp(-(v - top) / 60.0, 0.0, 1.0);
    float on = step(0.7 + depth * 0.15, r);
    vec3 lightCol = r > 0.95 ? vAccent : (hash12(cell.yx + seed) > 0.55 ? vec3(1.0, 0.62, 0.3) : vec3(0.45, 0.8, 1.0));
    col = vec3(0.016, 0.02, 0.032) * (0.7 + 0.6 * vnoise(vec2(u * 0.4, v * 0.4) + seed));
    col += win * (vec3(0.01, 0.016, 0.026) + on * lightCol * (0.25 + 0.5 * hash12(cell * 1.7 + seed)));
    // vertical light strips at the corners, a band at each tenth floor
    float len = abs(vN.x) > 0.5 ? vRect.w - vRect.y : vRect.z - vRect.x;
    float lu = u - (abs(vN.x) > 0.5 ? vRect.y : vRect.x);
    float corner = min(lu, len - lu);
    col += vAccent * (1.0 - smoothstep(0.03, 0.12, abs(corner - 0.25))) * step(0.55, fract(seed * 9.7 + face)) * 0.6;
    col += vAccent * (1.0 - smoothstep(0.02, 0.08, abs(fract(v / 13.0) - 0.5))) * 0.12;
    col += vAccent * (1.0 - smoothstep(0.03, 0.12, abs(v - top + 0.2))) * 0.5;
    col *= vN.z > 0.5 ? 1.0 : 0.7;
    // the haze rises from below
    float haze = smoothstep(-2.0, -55.0, v);
    vec3 hc = mix(uHaze, uHaze2, smoothstep(0.3, 0.7, vnoise(vW.xz * 0.03)));
    col = mix(col, hc * (0.35 + 0.65 * haze), haze * 0.85);
  }
`

const ABYSS = /* glsl */ `
  vec2 p = vW.xz;
  vec2 g = abs(fract(p / 12.0) - 0.5);
  float street = 1.0 - smoothstep(0.02, 0.06, min(g.x, g.y));
  float flow = step(0.6, fract(p.x * 0.2 + uTime * 0.6)) + step(0.6, fract(p.y * 0.2 - uTime * 0.5));
  vec3 warm = vec3(1.0, 0.45, 0.1), cool = vec3(0.1, 0.6, 0.8);
  float n = vnoise(p * 0.02);
  col = mix(vec3(0.02, 0.07, 0.09), vec3(0.12, 0.05, 0.02), n) * 1.4;
  col += mix(cool, warm, n) * street * (0.6 + 0.4 * flow) * 0.9;
  col += vec3(0.05, 0.1, 0.12) * fbm(p * 0.05 + uTime * 0.01);
`

export default { name: "rooftops", label: "Rooftops", look, layout, build }
