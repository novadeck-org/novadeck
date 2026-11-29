// The arena's world: a grid read from a text layout, circle collision against it, sight lines
// and grid A* paths. No three.js here: game.js draws what this file describes.
//   const world = createWorld(arena.layout, legend, { cell: 2 })
//   world.moveCircle(body, dx, dz, r) · world.sight(a, b) · world.path(a, b) · world.randomSpot()
// x runs along a row of the layout, z down its rows; (0, 0) is the arena's centre.

export const OPEN = 0
export const WALL = 1 // blocks movement and sight
export const COVER = 2 // blocks movement, not sight

// What a character of the layout is when the arena's legend doesn't say.
export const BASE_LEGEND = {
  "#": { solid: "wall" },
  "=": { solid: "cover" },
  ".": {},
  " ": {},
  "~": { hazard: true }, // walkable floor a setting marks (water, a drop's edge): games may hurt on it
  P: { spot: "player" },
  B: { spot: "bot" },
}

export const createWorld = (layout, legend = {}, options = {}) => {
  const rows = (Array.isArray(layout) ? layout : String(layout || "").split("\n")).map(String).filter((r) => r.length)
  if (!rows.length) rows.push("#".repeat(24), ...Array.from({ length: 22 }, () => "#" + ".".repeat(22) + "#"), "#".repeat(24))
  const cell = options.cell ?? 2
  const cols = Math.max(...rows.map((r) => r.length)) + 2 // a wall ring around whatever was drawn
  const depth = rows.length + 2
  const grid = new Uint8Array(cols * depth).fill(WALL)
  const keys = { ...BASE_LEGEND, ...legend }
  const spots = {}
  const zones = []
  const width = cols * cell, height = depth * cell
  const centre = (i, j) => ({ x: (i + 0.5) * cell - width / 2, z: (j + 0.5) * cell - height / 2 })
  const unknown = new Set()

  rows.forEach((row, r) => {
    for (let c = 0; c < row.length; c++) {
      const ch = row[c], i = c + 1, j = r + 1
      const key = keys[ch]
      if (!key) unknown.add(ch)
      const k = key || {}
      grid[j * cols + i] = k.solid === "wall" ? WALL : k.solid === "cover" ? COVER : OPEN
      const at = centre(i, j)
      if (k.spot) (spots[k.spot] ??= []).push(at)
      if (k.zone) zones.push({ ...k, kind: k.zone, char: ch, x: at.x, z: at.z, radius: k.radius ?? cell * 1.2, index: zones.filter((z) => z.kind === k.zone).length })
    }
  })
  // Spots the setting gives in world coordinates (kit/settings: layout().spots).
  for (const [kind, list] of Object.entries(options.spots ?? {})) for (const p of list) (spots[kind] ??= []).push({ x: p.x, z: p.z, ...(p.r != null && { r: p.r }) })
  if (unknown.size) console.warn(`arena.layout: no legend entry for ${[...unknown].map((c) => `"${c}"`).join(", ")}; drawn as floor.`)

  const at = (i, j) => (i < 0 || j < 0 || i >= cols || j >= depth ? WALL : grid[j * cols + i])
  const cellOf = (x, z) => ({ i: Math.floor((x + width / 2) / cell), j: Math.floor((z + height / 2) / cell) })
  const kindAt = (x, z) => { const { i, j } = cellOf(x, z); return at(i, j) }
  const solid = (x, z) => kindAt(x, z) !== OPEN

  const open = []
  for (let j = 0; j < depth; j++) for (let i = 0; i < cols; i++) if (grid[j * cols + i] === OPEN) open.push(j * cols + i)

  // Moves a circle by (dx, dz), sliding along walls, in steps short enough not to tunnel.
  const moveCircle = (body, dx, dz, r) => {
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / (r * 0.6)))
    const sx = dx / steps, sz = dz / steps
    let hit = false
    for (let s = 0; s < steps; s++) {
      body.x += sx
      body.z += sz
      for (let pass = 0; pass < 2; pass++) {
        const a = cellOf(body.x - r, body.z - r), b = cellOf(body.x + r, body.z + r)
        for (let j = a.j; j <= b.j; j++) for (let i = a.i; i <= b.i; i++) {
          if (at(i, j) === OPEN) continue
          const x0 = i * cell - width / 2, z0 = j * cell - height / 2
          const nx = Math.max(x0, Math.min(body.x, x0 + cell)), nz = Math.max(z0, Math.min(body.z, z0 + cell))
          const ox = body.x - nx, oz = body.z - nz, d2 = ox * ox + oz * oz
          if (d2 >= r * r) continue
          hit = true
          if (d2 > 1e-9) { const d = Math.sqrt(d2); body.x = nx + (ox / d) * r; body.z = nz + (oz / d) * r }
          else { body.x -= sx; body.z -= sz }
        }
      }
    }
    return hit
  }

  const circleFree = (x, z, r) => {
    const a = cellOf(x - r, z - r), b = cellOf(x + r, z + r)
    for (let j = a.j; j <= b.j; j++) for (let i = a.i; i <= b.i; i++) {
      if (at(i, j) === OPEN) continue
      const x0 = i * cell - width / 2, z0 = j * cell - height / 2
      const nx = Math.max(x0, Math.min(x, x0 + cell)), nz = Math.max(z0, Math.min(z, z0 + cell))
      if ((x - nx) ** 2 + (z - nz) ** 2 < r * r) return false
    }
    return true
  }

  // Distance along a unit direction to the first cell that stops it, up to max.
  const raycast = (x, z, dx, dz, max = 60, through = COVER) => {
    const step = cell * 0.25
    for (let d = step; d < max; d += step) {
      const k = kindAt(x + dx * d, z + dz * d)
      if (k !== OPEN && k !== through) return d
    }
    return max
  }
  // Can a sees b? Walls block sight; cover doesn't.
  const sight = (a, b) => {
    const dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz)
    return d < 1e-6 || raycast(a.x, a.z, dx / d, dz / d, d) >= d
  }
  // Can a circle walk straight from a to b?
  const clear = (a, b, r = 0.6) => {
    const d = Math.hypot(b.x - a.x, b.z - a.z), steps = Math.ceil(d / (cell * 0.4))
    for (let s = 1; s <= steps; s++) if (!circleFree(a.x + ((b.x - a.x) * s) / steps, a.z + ((b.z - a.z) * s) / steps, r)) return false
    return true
  }

  // ---- grid A* (8 directions, no corner cutting, a small cost near walls so paths keep off them)
  const n = cols * depth
  const penalty = new Float32Array(n)
  for (let j = 1; j < depth - 1; j++) for (let i = 1; i < cols - 1; i++) {
    let near = 0
    for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) if (grid[(j + b) * cols + i + a] !== OPEN) near++
    penalty[j * cols + i] = near ? 0.6 : 0
  }
  const g = new Float32Array(n), from = new Int32Array(n), mark = new Uint32Array(n), closed = new Uint32Array(n)
  let stamp = 0
  const openCell = (x, z) => {
    const { i, j } = cellOf(x, z)
    const c = Math.max(1, Math.min(depth - 2, j)) * cols + Math.max(1, Math.min(cols - 2, i))
    if (grid[c] === OPEN) return c
    for (const d of [-1, 1, -cols, cols, -cols - 1, -cols + 1, cols - 1, cols + 1]) if (grid[c + d] === OPEN) return c + d
    return -1
  }
  const toPoint = (c) => centre(c % cols, (c / cols) | 0)

  // Waypoints [{ x, z }] from a to b (a itself left out), or null where b can't be reached.
  const path = (a, b) => {
    const start = openCell(a.x, a.z), goal = openCell(b.x, b.z)
    if (start < 0 || goal < 0) return null
    const s = ++stamp, gx = goal % cols, gy = (goal / cols) | 0
    const h = (c) => { const dx = Math.abs((c % cols) - gx), dy = Math.abs(((c / cols) | 0) - gy); return Math.max(dx, dy) + 0.414 * Math.min(dx, dy) }
    const heap = []
    const push = (c, f) => {
      let i = heap.length
      heap.push(null)
      while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= f) break; heap[i] = heap[p]; i = p }
      heap[i] = [f, c]
    }
    const pop = () => {
      const top = heap[0], last = heap.pop()
      if (heap.length) {
        let i = 0
        for (;;) {
          let k = i * 2 + 1
          if (k >= heap.length) break
          if (k + 1 < heap.length && heap[k + 1][0] < heap[k][0]) k++
          if (heap[k][0] >= last[0]) break
          heap[i] = heap[k]; i = k
        }
        heap[i] = last
      }
      return top[1]
    }
    g[start] = 0; mark[start] = s; from[start] = -1
    push(start, h(start))
    while (heap.length) {
      const c = pop()
      if (c === goal) break
      if (closed[c] === s) continue
      closed[c] = s
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue
        const m = c + dj * cols + di
        if (grid[m] !== OPEN) continue
        if (di && dj && (grid[c + di] !== OPEN || grid[c + dj * cols] !== OPEN)) continue
        const cost = g[c] + (di && dj ? 1.414 : 1) + penalty[m]
        if (mark[m] !== s || cost < g[m]) { mark[m] = s; g[m] = cost; from[m] = c; push(m, cost + h(m)) }
      }
    }
    if (mark[goal] !== s) return null
    const out = []
    for (let c = goal; c !== start && c >= 0; c = from[c]) out.push(toPoint(c))
    out.reverse()
    if (out.length && circleFree(b.x, b.z, 0.6)) out[out.length - 1] = { x: b.x, z: b.z }
    return out
  }

  // The way to go along a path from (x, z): a unit direction and the distance left to the next
  // waypoint, dropping waypoints already reached or that a straight line skips.
  const follow = (route, x, z, r = 0.6) => {
    while (route.length > 1 && (Math.hypot(route[0].x - x, route[0].z - z) < cell * 0.45 || clear({ x, z }, route[1], r))) route.shift()
    if (!route.length) return null
    const dx = route[0].x - x, dz = route[0].z - z, d = Math.hypot(dx, dz)
    if (d < 0.3) { route.shift(); return route.length ? follow(route, x, z, r) : null }
    return { x: dx / d, z: dz / d, d }
  }

  const randomSpot = (random = Math.random) => (open.length ? toPoint(open[(random() * open.length) | 0]) : { x: 0, z: 0 })

  return {
    rows, cols, depth, cell, width, height, grid, spots, zones,
    at, cellOf, centre, kindAt, solid, moveCircle, circleFree, raycast, sight, clear, path, follow, randomSpot,
  }
}
