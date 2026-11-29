// The grid every setting's layout is made on: pure data, no three.js, so kit/sim.mjs runs it in
// node. A setting draws its map on a grid of 2-unit cells, then finish() turns it into the layout
// the kit reads:
//   { cell, rows, spots, size: { w, d }, heights, walls, cols, depth, ...extra }
// rows: one character a cell, the outer wall included: `#` wall (blocks movement, sight, shots),
// `=` cover (blocks movement only: low cover, water, a drop), `.` floor, `~` hazard floor.
// spots are world positions, x along a row, z down the rows, (0, 0) the arena's centre:
//   player [1], bot [6+], point [4-6] (objective places), item [12-24], pickup [6-10], center [1].

export const SIZES = { small: 36, medium: 46, large: 56 } // cells across; depth is ~0.8 of that

// A small seeded random: rng() in [0, 1), and the helpers settings use.
export const createRandom = (seed = 1) => {
  let a = (Number(seed) | 0) ^ 0x9e3779b9
  const rng = () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  rng.range = (lo, hi) => lo + rng() * (hi - lo)
  rng.int = (lo, hi) => Math.floor(lo + rng() * (hi - lo + 1))
  rng.pick = (list) => list[Math.floor(rng() * list.length)]
  rng.chance = (p) => rng() < p
  rng.shuffle = (list) => {
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1))
      ;[list[i], list[j]] = [list[j], list[i]]
    }
    return list
  }
  return rng
}

const solidChar = (ch) => ch === "#" || ch === "="

// A blank grid, all floor, with a wall ring round it.
export const createGrid = (params = {}, { aspect = 0.8, cell = 2 } = {}) => {
  const across = SIZES[params.size] ?? (Number.isFinite(params.size) ? params.size : SIZES.medium)
  const cols = Math.max(16, Math.round(across))
  const depth = Math.max(14, Math.round(across * aspect))
  const ch = new Array(cols * depth).fill(".")
  const h = new Float32Array(cols * depth)
  const tag = new Array(cols * depth).fill("")
  const g = {
    cols, depth, cell, ch, h, tag,
    w: cols * cell, d: depth * cell,
    inside: (i, j) => i >= 0 && j >= 0 && i < cols && j < depth,
    get: (i, j) => (g.inside(i, j) ? ch[j * cols + i] : "#"),
    height: (i, j) => (g.inside(i, j) ? h[j * cols + i] : 0),
    kindAt: (i, j) => (g.inside(i, j) ? tag[j * cols + i] : ""),
    set(i, j, c, height = 0, kind = "") {
      if (!g.inside(i, j)) return
      const k = j * cols + i
      ch[k] = c; h[k] = height; tag[k] = kind
    },
    // Fills the cells [i0, i1) × [j0, j1).
    fill(i0, j0, i1, j1, c, height = 0, kind = "") {
      for (let j = Math.max(0, j0); j < Math.min(depth, j1); j++)
        for (let i = Math.max(0, i0); i < Math.min(cols, i1); i++) g.set(i, j, c, height, kind)
    },
    // True when every cell of [i0, i1) × [j0, j1) is floor.
    free(i0, j0, i1, j1) {
      if (i0 < 1 || j0 < 1 || i1 > cols - 1 || j1 > depth - 1) return false
      for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) if (ch[j * cols + i] !== ".") return false
      return true
    },
    // World position of a cell's centre, and the cell under a world position.
    centre: (i, j) => ({ x: (i + 0.5) * cell - (cols * cell) / 2, z: (j + 0.5) * cell - (depth * cell) / 2 }),
    cellOf: (x, z) => ({ i: Math.floor((x + (cols * cell) / 2) / cell), j: Math.floor((z + (depth * cell) / 2) / cell) }),
  }
  g.fill(0, 0, cols, 1, "#", 6, "edge")
  g.fill(0, depth - 1, cols, depth, "#", 6, "edge")
  g.fill(0, 0, 1, depth, "#", 6, "edge")
  g.fill(cols - 1, 0, cols, depth, "#", 6, "edge")
  return g
}

export const cellCentre = (layout, i, j) => ({
  x: (i + 0.5) * layout.cell - (layout.cols * layout.cell) / 2,
  z: (j + 0.5) * layout.cell - (layout.depth * layout.cell) / 2,
})

// How far (in cells, up to max) a cell is from the nearest solid cell.
const clearance = (g, max = 4) => {
  const out = new Uint8Array(g.cols * g.depth)
  for (let j = 0; j < g.depth; j++) {
    for (let i = 0; i < g.cols; i++) {
      if (solidChar(g.get(i, j))) continue
      let r = 1
      search: for (; r <= max; r++) {
        for (let dj = -r; dj <= r; dj++) for (let di = -r; di <= r; di++) {
          if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue
          if (solidChar(g.get(i + di, j + dj))) break search
        }
      }
      out[j * g.cols + i] = r
    }
  }
  return out
}

// Floor cells not reachable from the middle become walls, so nobody spawns walled in.
export const sealUnreachable = (g) => {
  const seen = new Uint8Array(g.cols * g.depth)
  let start = -1, best = Infinity
  for (let j = 1; j < g.depth - 1; j++) for (let i = 1; i < g.cols - 1; i++) {
    if (solidChar(g.get(i, j))) continue
    const d = Math.abs(i - g.cols / 2) + Math.abs(j - g.depth / 2)
    if (d < best) { best = d; start = j * g.cols + i }
  }
  if (start < 0) return
  const stack = [start]
  seen[start] = 1
  while (stack.length) {
    const k = stack.pop(), i = k % g.cols, j = (k / g.cols) | 0
    for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ni = i + di, nj = j + dj
      if (!g.inside(ni, nj)) continue
      const nk = nj * g.cols + ni
      if (seen[nk] || solidChar(g.ch[nk])) continue
      seen[nk] = 1
      stack.push(nk)
    }
  }
  for (let k = 0; k < g.ch.length; k++) if (!seen[k] && !solidChar(g.ch[k])) { g.ch[k] = "="; g.tag[k] = g.tag[k] || "sealed" }
}

// Picks spread-out floor cells: each next one as far as it can be from those already chosen
// (and from `avoid`), among cells with at least `clear` cells of room round them.
const spread = (g, rng, count, { clear = 1, cells = null, avoid = [], minGap = 0 } = {}) => {
  const room = g._clear ?? (g._clear = clearance(g, 5))
  let pool = []
  const consider = cells ?? Array.from({ length: g.cols * g.depth }, (_, k) => k)
  for (const k of consider) if (room[k] >= clear && g.ch[k] !== "#" && g.ch[k] !== "=") pool.push(k)
  if (!pool.length) for (const k of consider) if (g.ch[k] === "." ) pool.push(k)
  const chosen = []
  const pos = (k) => [k % g.cols, (k / g.cols) | 0]
  const taken = avoid.map((p) => { const c = g.cellOf(p.x, p.z); return [c.i, c.j] })
  for (let n = 0; n < count && pool.length; n++) {
    let bestK = -1, bestD = -1
    // a random sample keeps it quick and seeded
    for (let s = 0; s < 80; s++) {
      const k = pool[Math.floor(rng() * pool.length)]
      const [i, j] = pos(k)
      let d = Infinity
      for (const [ti, tj] of taken) d = Math.min(d, Math.hypot(i - ti, j - tj))
      if (d === Infinity) d = 1e6 - Math.hypot(i - g.cols / 2, j - g.depth / 2) * (cells ? 0 : 1)
      if (d > bestD) { bestD = d; bestK = k }
    }
    if (bestK < 0 || (taken.length && bestD < minGap)) break
    chosen.push(bestK)
    taken.push(pos(bestK))
    pool = pool.filter((k) => k !== bestK)
  }
  return chosen.map((k) => g.centre(...pos(k)))
}

// The standard spots, chosen from what the setting drew. A setting may pass its own lists
// (opts.point, opts.item...) to use instead.
export const standardSpots = (g, rng, opts = {}) => {
  const edge = []
  const band = Math.max(3, Math.round(Math.min(g.cols, g.depth) * 0.12))
  for (let j = 1; j < g.depth - 1; j++) for (let i = 1; i < g.cols - 1; i++) {
    const e = Math.min(i, j, g.cols - 1 - i, g.depth - 1 - j)
    if (e <= band) edge.push(j * g.cols + i)
  }
  const inner = []
  for (let j = band + 2; j < g.depth - band - 2; j++) for (let i = band + 2; i < g.cols - band - 2; i++) inner.push(j * g.cols + i)
  const centre = opts.center ?? spread(g, rng, 1, { clear: 2, cells: nearMiddle(g) })
  const point = [...(opts.point ?? [])]
  const want = Math.max(4, opts.points ?? 5)
  if (point.length < want) point.push(...spread(g, rng, want - point.length, { clear: 2, cells: inner, avoid: point }))
  const starts = opts.bot ?? spread(g, rng, 7, { clear: 1, cells: edge, avoid: point, minGap: 3 })
  const player = opts.player ?? [starts.shift()]
  const item = opts.item ?? spread(g, rng, opts.items ?? 18, { clear: 1, avoid: [...point, ...starts, ...player] })
  const pickup = opts.pickup ?? spread(g, rng, opts.pickups ?? 8, { clear: 1, avoid: [...point, ...item, ...starts] })
  return { player, bot: starts, point, item, pickup, center: centre }
}

const nearMiddle = (g) => {
  const out = []
  const r = Math.max(3, Math.round(Math.min(g.cols, g.depth) * 0.12))
  for (let j = Math.floor(g.depth / 2) - r; j <= Math.floor(g.depth / 2) + r; j++)
    for (let i = Math.floor(g.cols / 2) - r; i <= Math.floor(g.cols / 2) + r; i++) if (g.inside(i, j)) out.push(j * g.cols + i)
  return out
}

// Solid cells merged into boxes, by character, height and kind: what build draws when the
// setting keeps no structures of its own.
export const mergeWalls = (g) => {
  const used = new Uint8Array(g.cols * g.depth)
  const walls = []
  for (let j = 0; j < g.depth; j++) {
    for (let i = 0; i < g.cols; i++) {
      const k = j * g.cols + i
      if (used[k] || !solidChar(g.ch[k])) continue
      const c = g.ch[k], hh = g.h[k], kind = g.tag[k]
      const same = (ii, jj) => { const kk = jj * g.cols + ii; return !used[kk] && g.ch[kk] === c && g.h[kk] === hh && g.tag[kk] === kind }
      let i1 = i + 1
      while (i1 < g.cols && same(i1, j)) i1++
      let j1 = j + 1
      grow: while (j1 < g.depth) { for (let ii = i; ii < i1; ii++) if (!same(ii, j1)) break grow; j1++ }
      for (let jj = j; jj < j1; jj++) for (let ii = i; ii < i1; ii++) used[jj * g.cols + ii] = 1
      const a = g.centre(i, j), b = g.centre(i1 - 1, j1 - 1)
      walls.push({ x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, w: (i1 - i) * g.cell, d: (j1 - j) * g.cell, h: hh, kind: kind || (c === "#" ? "wall" : "cover"), i0: i, j0: j, i1, j1 })
    }
  }
  return walls
}

// The layout the kit reads.
export const finish = (g, rng, extra = {}, spotOpts = {}) => {
  sealUnreachable(g)
  g._clear = null
  const spots = { ...standardSpots(g, rng, spotOpts), ...(extra.spots ?? {}) }
  const rows = []
  for (let j = 0; j < g.depth; j++) rows.push(g.ch.slice(j * g.cols, (j + 1) * g.cols).join(""))
  const { spots: _ignored, ...rest } = extra
  return {
    cell: g.cell, rows, spots, cols: g.cols, depth: g.depth,
    size: { w: g.w, d: g.d }, heights: Array.from(g.h), kinds: g.tag.slice(),
    walls: mergeWalls(g), ...rest,
  }
}
