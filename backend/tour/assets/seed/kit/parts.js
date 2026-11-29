// What the settings (kit/settings/*.js), the actors (kit/actors/*.js) and kit/fx3d.js share for
// drawing: HDR colours, soft glows, a baked light map, merged geometry, neon signs, weather, and
// the objective ring a setting's mark() draws. After NIGHTHAUL's render/common.js and city.js.
// Everything here is cheap on software GL: few materials (each one is a shader to compile), no
// lights added, glow from colours brighter than 1 that the bloom picks up.
// No three.js import here: settings are imported by kit/sim.mjs in node for their layouts, so
// the parts are made from the THREE that build() is given: const P = partsFor(THREE).
const made = new WeakMap()
export const partsFor = (THREE) => {
if (made.has(THREE)) return made.get(THREE)

// ------------------------------------------------------------------ colour and glow

// HDR colour: values above 1 are what the bloom pass picks up.
const hdr = (color, k = 1) => new THREE.Color(color).multiplyScalar(k)

let glowTex = null
// Soft radial falloff used by glows, sprites and particles.
const glowTexture = () => {
  if (glowTex) return glowTex
  const c = document.createElement("canvas")
  c.width = c.height = 64
  const g = c.getContext("2d")
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32)
  grd.addColorStop(0, "rgba(255,255,255,1)")
  grd.addColorStop(0.18, "rgba(255,255,255,0.65)")
  grd.addColorStop(0.45, "rgba(255,255,255,0.2)")
  grd.addColorStop(1, "rgba(255,255,255,0)")
  g.fillStyle = grd
  g.fillRect(0, 0, 64, 64)
  glowTex = new THREE.CanvasTexture(c)
  glowTex.userData.shared = true
  return glowTex
}

const additive = (color, opacity = 1, extra = {}) =>
  new THREE.MeshBasicMaterial({ color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false, ...extra })

const basic = (color, k = 2) => new THREE.MeshBasicMaterial({ color: hdr(color, k) })

const shareGeo = (g) => { g.userData.shared = true; return g }
const GEO = {
  unit: shareGeo(new THREE.BoxGeometry(1, 1, 1)),
  splat: shareGeo(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2)),
  ring: shareGeo(new THREE.RingGeometry(0.9, 1.03, 48).rotateX(-Math.PI / 2)),
  thinRing: shareGeo(new THREE.RingGeometry(0.96, 1, 72).rotateX(-Math.PI / 2)),
  arc: shareGeo(new THREE.RingGeometry(0.92, 1, 32, 1, 0, Math.PI * 0.35).rotateX(-Math.PI / 2)),
  disc: shareGeo(new THREE.CircleGeometry(1, 28).rotateX(-Math.PI / 2)),
  beam: shareGeo(new THREE.CylinderGeometry(1, 1, 1, 20, 1, true).translate(0, 0.5, 0)),
  shield: shareGeo(new THREE.IcosahedronGeometry(1, 1)),
  cube: shareGeo(new THREE.BoxGeometry(0.2, 0.2, 0.2)),
}

// A flat glow lying on the ground: the cheap stand-in for a point light.
const floorGlow = (color, size, opacity = 0.5) => {
  const m = new THREE.Mesh(GEO.splat, additive(color, opacity, { map: glowTexture() }))
  m.scale.set(size, 1, size)
  m.position.y = 0.06
  m.renderOrder = 2
  return m
}

// A box mesh of the shared unit cube, scaled and placed.
const box = (mat, w, h, d, x, y, z, parent) => {
  const m = new THREE.Mesh(GEO.unit, mat)
  m.scale.set(w, h, d)
  m.position.set(x, y, z)
  parent?.add(m)
  return m
}

// ------------------------------------------------------------------ geometry

// Merges geometries into one (non-indexed; the attributes the first one has).
const mergeGeometries = (list) => {
  const geos = list.filter(Boolean).map((g) => (g.index ? g.toNonIndexed() : g))
  if (!geos.length) return new THREE.BufferGeometry()
  const names = Object.keys(geos[0].attributes).filter((n) => geos.every((g) => g.attributes[n]))
  const out = new THREE.BufferGeometry()
  for (const name of names) {
    const size = geos[0].attributes[name].itemSize
    let total = 0
    for (const g of geos) total += g.attributes[name].count * size
    const arr = new Float32Array(total)
    let o = 0
    for (const g of geos) {
      const a = g.attributes[name]
      for (let i = 0; i < a.count; i++) for (let c = 0; c < size; c++) arr[o++] = a.array[i * size + c] ?? a.getComponent(i, c)
    }
    out.setAttribute(name, new THREE.BufferAttribute(arr, size))
  }
  out.computeBoundingSphere()
  return out
}

// Collapses a group of small meshes into one draw call per material.
const mergeByMaterial = (root) => {
  root.updateMatrixWorld(true)
  const byMat = new Map()
  root.traverse((o) => {
    if (!o.isMesh) return
    const g = o.geometry.clone().applyMatrix4(o.matrixWorld)
    if (!byMat.has(o.material)) byMat.set(o.material, [])
    byMat.get(o.material).push(g)
  })
  const out = new THREE.Group()
  for (const [mat, list] of byMat) {
    out.add(new THREE.Mesh(mergeGeometries(list), mat))
    for (const g of list) g.dispose()
  }
  return out
}

// A box carrying per-vertex data for the facade shaders: its footprint (aRect), height, seed
// and style (aInfo) and an accent colour.
const facadeBox = (x0, z0, x1, z1, y0, y1, info, accent) => {
  const g = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0).toNonIndexed()
  g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2)
  const n = g.attributes.position.count
  const rect = new Float32Array(n * 4), inf = new Float32Array(n * 3), acc = new Float32Array(n * 3)
  const c = new THREE.Color(accent)
  for (let i = 0; i < n; i++) {
    rect.set([x0, z0, x1, z1], i * 4)
    inf.set([info[0], info[1], info[2] ?? 0], i * 3)
    acc.set([c.r, c.g, c.b], i * 3)
  }
  g.setAttribute("aRect", new THREE.BufferAttribute(rect, 4))
  g.setAttribute("aInfo", new THREE.BufferAttribute(inf, 3))
  g.setAttribute("aAccent", new THREE.BufferAttribute(acc, 3))
  g.deleteAttribute("uv")
  return g
}

// ------------------------------------------------------------------ shaders

const NOISE = /* glsl */ `
  float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y);
  }
  float fbm(vec2 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 3; i++) { v += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; } return v; }
`

// Uniforms every setting's materials share, set once a frame by tick().
const shared = {
  uTime: { value: 0 },
  uFocus: { value: new THREE.Vector3() }, // the world point the camera follows
  uFocusNdc: { value: new THREE.Vector3() }, // it on screen: x, y in NDC, z its view depth
  uAspect: { value: 1.7 },
}

const tmp = new THREE.Vector3()
// Where the camera looks: the followed object, else the rig's target.
const focusOf = (stage) => {
  const o = stage?.cam?.object
  if (o) return o.getWorldPosition(tmp)
  return tmp.copy(stage?.cam?.target ?? tmp.set(0, 0, 0))
}

// Moves the shared uniforms on: the time, and where the followed point is on screen (the
// see-through window round it in tall facades).
const tick = (stage, t) => {
  shared.uTime.value = t % 1000
  const f = focusOf(stage)
  shared.uFocus.value.set(f.x, 0, f.z)
  const cam = stage?.camera
  if (!cam) return
  cam.updateMatrixWorld()
  tmp.set(f.x, 1.2, f.z)
  const depth = -tmp.clone().applyMatrix4(cam.matrixWorldInverse).z
  tmp.project(cam)
  shared.uFocusNdc.value.set(tmp.x, tmp.y, depth)
  shared.uAspect.value = cam.aspect || 1.7
}

const VERT_HEAD = /* glsl */ `
  #include <fog_pars_vertex>
  varying vec3 vW; varying vec3 vN; varying vec4 vClip; varying float vDepth;
`
const VERT_BODY = /* glsl */ `
  vN = normalize(mat3(modelMatrix) * normal);
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  vec4 mvPosition = viewMatrix * w;
  vDepth = -mvPosition.z;
  gl_Position = projectionMatrix * mvPosition;
  vClip = gl_Position;
  #include <fog_vertex>
`

// A world shader with the scene's fog: `head` and `main` are GLSL for the fragment shader,
// `main` sets `col`. vW (world position), vN (world normal), vClip and vDepth are there, and
// `vary` adds attributes and varyings (`attribute vec3 aX;` + a line copying them in `copy`).
const worldMaterial = ({ uniforms = {}, head = "", main, vary = "", copy = "", vertex = "", defines = {}, ...extra }) => {
  const mat = new THREE.ShaderMaterial({
    defines,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {}]),
    vertexShader: `${VERT_HEAD}\n${vary}\nvoid main() {\n${copy}\n${VERT_BODY.replace("vec4 w = modelMatrix * vec4(position, 1.0);", `vec3 pos = position; ${vertex} vec4 w = modelMatrix * vec4(pos, 1.0);`)}\n}`,
    fragmentShader: /* glsl */ `
      #include <fog_pars_fragment>
      ${NOISE}
      uniform float uTime; uniform vec3 uFocus; uniform vec3 uFocusNdc; uniform float uAspect;
      varying vec3 vW; varying vec3 vN; varying vec4 vClip; varying float vDepth;
      ${vary.replace(/attribute\s+\w+\s+\w+;/g, "")}
      ${head}
      void main() {
        vec3 col = vec3(0.0);
        ${main}
        gl_FragColor = vec4(max(col, 0.0), 1.0);
        #include <fog_fragment>
      }`,
    fog: true,
    ...extra,
  })
  // the merge copies values; the shared uniforms must stay the same objects
  Object.assign(mat.uniforms, shared, uniforms)
  return mat
}

// The see-through window round the followed runner, for anything tall: dithered, as NIGHTHAUL.
const CUTOUT = /* glsl */ `
  float bayer4(vec2 p) {
    p = mod(floor(p), 4.0);
    float a = mod(p.x * 2.0 + p.y * 3.0, 4.0);
    vec2 q = floor(p / 2.0);
    float b = mod(q.x * 2.0 + q.y * 3.0, 4.0);
    return (a * 4.0 + b + 0.5) / 16.0;
  }
  void cutout(float minY) {
    vec2 ndc = vClip.xy / vClip.w;
    vec2 d = (ndc - uFocusNdc.xy) * vec2(uAspect, 1.0);
    float hole = (1.0 - smoothstep(0.16, 0.34, length(d * vec2(0.85, 1.0)))) * step(vDepth, uFocusNdc.z - 1.5) * step(minY, vW.y);
    if (hole * 0.94 > bayer4(gl_FragCoord.xy)) discard;
  }
`

// ------------------------------------------------------------------ light map

// A canvas the size of the arena (and a margin round it) that settings paint light onto:
// ground shaders sample it for bounce light and reflections. Additive, so splats pile up.
const createLightmap = (w, d, { px = 512, margin = 16 } = {}) => {
  const W = w + margin * 2, D = d + margin * 2
  const c = document.createElement("canvas")
  const scale = px / Math.max(W, D)
  c.width = Math.ceil(W * scale)
  c.height = Math.ceil(D * scale)
  // a CPU-backed canvas: on software GL a GPU canvas defers its blurs to the first frame
  const g = c.getContext("2d", { willReadFrequently: true })
  g.fillStyle = "#000"
  g.fillRect(0, 0, c.width, c.height)
  const toPx = (x, z) => [(x + W / 2) * scale, (z + D / 2) * scale]
  const rgb = (color) => {
    const col = new THREE.Color(color)
    return `${Math.round(col.r * 255)},${Math.round(col.g * 255)},${Math.round(col.b * 255)}`
  }
  const api = {
    canvas: c, W, D,
    // A soft round pool of light.
    splat(x, z, r, color, a = 0.5, sx = 1, sz = 1) {
      const [px0, pz0] = toPx(x, z)
      g.save()
      g.globalCompositeOperation = "lighter"
      g.translate(px0, pz0)
      g.scale(sx, sz)
      const R = r * scale
      const grd = g.createRadialGradient(0, 0, 0, 0, 0, R)
      const c0 = rgb(color)
      grd.addColorStop(0, `rgba(${c0},${a})`)
      grd.addColorStop(0.4, `rgba(${c0},${a * 0.4})`)
      grd.addColorStop(1, `rgba(${c0},0)`)
      g.fillStyle = grd
      g.fillRect(-R, -R, R * 2, R * 2)
      g.restore()
    },
    // A lit rectangle with soft edges (a lit strip, a window's spill).
    rect(x, z, w0, d0, color, a = 0.4, blur = 1) {
      const [px0, pz0] = toPx(x - w0 / 2, z - d0 / 2)
      g.save()
      g.globalCompositeOperation = "lighter"
      g.filter = blur > 0 ? `blur(${Math.max(1, blur * scale)}px)` : "none"
      g.fillStyle = `rgba(${rgb(color)},${a})`
      g.fillRect(px0, pz0, w0 * scale, d0 * scale)
      g.restore()
    },
    // A dark patch: a baked shadow (multiplied in).
    shade(x, z, w0, d0, a = 0.5, blur = 1.2) {
      const [px0, pz0] = toPx(x - w0 / 2, z - d0 / 2)
      g.save()
      g.globalCompositeOperation = "multiply"
      g.filter = `blur(${Math.max(1, blur * scale)}px)`
      const v = Math.round(255 * (1 - a))
      g.fillStyle = `rgb(${v},${v},${v})`
      g.fillRect(px0, pz0, w0 * scale, d0 * scale)
      g.restore()
    },
    texture() {
      const t = new THREE.CanvasTexture(c)
      t.colorSpace = THREE.NoColorSpace
      t.flipY = false
      return t
    },
    // GLSL to read it: lightAt(world xz) → rgb.
    uniforms(tex) { return { uLight: { value: tex }, uLightBox: { value: new THREE.Vector2(W, D) } } },
  }
  return api
}

const LIGHT_GLSL = /* glsl */ `
  uniform sampler2D uLight; uniform vec2 uLightBox;
  vec3 lightAt(vec2 p) { return texture2D(uLight, p / uLightBox + 0.5).rgb; }
`

// ------------------------------------------------------------------ signs

const WORDS = [
  "KURO·SAI", "ZENITH", "OSSIA", "VANTA BANK", "NOODLE//9", "SYNTHSKIN", "HOTEL ETERNA", "BLACKWIRE",
  "MIRAI", "CHROME DOC", "PACHINKO", "ARASHI", "NEUROLUX", "24H", "KAIJU COLA", "HALCYON", "DATAHAUS",
]
const WORDS_JP = ["電脳街", "ネオン", "義体修理", "拉麺", "夜市", "酒場", "未来都市", "質屋", "サイバー", "薬局", "無人", "電気", "龍"]

const signCache = new Map()
// A neon sign as a texture: a dark plate, a coloured frame and glowing letters.
const signTexture = (word, color, { vertical = false } = {}) => {
  const key = `${word}|${color}|${vertical}`
  if (signCache.has(key)) return signCache.get(key)
  const c = document.createElement("canvas")
  const g = c.getContext("2d")
  const font = '700 64px "Chakra Petch", "Noto Sans CJK JP", "Noto Sans JP", sans-serif'
  g.font = font
  if (vertical) { c.width = 96; c.height = [...word].length * 78 + 30 }
  else { c.width = Math.ceil(g.measureText(word).width) + 56; c.height = 104 }
  g.fillStyle = "rgba(8,4,18,0.85)"
  g.fillRect(0, 0, c.width, c.height)
  const css = `#${new THREE.Color(color).getHexString()}`
  g.strokeStyle = css
  g.lineWidth = 5
  g.strokeRect(6, 6, c.width - 12, c.height - 12)
  g.font = font
  g.textAlign = "center"
  g.textBaseline = "middle"
  g.fillStyle = css
  const draw = () => {
    if (vertical) [...word].forEach((ch, i) => g.fillText(ch, c.width / 2, 54 + i * 78))
    else g.fillText(word, c.width / 2, c.height / 2 + 4)
  }
  g.shadowColor = css
  g.shadowBlur = 14
  draw()
  g.shadowBlur = 0
  g.globalAlpha = 0.55
  g.fillStyle = "#ffffff"
  draw()
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  const out = { tex, w: c.width, h: c.height }
  signCache.set(key, out)
  return out
}

// A sign mesh: a plane facing (nx, nz), glowing.
const signMesh = (word, color, { height = 1.2, vertical = false, k = 1.6 } = {}) => {
  const t = signTexture(word, color, { vertical })
  const mat = new THREE.MeshBasicMaterial({ map: t.tex, transparent: true, color: hdr(0xffffff, k), depthWrite: false })
  mat.userData.base = k
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry((height * t.w) / t.h, height), mat)
  mesh.renderOrder = 4
  return mesh
}

// ------------------------------------------------------------------ weather

// Weather that follows the camera's focus: rain (falling streaks), snow, ash, dust or embers
// (drifting motes), wind (fast streaks sideways). One draw call, all on the GPU.
const createWeather = (kind, { count = 1800, color = 0x8aa4ff, strength = 0.17, box = [70, 30, 56], wind = [2, 0] } = {}) => {
  if (!kind) return null
  const streak = kind === "rain" || kind === "wind"
  const n = streak ? count : Math.round(count * 0.5)
  const pos = new Float32Array(n * (streak ? 6 : 3))
  const end = new Float32Array(n * (streak ? 2 : 1))
  for (let i = 0; i < n; i++) {
    const x = Math.random(), y = Math.random(), z = Math.random()
    if (streak) { pos.set([x, y, z, x, y, z], i * 6); end.set([0, 1], i * 2) }
    else { pos.set([x, y, z], i * 3); end[i] = Math.random() }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3))
  g.setAttribute("aEnd", new THREE.BufferAttribute(end, 1))
  const fall = { rain: 38, wind: 0.6, snow: 2.2, ash: 1.1, dust: 0.25, embers: -1.6, motes: -0.4 }[kind] ?? 1
  const side = { rain: [wind[0], wind[1]], wind: [34, 6], snow: [1.2, 0.4], ash: [1.6, 0.6], dust: [3.5, 1.2], embers: [0.8, 0.3], motes: [0.2, 0.1] }[kind] ?? wind
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...shared, uColor: { value: hdr(color, 1) }, uStrength: { value: strength }, uBox: { value: new THREE.Vector3(...box) }, uFall: { value: fall }, uSide: { value: new THREE.Vector2(...side) } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `
      attribute float aEnd; uniform float uTime, uFall; uniform vec3 uFocus, uBox; uniform vec2 uSide; varying float vA;
      void main() {
        vec3 p = position * uBox;
        float speed = uFall * (0.8 + fract(position.x * 91.7) * 0.45);
        float t = uTime;
        p.y = mod(p.y - t * speed, uBox.y);
        p.x = mod(p.x + t * uSide.x * (0.8 + fract(position.z * 37.1) * 0.4) - uFocus.x + sin(t * 0.7 + position.z * 30.0) * ${streak ? "0.0" : "1.4"}, uBox.x) - uBox.x * 0.5 + uFocus.x;
        p.z = mod(p.z + t * uSide.y - uFocus.z, uBox.z) - uBox.z * 0.5 + uFocus.z;
        ${streak ? (kind === "wind" ? "p += vec3(-2.6, 0.0, -0.5) * aEnd;" : "p += vec3(0.07, 1.0, 0.0) * aEnd * 1.15;") : ""}
        vA = ${streak ? "(1.0 - aEnd) * 0.9 + 0.1" : "0.5 + 0.5 * sin(aEnd * 40.0 + t * 2.0)"};
        vec4 mv = viewMatrix * vec4(p, 1.0);
        ${streak ? "" : `gl_PointSize = clamp(${kind === "embers" ? "70.0" : kind === "snow" ? "55.0" : "40.0"} / -mv.z, 1.0, 6.0);`}
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uStrength; varying float vA;
      void main() {
        ${streak ? "" : "float d = length(gl_PointCoord - 0.5) * 2.0; if (d > 1.0) discard;"}
        gl_FragColor = vec4(uColor * vA * uStrength${streak ? "" : " * (1.0 - d)"}, 1.0);
      }`,
  })
  const obj = streak ? new THREE.LineSegments(g, mat) : new THREE.Points(g, mat)
  obj.frustumCulled = false
  obj.renderOrder = 20
  return obj
}

// ------------------------------------------------------------------ objective marks

// The objective ring every setting's mark() draws, after NIGHTHAUL's uplink: a base disc, a
// bright rim, dashed arcs that turn, a fill gauge, a light column and a glow. `style` makes it
// the setting's own: { shape: "ring"|"hex"|"square", base: colour, column: height, posts: n }.
const createMark = (at, opts = {}, style = {}) => {
  const root = new THREE.Group()
  root.position.set(at.x, style.y ?? 0, at.z)
  const R = opts.radius ?? at.r ?? 3.2
  let color = new THREE.Color(opts.color ?? style.color ?? 0x29ffa8)
  const own = color.clone()
  const segs = style.shape === "hex" ? 6 : style.shape === "square" ? 4 : 48
  const turn = style.shape === "square" ? Math.PI / 4 : style.shape === "hex" ? Math.PI / 6 : 0
  const baseMat = new THREE.MeshBasicMaterial({ color: style.base ?? 0x0c0a18, transparent: true, opacity: 0.85, depthWrite: false })
  const base = new THREE.Mesh(new THREE.CircleGeometry(R * 0.98, segs, turn).rotateX(-Math.PI / 2), baseMat)
  base.position.y = 0.03
  base.renderOrder = 1
  root.add(base)
  const rimMat = additive(hdr(color, 1.5), 1)
  const rim = new THREE.Mesh(new THREE.RingGeometry(R * 0.94, R, segs, 1, turn).rotateX(-Math.PI / 2), rimMat)
  rim.position.y = 0.06
  root.add(rim)
  const spin = new THREE.Group()
  root.add(spin)
  const arcMat = additive(hdr(color, 1.3), 0.7)
  for (let i = 0; i < 3; i++) {
    const a = new THREE.Mesh(GEO.arc, arcMat)
    a.rotation.y = (i / 3) * Math.PI * 2
    a.scale.setScalar(R * 0.74)
    a.position.y = 0.07
    spin.add(a)
  }
  // The fill gauge: a segmented ring that lights up to `fill`.
  const gaugeMat = new THREE.ShaderMaterial({
    uniforms: { uFill: { value: 0 }, uColor: { value: color.clone() } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: "varying vec2 vP; void main(){ vP = position.xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
    fragmentShader: `uniform float uFill; uniform vec3 uColor; varying vec2 vP;
      void main(){ float a = fract(atan(vP.x, -vP.y) / 6.28318 + 1.0);
        float seg = step(0.14, fract(a * 32.0)); float on = step(a, uFill);
        gl_FragColor = vec4(uColor * (on * 1.3 + 0.1) * seg, 1.0); }`,
  })
  const gauge = new THREE.Mesh(new THREE.RingGeometry(R * 0.5, R * 0.6, 64).rotateX(-Math.PI / 2), gaugeMat)
  gauge.position.y = 0.08
  root.add(gauge)
  const posts = []
  const postMat = basic(color, 1.6)
  for (let i = 0; i < (style.posts ?? 4); i++) {
    const a = (i / (style.posts ?? 4)) * Math.PI * 2 + Math.PI / 4
    const p = box(postMat, 0.22, 0.9, 0.22, Math.cos(a) * R, 0.45, Math.sin(a) * R, root)
    posts.push(p)
  }
  const pillarMat = new THREE.ShaderMaterial({
    uniforms: { uColor: { value: color.clone() }, uStrength: { value: 0.45 }, uTime: shared.uTime },
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }",
    fragmentShader: `uniform vec3 uColor; uniform float uStrength, uTime; varying vec2 vUv;
      void main(){ float fade = pow(clamp(1.0 - vUv.y, 0.0, 1.0), 2.2);
        float bands = 0.7 + 0.3 * sin(vUv.y * 90.0 - uTime * 14.0);
        gl_FragColor = vec4(uColor * fade * bands * uStrength, 1.0); }`,
  })
  const pillar = new THREE.Mesh(GEO.beam, pillarMat)
  pillar.scale.set(R * 0.35, style.column ?? 16, R * 0.35)
  root.add(pillar)
  const glow = floorGlow(color, R * 3, 0.3)
  root.add(glow)
  let pulse = 0, fill = 0, time = 0
  const paint = () => {
    rimMat.color.copy(color).multiplyScalar(1.5)
    arcMat.color.copy(color).multiplyScalar(1.3)
    gaugeMat.uniforms.uColor.value.copy(color)
    postMat.color.copy(color).multiplyScalar(1.6)
    pillarMat.uniforms.uColor.value.copy(color)
    glow.material.color.copy(color)
  }
  const handle = {
    object: root,
    color,
    set(c) { color.set(c ?? own); paint(); return handle },
    fill(v) { fill = Math.max(0, Math.min(1, v || 0)); gaugeMat.uniforms.uFill.value = fill; return handle },
    pulse(s = 1) { pulse = Math.min(2, pulse + s); return handle },
    update(dt) {
      time += dt
      pulse = Math.max(0, pulse - dt * 2)
      spin.rotation.y += dt * (0.7 + fill * 2)
      const k = 1 + Math.min(1, pulse) * 0.5
      pillarMat.uniforms.uStrength.value = Math.min(0.7, (0.32 + fill * 0.2) * k)
      glow.material.opacity = Math.min(0.42, (0.26 + 0.05 * Math.sin(time * 3)) * k)
      rim.scale.setScalar(1 + Math.min(1, pulse) * 0.08)
    },
    remove() {
      root.parent?.remove(root)
      root.traverse((o) => { if (o.geometry && !o.geometry.userData.shared) o.geometry.dispose(); if (o.material && o.material !== postMat) o.material.dispose() })
      postMat.dispose()
    },
  }
  paint()
  return handle
}

// Frees what a setting's group holds.
const disposeTree = (root) => {
  root.traverse((o) => {
    if (o.geometry && !o.geometry.userData.shared) o.geometry.dispose()
    const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : []
    for (const m of mats) {
      if (m.userData.shared) continue
      for (const v of Object.values(m.uniforms ?? {})) if (v?.value?.isTexture && !v.value.userData.shared) v.value.dispose()
      if (m.map && !m.map.userData.shared && m.map !== glowTex) m.map.dispose()
      m.dispose()
    }
  })
}

const api = { hdr, glowTexture, additive, basic, GEO, floorGlow, box, mergeGeometries, mergeByMaterial, facadeBox, NOISE, shared, focusOf, tick, worldMaterial, CUTOUT, createLightmap, LIGHT_GLSL, WORDS, WORDS_JP, signTexture, signMesh, createWeather, createMark, disposeTree }
made.set(THREE, api)
return api
}
