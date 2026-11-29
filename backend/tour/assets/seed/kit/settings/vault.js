// Vault: a server hall deep in a data fortress. Rows of humming racks with blinking status lights,
// a raised holo floor with a scan sweeping over it, cable trenches pulsing hot (`~`, hazard
// floor), cooling towers, terminals, and the data core in the middle under hard white light.
// params: { size, density (0..1: how packed the racks are), trenches (0..3) }
import { createGrid, createRandom, finish } from "./grid.js"
import { partsFor } from "../parts.js"

export const layout = (seed = 1, params = {}) => {
  const rng = createRandom(seed * 6151 + 29)
  const g = createGrid(params, { aspect: 0.8 })
  const density = params.density ?? 0.5
  g.fill(0, 0, g.cols, 1, "#", 5, "edge")
  g.fill(0, g.depth - 1, g.cols, g.depth, "#", 1.2, "edge")
  g.fill(0, 1, 1, g.depth - 1, "#", 5, "edge")
  g.fill(g.cols - 1, 1, g.cols, g.depth - 1, "#", 5, "edge")
  // the core's hall in the middle stays clear
  const ci = Math.floor(g.cols / 2), cj = Math.floor(g.depth / 2)
  const hall = { i0: ci - 5, j0: cj - 4, i1: ci + 5, j1: cj + 4 }
  const core = { i0: ci - 1, j0: cj - 1, i1: ci + 1, j1: cj + 1 }
  g.fill(core.i0, core.j0, core.i1, core.j1, "#", 6, "core")
  // cross aisles every ~10 cells, rows of racks between them, one cell deep, aisles of 3
  const cross = []
  for (let i = 3 + rng.int(4, 7); i < g.cols - 5; i += rng.int(9, 12)) cross.push(i)
  const racks = []
  const aisle = density > 0.7 ? 2 : 3
  for (let j = 3; j < g.depth - 3; j += aisle + 1) {
    let i = 3
    const stops = [...cross, g.cols - 3]
    for (const stop of stops) {
      const i0 = i, i1 = stop - 1
      if (i1 - i0 >= 3) {
        // a run of racks; a gap now and then
        let a = i0
        while (a < i1) {
          const len = Math.min(i1 - a, rng.int(3, 7))
          let clash = false
          for (let ii = a; ii < a + len; ii++) if (ii >= hall.i0 - 1 && ii < hall.i1 + 1 && j >= hall.j0 - 1 && j < hall.j1 + 1) clash = true
          if (!clash && len >= 2 && rng.chance(0.55 + density * 0.4)) {
            g.fill(a, j, a + len, j + 1, "#", 2.5, "rack")
            racks.push({ i0: a, j0: j, i1: a + len, j1: j + 1, seed: rng.int(0, 1e9) })
          }
          a += len + (rng.chance(0.3) ? 2 : 0)
        }
      }
      i = stop + 2
    }
  }
  // cooling towers on the walls, terminals in the aisles
  const towers = [], terminals = []
  for (let n = 0, tries = 0; n < 6 && tries < 80; tries++) {
    const side = rng.int(0, 1)
    const i = rng.int(2, g.cols - 4), j = side ? 1 : g.depth - 4
    if (side === 0 && j < 1) continue
    if (g.free(i, side ? 1 : g.depth - 3, i + 2, side ? 3 : g.depth - 1)) {
      const jj = side ? 1 : g.depth - 3
      g.fill(i, jj, i + 2, jj + 2, "#", side ? 3.6 : 1.8, "cooler")
      towers.push({ i0: i, j0: jj, i1: i + 2, j1: jj + 2, seed: rng.int(0, 1e9) })
      n++
    }
  }
  for (let n = 0, tries = 0; n < 6 + Math.round(density * 4) && tries < 200; tries++) {
    const i = rng.int(2, g.cols - 3), j = rng.int(2, g.depth - 3)
    if (!g.free(i - 1, j - 1, i + 2, j + 2)) continue
    if (i >= hall.i0 && i < hall.i1 && j >= hall.j0 && j < hall.j1) continue
    g.set(i, j, "=", 1.1, "terminal")
    terminals.push({ i, j, seed: rng.int(0, 1e9) })
    n++
  }
  // cable trenches: hazard floor down a cross aisle or two
  const trenches = []
  const nT = Math.min(cross.length, Math.round(params.trenches ?? 2))
  for (const i of rng.shuffle([...cross]).slice(0, nT)) {
    for (let j = 2; j < g.depth - 2; j++) if (g.get(i, j) === "." && !(j >= hall.j0 && j < hall.j1)) g.set(i, j, "~", 0, "trench")
    trenches.push(i)
  }
  const corners = [[hall.i0 + 1, hall.j0 + 1], [hall.i1 - 2, hall.j0 + 1], [hall.i0 + 1, hall.j1 - 2], [hall.i1 - 2, hall.j1 - 2]]
  const point = [g.centre(...corners[rng.int(0, 3)])]
  const centre = g.centre(ci - 3, cj)
  return finish(g, rng, { setting: "vault", seed, racks, towers, terminals, trenches, hall, core, cross, spots: { terminal: terminals.map((t) => g.centre(t.i, t.j)) } }, { point, points: 5, center: [centre] })
}

export const look = {
  sky: 0x02060a, horizon: 0x0a2430, fog: 0x030a10, ground: 0x0a1218,
  accent: 0x34ff9a, accent2: 0x4fc8ff, light: 0xd8f2ff, shadow: 0x02080c,
  sun: [0.2, 1, 0.3], sunPower: 1.6, fogDensity: 0.01, bloom: 0.75, exposure: 1.1, saturation: 1.05, night: true,
  hemi: [0x8ad8ff, 0x0a1a20, 1.3], rim: [0x34ff9a, 0.9],
  weather: "motes", camera: { height: 22, tilt: 0.6 },
}

export const build = ({ THREE, stage, layout: L, params = {} }) => {
  const P = partsFor(THREE)
  const rng = createRandom((L.seed ?? 1) * 13 + 1)
  const group = new THREE.Group()
  const W = L.size.w, D = L.size.d, cell = L.cell
  const X = (i) => i * cell - W / 2, Z = (j) => j * cell - D / 2
  const light = P.createLightmap(W, D, { px: 512, margin: 12 })

  // ---- racks, cooling towers, the hall's walls: one shader
  const rackMat = P.worldMaterial({
    vary: "attribute vec4 aRect; attribute vec3 aInfo; attribute vec3 aAccent; varying vec4 vRect; varying vec3 vInfo; varying vec3 vAccent;",
    copy: "vRect = aRect; vInfo = aInfo; vAccent = aAccent;",
    head: P.CUTOUT,
    main: RACK,
  })
  const geos = []
  const LED = [0x34ff9a, 0x4fc8ff, 0xffb020]
  for (const r of L.racks) {
    const x0 = X(r.i0) + 0.15, z0 = Z(r.j0) + 0.3, x1 = X(r.i1) - 0.15, z1 = Z(r.j1) - 0.3
    geos.push(P.facadeBox(x0, z0, x1, z1, 0, 2.5, [2.5, (r.seed % 1000) / 37, 0], rng.pick(LED)))
    light.rect((x0 + x1) / 2, z1 + 1.1, x1 - x0, 1.6, 0x2a90c0, 0.22, 1)
    light.rect((x0 + x1) / 2, z0 - 1.1, x1 - x0, 1.6, 0x2a90c0, 0.18, 1)
  }
  for (const t of L.towers) {
    const h = L.heights[t.j0 * L.cols + t.i0]
    geos.push(P.facadeBox(X(t.i0) + 0.1, Z(t.j0) + 0.1, X(t.i1) - 0.1, Z(t.j1) - 0.1, 0, h, [h, (t.seed % 1000) / 37, 1], 0x4fc8ff))
    light.splat((X(t.i0) + X(t.i1)) / 2, (Z(t.j0) + Z(t.j1)) / 2, 4.5, 0x4fc8ff, 0.3)
  }
  for (const w of L.walls.filter((w) => w.kind === "edge")) geos.push(P.facadeBox(w.x - w.w / 2, w.z - w.d / 2, w.x + w.w / 2, w.z + w.d / 2, 0, w.h, [w.h, rng() * 30, 2], 0x34ff9a))
  // the floor above: the hall's walls run on as dark galleries past the edge
  for (const [x0, z0, x1, z1] of [[-W / 2 - 30, -D / 2 - 30, W / 2 + 30, -D / 2], [-W / 2 - 30, -D / 2, -W / 2, D / 2 + 30], [W / 2, -D / 2, W / 2 + 30, D / 2 + 30]])
    geos.push(P.facadeBox(x0, z0, x1, z1, 0, 5.4, [5.4, rng() * 30, 3], 0x1a4a60))
  group.add(new THREE.Mesh(P.mergeGeometries(geos), rackMat))
  for (const g of geos) g.dispose()

  // ---- cable trays over the rack rows, and the light bars hanging over the aisles
  const trayMat = new THREE.MeshLambertMaterial({ color: 0x1c2630, emissive: 0x04080a })
  const cableMats = [0x34ff9a, 0x4fc8ff].map((c) => new THREE.MeshBasicMaterial({ color: P.hdr(c, 1.3) }))
  const barMat = new THREE.MeshBasicMaterial({ color: P.hdr(0xdff6ff, 1.25) })
  const housing = new THREE.MeshLambertMaterial({ color: 0x1a2028, emissive: 0x05080a })
  const fittings = new THREE.Group()
  for (const r of L.racks) {
    const x0 = X(r.i0), x1 = X(r.i1), zc = (Z(r.j0) + Z(r.j1)) / 2
    P.box(trayMat, x1 - x0, 0.08, 0.6, (x0 + x1) / 2, 2.62, zc, fittings)
    P.box(cableMats[r.seed % 2], x1 - x0 - 0.2, 0.06, 0.12, (x0 + x1) / 2, 2.68, zc + 0.12, fittings)
  }
  const rowsZ = [...new Set(L.racks.map((r) => r.j1))]
  for (const j of rowsZ) {
    const z = Z(j) + cell * 0.75
    for (let x = -W / 2 + 6; x < W / 2 - 6; x += 9) {
      if (Math.abs(x) < 10 && Math.abs(z) < 8) continue
      P.box(housing, 5.2, 0.16, 0.5, x, 5.7, z, fittings)
      P.box(barMat, 4.8, 0.04, 0.12, x, 5.6, z + 0.26, fittings)
      light.rect(x, z, 6, 2.4, 0xbfe8ff, 0.22, 1.5)
    }
  }
  group.add(P.mergeByMaterial(fittings))

  // ---- terminals: a console with a glowing screen of scrolling code
  const screenTex = codeTexture(THREE)
  const screenMat = new THREE.MeshBasicMaterial({ map: screenTex, color: P.hdr(0xffffff, 1.6), transparent: true })
  const consoleMat = new THREE.MeshLambertMaterial({ color: 0x223040, emissive: 0x050a10 })
  const consoles = new THREE.Group()
  for (const t of L.terminals) {
    const c = L.spots.terminal.find((s) => Math.abs(s.x - (X(t.i) + 1)) < 0.01 && Math.abs(s.z - (Z(t.j) + 1)) < 0.01) ?? { x: X(t.i) + 1, z: Z(t.j) + 1 }
    P.box(consoleMat, 1.5, 0.9, 1.0, c.x, 0.45, c.z, consoles)
    P.box(consoleMat, 1.5, 0.7, 0.15, c.x, 1.15, c.z - 0.4, consoles)
    const s = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 0.6), screenMat)
    s.position.set(c.x, 1.18, c.z - 0.31)
    s.rotation.x = -0.25
    group.add(s)
    light.splat(c.x, c.z + 0.8, 2.8, 0x34ff9a, 0.45)
  }
  group.add(P.mergeByMaterial(consoles))

  // ---- the data core: a column of light in a cage, rings turning round it
  const coreX = (X(L.core.i0) + X(L.core.i1)) / 2, coreZ = (Z(L.core.j0) + Z(L.core.j1)) / 2
  const coreMat = new THREE.ShaderMaterial({
    uniforms: { ...P.shared, uColor: { value: P.hdr(0x34ff9a, 1) } },
    vertexShader: "varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
    fragmentShader: `uniform float uTime; uniform vec3 uColor; varying vec3 vP;
      void main(){ float a = atan(vP.z, vP.x);
        float bands = 0.6 + 0.4 * sin(vP.y * 9.0 - uTime * 6.0);
        float streams = smoothstep(0.7, 1.0, sin(a * 8.0 + vP.y * 2.0 + uTime * 2.0));
        gl_FragColor = vec4(uColor * (1.2 * bands + streams * 2.0) + vec3(0.6) * streams, 1.0); }`,
  })
  const coreCol = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.1, 7, 24, 1, true), coreMat)
  coreCol.position.set(coreX, 3.5, coreZ)
  group.add(coreCol)
  const cage = new THREE.MeshLambertMaterial({ color: 0x2a3640, emissive: 0x060a0c })
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2
    P.box(cage, 0.18, 7.2, 0.18, coreX + Math.cos(a) * 1.7, 3.6, coreZ + Math.sin(a) * 1.7, group)
  }
  const ringMat = new THREE.MeshBasicMaterial({ color: P.hdr(0x4fc8ff, 2.2) })
  const rings = [1.2, 3.2, 5.4].map((y, k) => {
    const r = new THREE.Mesh(new THREE.TorusGeometry(2.2 + k * 0.25, 0.05, 4, 40), ringMat)
    r.position.set(coreX, y, coreZ)
    r.rotation.x = Math.PI / 2
    group.add(r)
    return r
  })
  light.splat(coreX, coreZ, 11, 0x34ff9a, 0.7)
  light.splat(coreX, coreZ, 5, 0xffffff, 0.4)

  // ---- the floor: raised tiles, perforated vents, a holo grid, the scan, trenches
  const mask = new Uint8Array(L.cols * L.depth * 4)
  L.rows.forEach((row, j) => { for (let i = 0; i < row.length; i++) { const k = (j * L.cols + i) * 4; mask[k] = row[i] === "~" ? 255 : 0; mask[k + 1] = row[i] === "#" ? 255 : 0; mask[k + 3] = 255 } })
  const maskTex = new THREE.DataTexture(mask, L.cols, L.depth, THREE.RGBAFormat)
  maskTex.magFilter = maskTex.minFilter = THREE.LinearFilter
  maskTex.needsUpdate = true
  const lightTex = light.texture()
  const floorMat = P.worldMaterial({
    uniforms: { uMask: { value: maskTex }, uSize: { value: new THREE.Vector2(W, D) }, uCore: { value: new THREE.Vector2(coreX, coreZ) }, ...light.uniforms(lightTex) },
    head: `${P.LIGHT_GLSL}\nuniform sampler2D uMask; uniform vec2 uSize; uniform vec2 uCore;`,
    main: FLOOR,
  })
  group.add(new THREE.Mesh(new THREE.PlaneGeometry(W + 80, D + 80).rotateX(-Math.PI / 2), floorMat))

  const motes = P.createWeather("motes", { count: 900, color: 0x7fffd0, strength: 0.5, box: [60, 6, 48] })
  group.add(motes)

  const markStyle = { shape: "square", base: 0x04100e, column: 7, posts: 4 }
  return {
    group,
    update(dt, t) {
      P.tick(stage, t)
      rings.forEach((r, k) => { r.rotation.z = t * (k % 2 ? -0.6 : 0.8); r.position.y = [1.2, 3.2, 5.4][k] + Math.sin(t * 1.3 + k) * 0.2 })
      screenTex.offset.y = -((t * 0.15) % 1)
    },
    mark: (spot, opts = {}) => {
      const m = P.createMark(spot, opts, markStyle)
      group.add(m.object)
      return m
    },
  }
}

// Scrolling green code for the terminals' screens.
const codeTexture = (THREE) => {
  const c = document.createElement("canvas")
  c.width = 256; c.height = 256
  const g = c.getContext("2d")
  g.fillStyle = "#021008"; g.fillRect(0, 0, 256, 256)
  g.font = "14px ui-monospace, monospace"
  for (let y = 12; y < 256; y += 15) {
    g.fillStyle = Math.random() < 0.15 ? "#ffd060" : "#3cff9a"
    let line = ""
    for (let k = 0; k < 28; k++) line += Math.random() < 0.2 ? " " : "0123456789ABCDEF<>/{}"[Math.floor(Math.random() * 22)]
    g.fillText(line, 8, y)
  }
  g.strokeStyle = "#3cff9a"; g.lineWidth = 4; g.strokeRect(2, 2, 252, 252)
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  return t
}

// Racks (style 0): server units stacked, blinking status lights, vents; a cable tray on top.
// Cooling towers (1): ribbed with a fan grille on top. Walls (2): panels with a lit rail.
// Galleries past the edge (3): dark, a strip of light.
const RACK = /* glsl */ `
  float seed = vInfo.y, style = vInfo.z, h = vInfo.x;
  if (style < 1.5) cutout(2.6);
  if (vN.y > 0.5) {
    vec2 lp = vW.xz - vRect.xy, size = vRect.zw - vRect.xy;
    float edge = min(min(lp.x, size.x - lp.x), min(lp.y, size.y - lp.y));
    col = vec3(0.03, 0.04, 0.05) * (0.8 + 0.4 * vnoise(vW.xz * 3.0));
    if (style > 0.5 && style < 1.5) {
      vec2 c = (vRect.xy + vRect.zw) * 0.5;
      float r = length(vW.xz - c);
      float blade = step(0.5, fract(atan(vW.z - c.y, vW.x - c.x) * 1.27 + uTime * 3.0));
      col += vec3(0.2, 0.6, 0.8) * (1.0 - smoothstep(0.65, 0.75, r)) * (0.15 + 0.25 * blade);
      col += vec3(0.3, 0.8, 1.0) * (1.0 - smoothstep(0.03, 0.08, abs(r - 0.78))) * 1.2;
    }
    col += vAccent * (1.0 - smoothstep(0.02, 0.08, edge)) * (style > 2.5 ? 0.0 : 0.7);
  } else {
    float u = abs(vN.x) > 0.5 ? vW.z : vW.x;
    float v = vW.y;
    col = vec3(0.028, 0.034, 0.042);
    if (style < 0.5) {
      // server units: a slot every 0.22, lights at their left end
      float unit = floor(v / 0.22), fu = fract(v / 0.22);
      float bay = floor(u / 0.6), fb = fract(u / 0.6);
      float slot = step(0.12, fu) * step(fu, 0.88);
      float r = hash12(vec2(unit, bay) + seed);
      col = mix(vec3(0.018, 0.02, 0.026), vec3(0.05, 0.058, 0.07) * (0.7 + 0.5 * r), slot);
      float vent = step(0.5, fract(u * 12.0)) * step(0.3, fu) * step(fu, 0.7) * step(0.35, fb);
      col -= vent * 0.02;
      float blink = step(0.5, fract(uTime * (0.5 + r * 3.0) + r * 7.0));
      float led = (1.0 - smoothstep(0.03, 0.06, length(vec2(fb - 0.12, (fu - 0.5) * 0.36)))) * slot;
      vec3 lc = r > 0.9 ? vec3(1.0, 0.25, 0.1) : r > 0.6 ? vAccent : vec3(0.3, 0.75, 1.0);
      col += lc * led * (0.4 + 2.2 * blink * step(0.25, r));
      float bar = (1.0 - smoothstep(0.01, 0.04, abs(fb - 0.6))) * step(0.5, r) * slot;
      col += vAccent * bar * 0.25;
      col *= step(0.12, v) * 0.85 + 0.15;
      col += vAccent * (1.0 - smoothstep(0.02, 0.06, abs(v - h + 0.05))) * 0.5;
    } else if (style < 1.5) {
      float rib = step(0.5, fract(u * 3.0));
      col = vec3(0.04, 0.05, 0.06) * (0.8 + 0.3 * rib);
      col += vec3(0.3, 0.8, 1.0) * (1.0 - smoothstep(0.02, 0.06, abs(v - 0.6))) * 0.8;
      col += vec3(0.3, 0.8, 1.0) * step(0.85, fract(v * 0.8 + uTime * 0.3)) * 0.06;
    } else {
      // panels with seams, a lit rail at hip height, a vent band near the top
      vec2 pnl = abs(fract(vec2(u / 2.0, v / 1.4)) - 0.5);
      col = vec3(0.035, 0.042, 0.05) - smoothstep(0.46, 0.5, max(pnl.x, pnl.y)) * 0.015;
      col += vAccent * (1.0 - smoothstep(0.02, 0.07, abs(v - 1.0))) * (style > 2.5 ? 0.2 : 0.9);
      col += vec3(0.5, 0.8, 1.0) * (1.0 - smoothstep(0.03, 0.1, abs(v - h + 0.4))) * 0.4 * step(style, 2.5);
    }
    col *= vN.z > 0.5 ? 1.0 : 0.75;
  }
`

const FLOOR = /* glsl */ `
  vec2 p = vW.xz;
  vec2 uv = p / uSize + 0.5;
  vec4 m = texture2D(uMask, uv);
  vec2 t = fract(p);
  vec2 tile = abs(t - 0.5);
  float seam = smoothstep(0.46, 0.5, max(tile.x, tile.y));
  vec2 id = floor(p);
  float r = hash12(id);
  col = vec3(0.016, 0.021, 0.026) * (0.8 + 0.4 * r) - seam * 0.012;
  // perforated vent tiles
  float perf = step(0.8, r) * step(0.5, length(fract(t * 6.0) - 0.5) < 0.22 ? 1.0 : 0.0);
  col -= perf * 0.018;
  col += vec3(0.02, 0.07, 0.1) * step(0.8, r) * 0.2;
  // the holo grid and its scan
  vec2 g = abs(fract(p / 2.0) - 0.5);
  float line = 1.0 - smoothstep(0.0, 0.025, 0.5 - max(g.x, g.y));
  float scan = exp(-abs(fract((p.y + p.x * 0.2) / 40.0 - uTime * 0.08) - 0.5) * 40.0);
  col += vec3(0.1, 0.55, 0.7) * line * (0.07 + scan * 1.2);
  // rings round the core
  float rc = length(p - uCore);
  col += vec3(0.2, 1.0, 0.6) * (1.0 - smoothstep(0.03, 0.1, abs(fract(rc / 3.0 - uTime * 0.25) - 0.5) * 3.0)) * smoothstep(14.0, 3.0, rc) * 0.35;
  // trenches: a channel of hot cable with pulses running down it
  float trench = smoothstep(0.3, 0.7, m.r);
  if (trench > 0.01) {
    vec2 c = fract(p) - 0.5;
    float cable = smoothstep(0.12, 0.0, abs(fract(p.x * 1.5) - 0.5) - 0.18);
    float pulse = pow(0.5 + 0.5 * sin(p.y * 1.6 - uTime * 7.0 + p.x), 6.0);
    vec3 tc = vec3(0.012, 0.01, 0.012) + vec3(1.0, 0.3, 0.05) * cable * (0.12 + pulse * 0.9);
    col = mix(col, tc, trench);
  }
  vec3 l = lightAt(p);
  col += l * l * 0.45 + l * 0.05;
  // contact shadow at the foot of what stands
  float wide = texture2D(uMask, uv + vec2(0.0, 0.6) / uSize).g + texture2D(uMask, uv + vec2(0.6, 0.0) / uSize).g + texture2D(uMask, uv - vec2(0.6, 0.0) / uSize).g + texture2D(uMask, uv - vec2(0.0, 0.6) / uSize).g;
  col *= 1.0 - wide * 0.12;
`

export default { name: "vault", label: "Vault", look, layout, build }
