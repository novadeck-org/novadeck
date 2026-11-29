// Draws the arena a world (world.js) describes: a wet neon floor that reflects the glow around
// it, walls and cover with neon trim, a skyline beyond the walls, zones on the floor and the
// things lying about. Shaders after NIGHTHAUL's city.js (wet ground, building trim), made for an
// arena and for software GL: `low` takes the costly parts out.
import * as THREE from "three"
import { WALL, COVER } from "./world.js"
import { floorGlow } from "./actors.js"

const NOISE = /* glsl */ `
  float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y);
  }
  float fbm(vec2 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 3; i++) { v += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; } return v; }
`
const FOG = /* glsl */ `
  uniform vec3 uFogColor; uniform float uFogDensity;
  vec3 applyFog(vec3 col, float depth) { float f = 1.0 - exp(-uFogDensity * uFogDensity * depth * depth); return mix(col, uFogColor, clamp(f, 0.0, 1.0)); }
`
const VERT = /* glsl */ `
  varying vec3 vW; varying vec3 vN; varying float vDepth;
  #ifdef BOX
  attribute vec4 aRect; attribute vec3 aInfo; attribute vec3 aAccent;
  varying vec4 vRect; varying vec3 vInfo; varying vec3 vAccent;
  #endif
  void main() {
    #ifdef BOX
    vRect = aRect; vInfo = aInfo; vAccent = aAccent;
    #endif
    vN = normal;
    vec4 w = modelMatrix * vec4(position, 1.0);
    vW = w.xyz;
    vec4 mv = viewMatrix * w;
    vDepth = -mv.z;
    gl_Position = projectionMatrix * mv;
  }
`

// Walls, cover and skyline towers: dark plated faces, neon seams and a crown line, lit windows
// on what's tall, a roof with a neon lip.
const boxMaterial = (uniforms) => new THREE.ShaderMaterial({
  defines: { BOX: 1 },
  uniforms,
  vertexShader: VERT,
  fragmentShader: /* glsl */ `
    ${NOISE}
    ${FOG}
    uniform float uTime;
    varying vec3 vW; varying vec3 vN; varying float vDepth;
    varying vec4 vRect; varying vec3 vInfo; varying vec3 vAccent;
    void main() {
      float h = vInfo.x, seed = vInfo.y, base = vInfo.z;
      vec3 col;
      if (vN.y > 0.5) {
        vec2 lp = vW.xz - vRect.xy, size = vRect.zw - vRect.xy;
        float edge = min(min(lp.x, size.x - lp.x), min(lp.y, size.y - lp.y));
        vec2 plate = abs(fract(vW.xz / 2.0 + seed * 0.37) - 0.5);
        col = vec3(0.03, 0.026, 0.06) * (0.75 + vnoise(vW.xz * 0.7 + seed) * 0.6) - smoothstep(0.47, 0.5, max(plate.x, plate.y)) * 0.01;
        float lip = 1.0 - smoothstep(0.04, 0.12, abs(edge - 0.1));
        col += vAccent * lip * 1.6;
        col += vAccent * exp(-edge * 2.0) * 0.12;
      } else {
        float u = abs(vN.x) > 0.5 ? vW.z : vW.x;
        float v = vW.y - base;
        float face = vN.x * 1.3 + vN.z * 2.7;
        col = vec3(0.028, 0.022, 0.05) * (0.7 + 0.6 * vnoise(vec2(u * 0.4, v * 0.4) + seed));
        // Panel lines.
        float panel = smoothstep(0.46, 0.5, abs(fract(u / 2.0 + seed) - 0.5));
        col += vec3(0.02, 0.02, 0.05) * panel;
        // Lit windows on tall towers only.
        if (h > 4.0) {
          vec2 grid = vec2(1.1, 1.2);
          vec2 cell = floor(vec2(u / grid.x, v / grid.y)), f = fract(vec2(u / grid.x, v / grid.y));
          float win = step(0.18, f.x) * step(f.x, 0.82) * step(0.25, f.y) * step(f.y, 0.75);
          float r = hash12(cell + seed + face * 13.0);
          float on = step(0.7, r) + step(0.996, hash12(cell + floor(uTime * 3.0))) * 0.6;
          vec3 lightCol = r > 0.93 ? vAccent : (hash12(cell.yx + seed) > 0.5 ? vec3(1.0, 0.58, 0.24) : vec3(0.35, 0.75, 1.0));
          col += win * step(1.5, v) * step(v, h - 0.8) * (vec3(0.01, 0.014, 0.03) + on * lightCol * (0.25 + 0.6 * hash12(cell * 1.7 + seed)));
        }
        // Neon seams at the corners and a crown line along the top.
        float len = abs(vN.x) > 0.5 ? vRect.w - vRect.y : vRect.z - vRect.x;
        float lu = u - (abs(vN.x) > 0.5 ? vRect.y : vRect.x);
        float corner = min(lu, len - lu);
        col += vAccent * (1.0 - smoothstep(0.03, 0.1, abs(corner - 0.16))) * 0.9;
        col += vAccent * (1.0 - smoothstep(0.03, 0.1, abs(v - (h - 0.14)))) * 1.4;
        // A low band that glows off the wet floor.
        col += vAccent * (1.0 - smoothstep(0.0, 0.12, abs(v - 0.18))) * 0.7;
        col += vAccent * exp(-v * 1.6) * 0.06;
        col *= vN.z > 0.5 ? 1.0 : 0.75;
      }
      gl_FragColor = vec4(applyFog(col, vDepth), 1.0);
    }
  `,
})

// A box with the attributes boxMaterial reads.
const box = (x0, z0, x1, z1, y0, y1, seed, accent) => {
  const g = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0)
  g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2)
  const n = g.attributes.position.count
  const rect = new Float32Array(n * 4), info = new Float32Array(n * 3), acc = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) { rect.set([x0, z0, x1, z1], i * 4); info.set([y1 - y0, seed, y0], i * 3); acc.set([accent.r, accent.g, accent.b], i * 3) }
  g.setAttribute("aRect", new THREE.BufferAttribute(rect, 4))
  g.setAttribute("aInfo", new THREE.BufferAttribute(info, 3))
  g.setAttribute("aAccent", new THREE.BufferAttribute(acc, 3))
  g.deleteAttribute("uv")
  return g
}

// One geometry from many, so the walls are one draw call.
const merge = (list) => {
  const out = new THREE.BufferGeometry()
  const names = Object.keys(list[0].attributes)
  for (const name of names) {
    const size = list[0].attributes[name].itemSize
    const data = new Float32Array(list.reduce((s, g) => s + g.attributes[name].count * size, 0))
    let o = 0
    for (const g of list) { data.set(g.attributes[name].array, o); o += g.attributes[name].array.length }
    out.setAttribute(name, new THREE.BufferAttribute(data, size))
  }
  const index = []
  let base = 0
  for (const g of list) { for (const i of g.index.array) index.push(i + base); base += g.attributes.position.count }
  out.setIndex(index)
  list.forEach((g) => g.dispose())
  return out
}

// Greedy rectangles over the cells of one kind, so a long wall is one box, not twenty.
const rects = (world, kind) => {
  const { cols, depth, grid } = world, used = new Uint8Array(cols * depth), out = []
  for (let j = 0; j < depth; j++) for (let i = 0; i < cols; i++) {
    if (used[j * cols + i] || grid[j * cols + i] !== kind) continue
    let w = 1
    while (i + w < cols && !used[j * cols + i + w] && grid[j * cols + i + w] === kind) w++
    let h = 1
    grow: while (j + h < depth) {
      for (let k = 0; k < w; k++) if (used[(j + h) * cols + i + k] || grid[(j + h) * cols + i + k] !== kind) break grow
      h++
    }
    for (let b = 0; b < h; b++) for (let a = 0; a < w; a++) used[(j + b) * cols + i + a] = 1
    out.push({ i, j, w, h })
  }
  return out
}

export const createArenaView = (stage, world, arena, { low = false, random = Math.random } = {}) => {
  const group = new THREE.Group()
  group.name = "arena"
  const look = stage.look
  const accent = new THREE.Color(arena.accent ?? look.accent), accent2 = new THREE.Color(arena.accent2 ?? look.accent2)
  const fog = stage.scene.fog
  const uniforms = { uTime: { value: 0 }, uFogColor: { value: new THREE.Color(fog?.color ?? 0x000000) }, uFogDensity: { value: fog?.density ?? 0 } }
  const { cell, width, height } = world
  const x0 = -width / 2, z0 = -height / 2
  const walls = arena.walls ?? {}

  // ---- walls and cover, one merged mesh
  const boxes = []
  for (const r of rects(world, WALL)) {
    const outer = r.i === 0 || r.j === 0 || r.i + r.w === world.cols || r.j + r.h === world.depth
    boxes.push(box(x0 + r.i * cell, z0 + r.j * cell, x0 + (r.i + r.w) * cell, z0 + (r.j + r.h) * cell, 0, (outer ? walls.outer : walls.height) ?? (outer ? 3.2 : 2.4), random(), outer ? accent2 : accent))
  }
  for (const r of rects(world, COVER)) {
    boxes.push(box(x0 + r.i * cell + 0.1, z0 + r.j * cell + 0.1, x0 + (r.i + r.w) * cell - 0.1, z0 + (r.j + r.h) * cell - 0.1, 0, walls.cover ?? 1.1, random(), accent2))
  }
  // ---- the skyline: towers in rings round the arena, always out past its walls
  const towers = arena.skyline === false ? 0 : low ? 26 : 48
  for (let k = 0; k < towers; k++) {
    const a = (k / towers) * Math.PI * 2 + random() * 0.2
    const ring = 1 + (k % 3) * 0.35
    const rx = (width / 2 + 10) * ring + random() * 8, rz = (height / 2 + 10) * ring + random() * 8
    const cx = Math.cos(a) * rx, cz = Math.sin(a) * rz, s = 4 + random() * 6, h = 8 + random() * 26 * ring
    boxes.push(box(cx - s / 2, cz - s / 2, cx + s / 2, cz + s / 2, 0, h, random(), random() > 0.5 ? accent : accent2))
  }
  const wallMesh = new THREE.Mesh(merge(boxes), boxMaterial(uniforms))
  group.add(wallMesh)

  // ---- the glow the floor reflects: zones and walls, painted once on a canvas (and again when
  // a zone changes colour)
  const px = 8
  const lightCanvas = document.createElement("canvas")
  lightCanvas.width = world.cols * px
  lightCanvas.height = world.depth * px
  const lightTex = new THREE.CanvasTexture(lightCanvas)
  lightTex.colorSpace = THREE.NoColorSpace
  const css = (c) => `rgb(${Math.round(c.r * 255)},${Math.round(c.g * 255)},${Math.round(c.b * 255)})`
  const zoneList = []
  const paint = () => {
    const g = lightCanvas.getContext("2d")
    g.fillStyle = "#000"
    g.fillRect(0, 0, lightCanvas.width, lightCanvas.height)
    g.globalCompositeOperation = "lighter"
    const blob = (x, z, r, c, a) => {
      const cx = ((x - x0) / cell) * px, cz = ((z - z0) / cell) * px, rr = (r / cell) * px
      const grd = g.createRadialGradient(cx, cz, 0, cx, cz, rr)
      grd.addColorStop(0, css(c).replace("rgb", "rgba").replace(")", `,${a})`))
      grd.addColorStop(1, "rgba(0,0,0,0)")
      g.fillStyle = grd
      g.fillRect(cx - rr, cz - rr, rr * 2, rr * 2)
    }
    for (let j = 0; j < world.depth; j++) for (let i = 0; i < world.cols; i++) {
      const k = world.grid[j * world.cols + i]
      if (!k) continue
      const outer = i === 0 || j === 0 || i === world.cols - 1 || j === world.depth - 1
      const c = world.centre(i, j)
      blob(c.x, c.z, cell * 1.4, outer || k === COVER ? accent2 : accent, 0.14)
    }
    for (const z of zoneList) blob(z.x, z.z, z.radius * 2.2, z.color, 0.75)
    g.globalCompositeOperation = "source-over"
    lightTex.needsUpdate = true
  }

  // ---- the floor: wet tiles with puddles that streak the glow, ripples of rain
  const floorSize = Math.max(width, height) * 3 + 160
  const floorMat = new THREE.ShaderMaterial({
    defines: low ? { LOW: 1 } : {},
    uniforms: {
      ...uniforms,
      uLight: { value: lightTex },
      uArena: { value: new THREE.Vector4(x0, z0, width, height) },
      uAccent: { value: accent },
      uAccent2: { value: accent2 },
    },
    vertexShader: VERT,
    fragmentShader: /* glsl */ `
      ${NOISE}
      ${FOG}
      uniform float uTime;
      uniform sampler2D uLight;
      uniform vec4 uArena;
      uniform vec3 uAccent, uAccent2;
      varying vec3 vW; varying vec3 vN; varying float vDepth;
      float ripple(vec2 p) {
        vec2 c = floor(p), f = fract(p) - 0.5;
        float r = hash12(c);
        vec2 off = vec2(hash12(c + 3.1), hash12(c + 7.7)) * 0.5 - 0.25;
        float t = fract(uTime * (0.8 + r * 0.7) + r * 11.0);
        return (1.0 - smoothstep(0.0, 0.035, abs(length(f - off) - t * 0.38))) * (1.0 - t);
      }
      void main() {
        vec2 p = vW.xz;
        vec2 uv = (p - uArena.xy) / uArena.zw;
        float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
        float grain = vnoise(p * 5.0);
        float puddle = smoothstep(0.46, 0.66, fbm(p * 0.13 + 3.0));
        vec3 col = vec3(0.012, 0.011, 0.024) * (0.75 + grain * 0.5);
        // Tiles with thin glowing joints inside the arena, a faint street grid outside.
        vec2 tile = abs(fract(p / 2.0) - 0.5);
        float joint = smoothstep(0.47, 0.5, max(tile.x, tile.y));
        col += mix(uAccent2 * 0.05, uAccent2 * 0.11, inside) * joint;
        vec2 big = abs(fract(p / 8.0) - 0.5);
        col += uAccent * 0.05 * smoothstep(0.485, 0.5, max(big.x, big.y)) * inside;
        // The baked glow, and its streaked reflection in standing water.
        vec3 diff = texture2D(uLight, uv).rgb * inside;
        vec3 refl = vec3(0.0);
        #ifdef LOW
        refl = texture2D(uLight, uv + vec2(0.0, -1.2) / uArena.zw).rgb;
        #else
        vec2 wob = vec2(vnoise(p * 2.3 + uTime * 0.35), vnoise(p * 2.3 - uTime * 0.3)) - 0.5;
        float total = 0.0;
        for (int i = 0; i < 5; i++) {
          float k = float(i), w = 1.0 - k / 5.0;
          refl += texture2D(uLight, uv + vec2(wob.x * 0.7, -k * 0.9 + wob.y * 0.5) / uArena.zw).rgb * w;
          total += w;
        }
        refl /= total;
        #endif
        refl *= inside;
        col += diff * 0.55 * (0.6 + grain * 0.6);
        float streak = 0.55 + 0.9 * smoothstep(0.3, 0.8, vnoise(vec2(p.x * 3.2, p.y * 0.35)));
        col += refl * puddle * streak * 0.9;
        col *= 1.0 - puddle * 0.1;
        #ifndef LOW
        float rip = ripple(p * 1.1) + ripple(p * 1.7 + 4.3);
        col += rip * (puddle * 0.8 + 0.2) * (vec3(0.03, 0.035, 0.07) + diff * 0.2);
        #endif
        // Outside the arena the street fades into the haze.
        col *= mix(0.55, 1.0, inside);
        gl_FragColor = vec4(applyFog(col, vDepth), 1.0);
      }
    `,
  })
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(floorSize, floorSize).rotateX(-Math.PI / 2), floorMat)
  floor.renderOrder = -1
  group.add(floor)

  // ---- zones: a ring on the floor with a fill that shows progress, a hologram column
  const zoneMat = (color) => new THREE.ShaderMaterial({
    uniforms: { uTime: uniforms.uTime, uColor: { value: new THREE.Color(color) }, uFill: { value: 0 }, uPulse: { value: 0 } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
    vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: /* glsl */ `
      uniform float uTime, uFill, uPulse; uniform vec3 uColor; varying vec2 vUv;
      void main() {
        vec2 c = vUv - 0.5; float r = length(c) * 2.0; float a = atan(c.y, c.x) / 6.2831853 + 0.5;
        float rim = 1.0 - smoothstep(0.0, 0.04, abs(r - 0.94));
        float dash = step(0.5, fract(a * 24.0 - uTime * 0.25)) * (1.0 - smoothstep(0.0, 0.025, abs(r - 0.84)));
        float fill = step(a, uFill) * smoothstep(0.98, 0.9, r) * smoothstep(0.7, 0.78, r);
        float wave = (1.0 - smoothstep(0.0, 0.06, abs(r - fract(uTime * 0.6)))) * 0.25 * step(r, 1.0);
        float base = 0.07 * step(r, 0.94);
        float k = rim * 1.6 + dash * 0.8 + fill * 1.4 + wave + base + uPulse * 0.6 * step(r, 1.0);
        gl_FragColor = vec4(uColor * k, 1.0);
      }
    `,
  })
  const columnMat = (color) => new THREE.ShaderMaterial({
    uniforms: { uTime: uniforms.uTime, uColor: { value: new THREE.Color(color) } },
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false,
    vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: /* glsl */ `
      uniform float uTime; uniform vec3 uColor; varying vec2 vUv;
      void main() {
        float fade = pow(1.0 - vUv.y, 2.2);
        float scan = 0.65 + 0.35 * step(0.5, fract(vUv.y * 14.0 - uTime * 1.5));
        gl_FragColor = vec4(uColor * fade * scan * 0.55, 1.0);
      }
    `,
  })
  const columnGeo = new THREE.CylinderGeometry(1, 1, 1, 32, 1, true).translate(0, 0.5, 0)
  const discGeo = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2)
  const addZone = (zone, look2 = {}) => {
    const color = new THREE.Color(look2.color ?? zone.color ?? accent)
    const mesh = new THREE.Group()
    const disc = new THREE.Mesh(discGeo, zoneMat(color))
    disc.scale.setScalar(zone.radius)
    disc.position.y = 0.06
    disc.renderOrder = 3
    mesh.add(disc)
    const column = new THREE.Mesh(columnGeo, columnMat(color))
    column.scale.set(zone.radius * 0.96, look2.column ?? 4, zone.radius * 0.96)
    column.visible = look2.column !== 0
    column.renderOrder = 4
    mesh.add(column)
    mesh.position.set(zone.x, 0, zone.z)
    group.add(mesh)
    const view = {
      zone, mesh, color,
      set: (c) => {
        color.set(c)
        disc.material.uniforms.uColor.value.copy(color)
        column.material.uniforms.uColor.value.copy(color)
        paint()
      },
      fill: (k) => { disc.material.uniforms.uFill.value = Math.max(0, Math.min(1, k)) },
      pulse: () => { disc.material.uniforms.uPulse.value = 1 },
      update: (dt) => { const u = disc.material.uniforms.uPulse; u.value = Math.max(0, u.value - dt * 2.5) },
      remove: () => { group.remove(mesh); zoneList.splice(zoneList.indexOf(zone), 1); paint() },
      get x() { return zone.x }, get z() { return zone.z }, get radius() { return zone.radius },
    }
    zone.color = color
    zoneList.push(zone)
    return view
  }

  // ---- things: glowing shapes that spin and bob over a glow on the floor
  const shapes = {
    gem: () => new THREE.OctahedronGeometry(0.42),
    cube: () => new THREE.BoxGeometry(0.55, 0.55, 0.55),
    orb: () => new THREE.SphereGeometry(0.36, 16, 12),
    coin: () => new THREE.CylinderGeometry(0.38, 0.38, 0.1, 20).rotateX(Math.PI / 2),
    ring: () => new THREE.TorusGeometry(0.36, 0.09, 8, 24),
    crystal: () => new THREE.ConeGeometry(0.3, 0.9, 6),
    shard: () => new THREE.TetrahedronGeometry(0.45),
    star: () => new THREE.IcosahedronGeometry(0.4, 0),
  }
  const shapeGeos = {}
  const addThing = (thing, style = {}) => {
    const kind = shapes[style.shape] ? style.shape : "gem"
    const color = new THREE.Color(style.color ?? accent2)
    const mesh = new THREE.Group()
    const core = new THREE.Mesh((shapeGeos[kind] ??= shapes[kind]()), new THREE.MeshBasicMaterial({ color: color.clone().multiplyScalar(style.glow ?? 2.6), toneMapped: false }))
    core.scale.setScalar(style.size ?? 1)
    const shell = new THREE.Mesh(shapeGeos[kind], new THREE.MeshBasicMaterial({ color, wireframe: true, transparent: true, opacity: 0.5, toneMapped: false }))
    shell.scale.setScalar((style.size ?? 1) * 1.35)
    core.position.y = shell.position.y = style.height ?? 1
    mesh.add(core, shell, floorGlow(color, 2.8 * (style.size ?? 1), 0.55))
    mesh.position.set(thing.x, 0, thing.z)
    const phase = random() * 6.28
    mesh.userData.update = (t) => {
      const y = (style.height ?? 1) + (style.bob === false ? 0 : Math.sin(t * 2.4 + phase) * 0.14)
      core.position.y = shell.position.y = y
      if (style.spin !== false) { core.rotation.y = t * 1.8 + phase; shell.rotation.y = -t * 0.9; shell.rotation.x = t * 0.5 }
    }
    group.add(mesh)
    return mesh
  }

  paint()
  stage.scene.add(group)
  return {
    group, addZone, addThing, paint,
    update: (dt, time) => { uniforms.uTime.value = time % 1000 },
    remove: (mesh) => { group.remove(mesh); mesh.traverse((n) => { if (n.material && n.material !== floorMat) n.material.dispose?.() }) },
  }
}
