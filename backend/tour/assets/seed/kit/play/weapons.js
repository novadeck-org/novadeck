// The guns, after NIGHTHAUL's three (shared/constants.js, server/room.js fire), scaled to an arena
// a third of its city's size. Nothing drawn here: a shot is the kit's projectile (game.shoot) and
// a rail is a ray traced at once; game.fx3d draws them when there is a picture.
//
// src/game.js names the ones on offer, `weapons: ["smg", "scatter", "rail"]`, or adds its own:
// `weapons: { smg: {}, flak: { name: "Flak", desc: "…", cooldown: 0.5, pellets: 4, damage: 14,
// speed: 40, spread: 0.2, range: 16 } }` (a field it leaves out comes from `smg`), or
// `fire(actor, game, aim)` for a gun that does something else entirely.

export const WEAPONS = {
  smg: {
    name: "Wasp", desc: "Flechette SMG. Relentless fire, mid range.",
    cooldown: 0.11, pellets: 1, damage: 9, speed: 60, spread: 0.05, range: 22, knock: 1.2, color: null, sound: "smg", ideal: 11,
  },
  scatter: {
    name: "Mauler", desc: "Plasma scattergun. Brutal up close.",
    cooldown: 0.8, pellets: 8, damage: 9, speed: 50, spread: 0.3, range: 13, knock: 2.2, color: null, sound: "scatter", ideal: 6,
  },
  rail: {
    name: "Longbow", desc: "Rail lance. Instant, heavy, slow to cycle.",
    cooldown: 1.25, pellets: 1, damage: 55, speed: 0, spread: 0, range: 34, knock: 7, color: null, sound: "rail", hitscan: true, ideal: 18,
  },
}

// The weapons a game offers, as full definitions by key: from a list of names, or a map of
// names to (partial) definitions.
export const weaponTable = (spec) => {
  if (!spec) return {}
  const entries = Array.isArray(spec) ? spec.map((k) => [k, {}]) : Object.entries(spec)
  const out = {}
  for (const [key, def] of entries) {
    const base = WEAPONS[key] ?? WEAPONS.smg
    out[key] = { ...base, name: base === WEAPONS.smg && !WEAPONS[key] ? key : base.name, ...(def === true ? {} : def), key }
  }
  return out
}

// Fires `actor`'s weapon along `aim`. Projectiles go through game.shoot (which hits the first
// actor, stops at walls and flies over cover); a hitscan weapon traces at once. Pellet spread is
// seeded by the actor and its shot count, as NIGHTHAUL's ballistics.js does, so a seed replays.
export const fire = (game, actor, w, aim) => {
  actor.shots = (actor.shots ?? 0) + 1
  if (typeof w.fire === "function") return w.fire(actor, game, aim)
  const color = w.color ?? actor.color
  const damage = w.damage * (actor.damageK ?? 1)
  game.sound(w.sound ?? "shoot", { at: actor, volume: actor.isPlayer ? 0.8 : 0.45 })
  const mx = actor.x + Math.cos(aim) * (actor.radius + 0.35), mz = actor.z + Math.sin(aim) * (actor.radius + 0.35)
  game.fx3d.muzzle(mx, mz, Math.cos(aim), Math.sin(aim), color, w.pellets > 1 || w.hitscan)
  if (w.hitscan) return rail(game, actor, w, aim, damage, color)
  let k = 0
  const seed = (actor.id * 7919 + actor.shots * 104729) >>> 0
  for (let i = 0; i < w.pellets; i++) {
    // An even fan with a little jitter for a scattergun, a jitter round the aim for one barrel.
    const r1 = hash(seed + i * 2), r2 = hash(seed + i * 2 + 1)
    const off = w.pellets === 1 ? (r1 - 0.5) * 2 * w.spread : ((i + r1) / w.pellets - 0.5) * 2 * w.spread
    const speed = w.speed * (w.pellets === 1 ? 1 : 0.9 + r2 * 0.2)
    game.shoot(actor, aim + off, { speed, damage, range: w.range, knock: w.knock, color, kind: w.key, quiet: true })
    k++
  }
  return k
}

// A rail: the first actor along the line, up to the first wall (cover lets it through).
const rail = (game, actor, w, aim, damage, color) => {
  const dx = Math.cos(aim), dz = Math.sin(aim)
  const wall = game.world.raycast(actor.x, actor.z, dx, dz, w.range)
  let hit = null, best = wall
  for (const o of game.actors) {
    if (o === actor || !o.alive) continue
    const t = rayCircle(actor.x, actor.z, dx, dz, o.x, o.z, (o.shielded ? 1.4 : o.radius) + 0.2)
    if (t !== null && t < best) { best = t; hit = o }
  }
  const ex = actor.x + dx * best, ez = actor.z + dz * best
  game.fx3d.beam(actor.x, actor.z, ex, ez, color)
  if (!hit) { game.fx3d.spark(ex, ez, color, -dx, -dz, 10); return 0 }
  if (hit.shielded) { game.fx3d.ring(ex, ez, 0xffffff, 0.3, 1.6); game.sound("deflect", { at: hit }); return 0 }
  game.fx3d.spark(ex, ez, color, -dx, -dz, 16)
  hit.knock(actor, w.knock)
  hit.damage(damage, actor)
  return 1
}

// Distance along a unit ray from (x, z) to a circle, or null.
export const rayCircle = (x, z, dx, dz, cx, cz, r) => {
  const ox = x - cx, oz = z - cz
  const b = ox * dx + oz * dz, c = ox * ox + oz * oz - r * r
  const h = b * b - c
  if (h < 0) return null
  const t = -b - Math.sqrt(h)
  return t >= 0 ? t : c < 0 ? 0 : null
}

const hash = (n) => {
  let t = (n + 0x6d2b79f5) | 0
  t = Math.imul(t ^ (t >>> 15), 1 | t)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
