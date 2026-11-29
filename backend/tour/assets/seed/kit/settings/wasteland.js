// Wasteland: a synthwave dusk over the desert. Rippled dunes lit amber from a low sun ahead,
// long violet shadows thrown back towards you, the cracked remains of a neon highway,
// broken concrete ruins and colonnades, black monoliths ringed in magenta light, burnt-out
// wrecks, mesas on the horizon, dust on the wind.
// params: { size, density (0..1: how many ruins), road (true: the old highway runs through) }
import { createGrid, createRandom, finish } from "./grid.js"
import { partsFor } from "../parts.js"

export const layout = (seed = 1, params = {}) => {
  const rng = createRandom(seed * 2749 + 41)
  const g = createGrid(params, { aspect: 0.8 })
  const density = params.density ?? 0.5
  g.fill(0, 0, g.cols, 1, "#", 5, "edge")
  g.fill(0, g.depth - 1, g.cols, g.depth, "#", 1.4, "edge")
  g.fill(0, 1, 1, g.depth - 1, "#", 4, "edge")
  g.fill(g.cols - 1, 1, g.cols, g.depth - 1, "#", 4, "edge")
  // the old highway, three cells wide, across the map
  const road = { j0: Math.round(g.depth * rng.range(0.42, 0.58)), w: 3 }
  if (params.road !== false) g.fill(1, road.j0, g.cols - 1, road.j0 + road.w, ".", 0, "road")
  const ruins = [], pillars = [], monoliths = [], wrecks = []
  const clear = (i0, j0, i1, j1) => {
    for (let j = j0 - 1; j <= j1; j++) for (let i = i0 - 1; i <= i1; i++) if (g.get(i, j) !== "." || g.kindAt(i, j) === "road") return false
    return i0 > 1 && j0 > 1 && i1 < g.cols - 1 && j1 < g.depth - 1
  }
  // ruins: the broken shells of buildings, walls with gaps, heights ragged
  const nRuins = Math.round((g.cols * g.depth) / 260 * (0.6 + density))
  for (let k = 0, tries = 0; k < nRuins && tries < 200; tries++) {
    const w = rng.int(5, 8), d = rng.int(4, 6)
    const i0 = rng.int(2, g.cols - w - 2), j0 = rng.int(2, g.depth - d - 2)
    if (!clear(i0, j0, i0 + w, j0 + d)) continue
    const cells = []
    for (let i = i0; i < i0 + w; i++) cells.push([i, j0], [i, j0 + d - 1])
    for (let j = j0 + 1; j < j0 + d - 1; j++) cells.push([i0, j], [i0 + w - 1, j])
    // doorways: knock out a run of 2 on each side
    const gaps = new Set()
    for (const side of [0, 1, 2, 3]) {
      if (side === 3 && rng.chance(0.3)) continue
      const along = side < 2 ? rng.int(i0 + 1, i0 + w - 3) : rng.int(j0 + 1, j0 + d - 3)
      for (let a = along; a < along + 2; a++) gaps.add(side === 0 ? `${a},${j0}` : side === 1 ? `${a},${j0 + d - 1}` : side === 2 ? `${i0},${a}` : `${i0 + w - 1},${a}`)
    }
    for (const [i, j] of cells) {
      if (gaps.has(`${i},${j}`)) continue
      if (rng.chance(0.12)) { g.set(i, j, "=", 0.7, "rubble"); continue }
      g.set(i, j, "#", Math.round(rng.range(1.4, 4.2) * 5) / 5, "ruin")
    }
    if (rng.chance(0.6)) g.set(rng.int(i0 + 2, i0 + w - 3), rng.int(j0 + 2, j0 + d - 3), "=", 0.8, "rubble")
    ruins.push({ i0, j0, i1: i0 + w, j1: j0 + d })
    k++
  }
  // colonnades: a row of pillars, some fallen across the sand
  for (let k = 0, tries = 0; k < 2 + Math.round(density * 2) && tries < 100; tries++) {
    const across = rng.chance(0.5), n = rng.int(3, 5)
    const i0 = rng.int(3, g.cols - 4 - (across ? n * 3 : 0)), j0 = rng.int(3, g.depth - 4 - (across ? 0 : n * 3))
    const cells = Array.from({ length: n }, (_, a) => across ? [i0 + a * 3, j0] : [i0, j0 + a * 3])
    if (!cells.every(([i, j]) => clear(i, j, i + 1, j + 1))) continue
    for (const [i, j] of cells) {
      if (rng.chance(0.25) && g.free(i, j, i + 1, j + 3) && g.kindAt(i, j + 1) !== "road" && g.kindAt(i, j + 2) !== "road") { g.fill(i, j, i + 1, j + 3, "=", 0.9, "fallen"); pillars.push({ i, j, fallen: true }) }
      else { const h = rng.range(3, 5.5); g.set(i, j, "#", h, "pillar"); pillars.push({ i, j, h }) }
    }
    k++
  }
  // monoliths: black, tall, ringed with light
  for (let k = 0, tries = 0; k < 3 && tries < 80; tries++) {
    const i = rng.int(3, g.cols - 4), j = rng.int(3, g.depth - 4)
    if (!clear(i, j, i + 1, j + 1)) continue
    g.set(i, j, "#", 7, "monolith")
    monoliths.push({ i, j })
    k++
  }
  // wrecks: burnt-out cars half in the sand, some on the road
  for (let k = 0, tries = 0; k < 7 && tries < 200; tries++) {
    const along = rng.chance(0.6)
    const i = rng.int(2, g.cols - 4), j = rng.int(2, g.depth - 4)
    const w = along ? 2 : 1, d = along ? 1 : 2
    if (!g.free(i, j, i + w, j + d)) continue
    g.fill(i, j, i + w, j + d, "=", 1, "wreck")
    wrecks.push({ i0: i, j0: j, i1: i + w, j1: j + d, seed: rng.int(0, 1e9) })
    k++
  }
  return finish(g, rng, { setting: "wasteland", seed, road, ruins, pillars, monoliths, wrecks }, { points: 5 })
}

export const look = {
  sky: 0x2a0f4a, horizon: 0xff6a3d, fog: 0x4a1f4a, ground: 0x6a3a3a,
  accent: 0xff2bd6, accent2: 0x2bd9ff, light: 0xffa060, shadow: 0x2a1048,
  sun: [0.25, 0.35, -0.9], sunPower: 2.6, fogDensity: 0.0105, bloom: 0.85, exposure: 1.0, saturation: 1.15, night: false,
  hemi: [0xb070c0, 0x3a1830, 1.2], rim: [0xff7a40, 1.6],
  weather: "dust", camera: { height: 24, tilt: 0.7 },
}

export const build = ({ THREE, stage, layout: L, params = {} }) => {
  const P = partsFor(THREE)
  const rng = createRandom((L.seed ?? 1) * 29 + 7)
  const group = new THREE.Group()
  const W = L.size.w, D = L.size.d, cell = L.cell
  const X = (i) => i * cell - W / 2, Z = (j) => j * cell - D / 2
  const glowMap = P.createLightmap(W, D, { px: 512, margin: 30 })
  // baked shadows: what stands throws a long shadow back towards the camera (+z), away from the sun
  const shade = P.createLightmap(W, D, { px: 384, margin: 30 })
  const sg = shade.canvas.getContext("2d", { willReadFrequently: true })
  sg.fillStyle = "#fff"
  sg.fillRect(0, 0, shade.canvas.width, shade.canvas.height)
  const castShadow = (x, z, w, d, h) => shade.shade(x + h * 0.25, z + d / 2 + h * 0.9, w * 0.9, h * 1.8, 0.55, 0.6 + h * 0.15)

  // ---- concrete: ruins, pillars, the edge's ridge, mesas on the horizon
  const ruinMat = P.worldMaterial({
    vary: "attribute vec4 aRect; attribute vec3 aInfo; attribute vec3 aAccent; varying vec4 vRect; varying vec3 vInfo; varying vec3 vAccent;",
    copy: "vRect = aRect; vInfo = aInfo; vAccent = aAccent;",
    head: P.CUTOUT,
    main: RUIN,
  })
  const geos = []
  const NEON = [0xff2bd6, 0x2bd9ff, 0xffc040]
  for (let j = 0; j < L.depth; j++) for (let i = 0; i < L.cols; i++) {
    const k = L.kinds[j * L.cols + i], h = L.heights[j * L.cols + i]
    if (k !== "ruin" && k !== "edge") continue
    const x0 = X(i), z0 = Z(j), jag = k === "ruin" ? rng.range(-0.3, 0.3) : rng.range(-1.2, 1.6)
    // a ruin cell is two boxes: the wall, and a broken top that leans a little
    geos.push(P.facadeBox(x0, z0, x0 + cell, z0 + cell, -0.2, Math.max(0.6, h + jag), [h + jag, rng() * 30, k === "edge" ? 1 : 0], rng.pick(NEON)))
    if (k === "ruin") castShadow(x0 + 1, z0 + 1, cell, cell, h)
  }
  for (const p of L.pillars) if (!p.fallen) castShadow(X(p.i) + 1, Z(p.j) + 1, 1.2, 1.2, p.h)
  for (const m of L.monoliths) castShadow(X(m.i) + 1, Z(m.j) + 1, 1.4, 1.4, 7)
  // mesas and broken towers past the edge
  for (let n = 0; n < 40; n++) {
    const side = rng.int(0, 3)
    if (side === 1 && rng.chance(0.7)) continue
    const along = side < 2 ? rng.range(-W / 2 - 40, W / 2 + 40) : rng.range(-D / 2 - 40, D / 2 + 40)
    const out = rng.range(6, 50), w = rng.range(8, 22), d = rng.range(6, 16)
    const x = side === 2 ? -W / 2 - out - w : side === 3 ? W / 2 + out : along
    const z = side === 0 ? -D / 2 - out - d : side === 1 ? D / 2 + out : along
    const h = side === 1 ? rng.range(1, 3) : rng.range(3, 14)
    geos.push(P.facadeBox(x, z, x + w, z + d, -1, h, [h, rng() * 30, 1], 0xff7a40))
  }
  group.add(new THREE.Mesh(P.mergeGeometries(geos), ruinMat))
  for (const g of geos) g.dispose()

  // pillars standing and fallen, monoliths, wrecks
  const concrete = new THREE.MeshLambertMaterial({ color: 0x6a6478, emissive: 0x140a18 })
  const black = new THREE.MeshLambertMaterial({ color: 0x0a0810, emissive: 0x020104 })
  const rust = new THREE.MeshLambertMaterial({ color: 0x4a2418, emissive: 0x0a0406 })
  const neonMats = NEON.map((c) => new THREE.MeshBasicMaterial({ color: P.hdr(c, 2.2) }))
  const bits = new THREE.Group()
  const colGeo = new THREE.CylinderGeometry(0.55, 0.62, 1, 10)
  for (const p of L.pillars) {
    const x = X(p.i) + 1, z = Z(p.j) + 1
    if (p.fallen) {
      const m = new THREE.Mesh(colGeo, concrete)
      m.scale.set(1, 5.4, 1)
      m.rotation.set(Math.PI / 2, 0, rng.range(-0.15, 0.15))
      m.position.set(x, 0.5, z + 2)
      bits.add(m)
      shade.shade(x + 0.4, z + 2.6, 1.6, 5.6, 0.4, 0.8)
    } else {
      const m = new THREE.Mesh(colGeo, concrete)
      m.scale.set(1, p.h, 1)
      m.position.set(x, p.h / 2, z)
      bits.add(m)
      P.box(concrete, 1.5, 0.35, 1.5, x, p.h + 0.17, z, bits)
      P.box(concrete, 1.5, 0.3, 1.5, x, 0.15, z, bits)
    }
  }
  for (const m of L.monoliths) {
    const x = X(m.i) + 1, z = Z(m.j) + 1
    P.box(black, 1.4, 7, 0.9, x, 3.5, z, bits)
    const neon = rng.pick(neonMats)
    for (const y of [1.2, 3.6, 6.2]) P.box(neon, 1.44, 0.07, 0.94, x, y, z, bits)
    P.box(neon, 0.06, 7, 0.94, x, 3.5, z, bits)
    glowMap.splat(x, z, 7, neon.color.getHex(), 0.65)
  }
  for (const w of L.wrecks) {
    const x0 = X(w.i0), z0 = Z(w.j0), x1 = X(w.i1), z1 = Z(w.j1)
    const along = x1 - x0 > z1 - z0, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2
    const car = new THREE.Group()
    car.position.set(cx, -0.15, cz)
    car.rotation.set(rng.range(-0.08, 0.08), (along ? 0 : Math.PI / 2) + rng.range(-0.3, 0.3), rng.range(-0.12, 0.12))
    P.box(rust, 3.5, 0.6, 1.6, 0, 0.5, 0, car)
    P.box(rust, 1.8, 0.5, 1.4, -0.3, 1.0, 0, car)
    P.box(black, 0.5, 0.36, 0.5, 1.4, 0.3, 0.75, car)
    P.box(black, 0.5, 0.36, 0.5, -1.3, 0.3, -0.75, car)
    bits.add(car)
    castShadow(cx, cz, 3, 1.6, 1.1)
  }
  group.add(P.mergeByMaterial(bits))

  // the highway's lights: magenta edge lines, cyan dashes, and lamps half buried
  if (L.road) {
    const rz0 = Z(L.road.j0), rz1 = Z(L.road.j0 + L.road.w)
    glowMap.rect(0, rz0 + 0.3, W + 40, 1.6, 0xff2bd6, 0.45, 1.2)
    glowMap.rect(0, rz1 - 0.3, W + 40, 1.6, 0xff2bd6, 0.45, 1.2)
    for (let x = -W / 2; x < W / 2; x += 9) glowMap.splat(x, (rz0 + rz1) / 2, 3, 0x2bd9ff, 0.3)
  }

  // ---- the sand
  const mask = new Uint8Array(L.cols * L.depth)
  for (let j = 0; j < L.depth; j++) for (let i = 0; i < L.cols; i++) mask[j * L.cols + i] = L.kinds[j * L.cols + i] === "road" ? 255 : 0
  const roadTex = new THREE.DataTexture(mask, L.cols, L.depth, THREE.RedFormat)
  roadTex.magFilter = roadTex.minFilter = THREE.LinearFilter
  roadTex.needsUpdate = true
  const glowTex = glowMap.texture(), shadeTex = shade.texture()
  const sandMat = P.worldMaterial({
    uniforms: { ...glowMap.uniforms(glowTex), uShade: { value: shadeTex }, uShadeBox: { value: new THREE.Vector2(shade.W, shade.D) }, uRoad: { value: roadTex }, uSize: { value: new THREE.Vector2(W, D) },
      uRoadZ: { value: new THREE.Vector2(L.road ? Z(L.road.j0) : 1e4, L.road ? Z(L.road.j0 + L.road.w) : 1e4) } },
    head: `${P.LIGHT_GLSL}\nuniform sampler2D uShade; uniform vec2 uShadeBox; uniform sampler2D uRoad; uniform vec2 uSize; uniform vec2 uRoadZ;`,
    main: SAND,
  })
  group.add(new THREE.Mesh(new THREE.PlaneGeometry(W + 220, D + 220).rotateX(-Math.PI / 2), sandMat))

  // ---- the sun's glow on the horizon past the far edge, and dust on the wind
  const sunMat = new THREE.ShaderMaterial({
    uniforms: { ...P.shared },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
    fragmentShader: `uniform float uTime; varying vec2 vUv;
      void main(){ vec2 c = vUv - vec2(0.5, 0.35); float r = length(c * vec2(1.0, 1.6));
        float disc = smoothstep(0.2, 0.19, r) * step(0.5, fract((vUv.y - uTime * 0.01) * 22.0) + smoothstep(0.32, 0.5, vUv.y) * 0.6);
        vec3 sun = mix(vec3(1.0, 0.25, 0.55), vec3(1.0, 0.8, 0.3), smoothstep(0.15, 0.55, vUv.y)) * disc * 2.2;
        vec3 halo = vec3(1.0, 0.35, 0.3) * exp(-r * 5.0) * 0.6;
        gl_FragColor = vec4((sun + halo) * smoothstep(0.0, 0.25, vUv.y), 1.0); }`,
  })
  const sun = new THREE.Mesh(new THREE.PlaneGeometry(90, 50), sunMat)
  sun.position.set(0, 4, -D / 2 - 46)
  sun.rotation.x = -0.9
  group.add(sun)
  const dust = P.createWeather("dust", { count: 1400, color: 0xffb080, strength: 0.4, box: [70, 8, 56] })
  group.add(dust)

  const markStyle = { shape: "hex", base: 0x2a1028, column: 20 }
  return {
    group,
    update(dt, t) { P.tick(stage, t) },
    mark: (spot, opts = {}) => {
      const m = P.createMark(spot, opts, markStyle)
      group.add(m.object)
      return m
    },
  }
}

// Concrete ruins (style 0): pale weathered concrete, warm on the sunward side, violet in the
// shade, sand drifted at the foot, stains and the odd neon graffiti line. Rock (1): the ridge
// and the mesas, in layered strata.
const RUIN = /* glsl */ `
  float seed = vInfo.y, style = vInfo.z, h = vInfo.x;
  if (style < 0.5) cutout(1.8);
  float v = vW.y;
  float u = abs(vN.x) > 0.5 ? vW.z : vW.x;
  vec3 warm = vec3(0.62, 0.32, 0.2), cool = vec3(0.16, 0.08, 0.2);
  float sunward = clamp(dot(vN, normalize(vec3(0.25, 0.35, -0.9))) * 0.8 + 0.3, 0.0, 1.0);
  if (style < 0.5) {
    float n = vnoise(vec2(u, v) * 2.3 + seed) * 0.5 + vnoise(vec2(u, v) * 0.6) * 0.5;
    col = mix(cool, warm, sunward) * (0.55 + 0.5 * n) * 0.55;
    col *= 1.0 - smoothstep(0.55, 0.8, vnoise(vec2(u * 0.7, v * 2.5) + seed * 3.0)) * 0.35;
    col = mix(col, vec3(0.42, 0.22, 0.16) * (0.6 + 0.4 * sunward), smoothstep(0.6, 0.0, v));
    float tag = (1.0 - smoothstep(0.03, 0.08, abs(v - 1.1 - sin(u * 1.7 + seed) * 0.25))) * step(0.7, fract(seed * 4.3)) * step(0.4, fract(u * 0.25 + seed));
    col += vAccent * tag * 1.4;
    if (vN.y > 0.5) col = mix(cool, warm, 0.45) * 0.3 * (0.7 + 0.5 * vnoise(vW.xz * 4.0));
  } else {
    float strata = 0.75 + 0.25 * sin(v * 3.0 + vnoise(vec2(u * 0.2, v)) * 3.0);
    col = mix(cool, warm, sunward) * strata * 0.45 * (0.7 + 0.5 * vnoise(vec2(u, v) * 0.8 + seed));
    if (vN.y > 0.5) col = vec3(0.38, 0.2, 0.18) * (0.7 + 0.4 * vnoise(vW.xz * 0.5));
    col += vec3(1.0, 0.3, 0.6) * (1.0 - smoothstep(0.02, 0.08, abs(v - h + 0.05))) * 0.35;
  }
`

const SAND = /* glsl */ `
  vec2 p = vW.xz;
  // dunes: a height field from noise, lit by the low sun ahead (-z)
  float e = 0.6;
  float hgt = fbm(p * 0.045 + 2.0);
  float hx = fbm((p + vec2(e, 0.0)) * 0.045 + 2.0) - hgt, hz = fbm((p + vec2(0.0, e)) * 0.045 + 2.0) - hgt;
  vec3 n = normalize(vec3(-hx * 26.0, 1.0, -hz * 26.0));
  float lit = clamp(dot(n, normalize(vec3(0.25, 0.45, -0.9))), 0.0, 1.0);
  float ripple = sin(dot(p, vec2(0.35, 1.6)) + vnoise(p * 0.3) * 6.0) * 0.5 + 0.5;
  vec3 sand = mix(vec3(0.16, 0.07, 0.17), vec3(0.85, 0.42, 0.26), lit);
  col = sand * (0.42 + 0.1 * ripple) * (0.85 + 0.3 * vnoise(p * 6.0));
  // the road: cracked asphalt with sand blown over it
  float road = texture2D(uRoad, p / uSize + 0.5).r;
  if (road > 0.01) {
    float crack = smoothstep(0.03, 0.0, abs(vnoise(p * 0.9) - 0.5)) * 0.6;
    float drift = smoothstep(0.45, 0.75, vnoise(p * 0.25 + 4.0));
    vec3 asphalt = vec3(0.05, 0.035, 0.06) * (0.8 + 0.4 * vnoise(p * 4.0)) - crack * 0.02;
    col = mix(col, mix(asphalt, col, drift), road);
    // the highway's neon: magenta edge lines, cyan dashes down the middle, flickering where sand covers them
    float edgeL = (1.0 - smoothstep(0.05, 0.14, abs(p.y - uRoadZ.x - 0.35))) + (1.0 - smoothstep(0.05, 0.14, abs(p.y - uRoadZ.y + 0.35)));
    float dash = (1.0 - smoothstep(0.05, 0.12, abs(p.y - (uRoadZ.x + uRoadZ.y) * 0.5))) * step(0.55, fract(p.x / 4.0));
    float worn = 1.0 - drift * 0.85;
    col += (vec3(1.0, 0.17, 0.84) * edgeL * 1.4 + vec3(0.17, 0.85, 1.0) * dash * 0.9) * worn * step(0.5, road);
  }
  // baked shadows, violet
  vec3 sh = texture2D(uShade, p / uShadeBox + 0.5).rgb;
  col *= mix(vec3(0.42, 0.3, 0.6), vec3(1.0), sh);
  vec3 l = lightAt(p);
  col += l * l * 0.8 + l * 0.08;
`

export default { name: "wasteland", label: "Wasteland", look, layout, build }
