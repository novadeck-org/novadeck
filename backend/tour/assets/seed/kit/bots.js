// Bot brains: rivals that play like people. Each bot asks the rules what it wants (a goal,
// `rules.bot(bot, game)`, a few times a second) and this file gets it there: grid paths, steering
// round the others, fleeing out of sight, dashing, aiming with a human's error and reaction, and
// getting itself unstuck. The output is the same input a player gives: { mx, mz, dash, use, aim }.
// Goal-driven brain and nav after NIGHTHAUL's bots.js; flee and dodge after swarm-test6's.

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a))
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))

// Who a bot is: how good, how bold, how greedy. Spread so a lobby has rookies and sharks.
export const persona = (index, random = Math.random) => {
  const skill = clamp(0.2 + ((index * 0.6180339887) % 1) * 0.7 + (random() - 0.5) * 0.1, 0.15, 0.95)
  return {
    skill, // 0..1: aim, reaction, how cleanly it dashes
    aggro: random(), // 0..1: how much it goes after other players
    greed: 2 + Math.floor(random() * 5), // a number the rules may read (the default: data to carry before banking)
    nerve: random(), // 0..1: how long it holds on when threatened
  }
}

// A goal's target as a point: an actor, a thing, a zone or a plain { x, z }.
const pointOf = (t) => (t && Number.isFinite(t.x) && Number.isFinite(t.z) ? t : null)

export const createBrain = (bot, game) => {
  const random = game.random
  const p = bot.persona
  let thinkT = random() * 0.25, pathT = 0, route = [], routeTo = null
  let goal = null, aim = random() * 6.28, err = 0, seenT = 0, lastTarget = null
  let strafe = random() < 0.5 ? 1 : -1, strafeT = 0
  let stuckT = 0, stuckAt = { x: bot.x, z: bot.z }, nudge = null, fleeSpot = null, fleeT = 0

  const reset = () => { goal = null; route = []; routeTo = null; nudge = null; fleeSpot = null; seenT = 0 }

  // Somewhere walkable away from a threat, out of its sight if it can be, never past it.
  const pickFlee = (threat) => {
    let best = null, bestScore = -Infinity
    for (let k = 0; k < 10; k++) {
      const a = (k / 10) * Math.PI * 2 + random() * 0.4, r = 8 + random() * 10
      const spot = { x: bot.x + Math.cos(a) * r, z: bot.z + Math.sin(a) * r }
      if (!game.world.circleFree(spot.x, spot.z, bot.radius)) continue
      let score = Math.hypot(spot.x - threat.x, spot.z - threat.z) + random() * 3
      if (!game.world.sight(spot, threat)) score += 8
      if (Math.abs(wrap(Math.atan2(threat.z - bot.z, threat.x - bot.x) - a)) < 0.8) score -= 25
      if (score > bestScore) { bestScore = score; best = spot }
    }
    return best ?? game.world.randomSpot(random)
  }

  const steerTo = (to, dt) => {
    if (!routeTo || pathT <= 0 || Math.hypot(routeTo.x - to.x, routeTo.z - to.z) > game.world.cell * 1.5) {
      pathT = 0.5 + random() * 0.4
      routeTo = { x: to.x, z: to.z }
      route = game.world.clear(bot, to, bot.radius) ? [{ x: to.x, z: to.z }] : game.world.path(bot, to) ?? []
    }
    pathT -= dt
    return game.world.follow(route, bot.x, bot.z, bot.radius)
  }

  const think = (dt) => {
    thinkT -= dt
    strafeT -= dt
    if (thinkT <= 0) {
      thinkT = 0.15 + random() * 0.12 + (1 - p.skill) * 0.08
      let g = null
      try { g = game.rules.bot?.(bot, game) ?? null } catch (e) { game.warn("rules.bot", e) }
      if (g?.flee !== goal?.flee) fleeSpot = null
      goal = g
    }
    let mx = 0, mz = 0, dash = false, use = false
    const g = goal || { wander: true }

    if (g.flee) {
      const threat = pointOf(g.flee)
      fleeT -= dt
      if (threat) {
        if (!fleeSpot || fleeT <= 0 || Math.hypot(fleeSpot.x - bot.x, fleeSpot.z - bot.z) < 1.5) { fleeSpot = pickFlee(threat); fleeT = 1.2 + p.nerve }
        const dir = steerTo(fleeSpot, dt)
        if (dir) { mx = dir.x; mz = dir.z }
        const close = Math.hypot(threat.x - bot.x, threat.z - bot.z)
        if (close < 4 && random() < 0.05 + p.skill * 0.1) dash = true
      }
    } else {
      const target = pointOf(g.go) ?? (g.wander ? null : null)
      if (target) {
        const d = Math.hypot(target.x - bot.x, target.z - bot.z)
        const stop = g.stop ?? 0.4
        if (d > stop) {
          const dir = steerTo(target, dt)
          if (dir) { mx = dir.x; mz = dir.z }
          // Dash in for the last stretch when the rules ask, on a clear line.
          if (g.dash && d < (g.dashRange ?? 6) && random() < 0.04 + p.skill * 0.12 && game.world.clear(bot, target, bot.radius)) dash = true
          // Long hauls: a dash now and then to cover ground.
          if (!g.dash && route.length > 4 && random() < 0.004) dash = true
        } else if (g.circle) {
          if (strafeT <= 0) { strafeT = 0.4 + random() * 0.8; strafe = -strafe }
          const a = Math.atan2(target.z - bot.z, target.x - bot.x) + 1.57 * strafe
          mx = Math.cos(a) * 0.7 + ((target.x - bot.x) / Math.max(stop, 0.1)) * 0.4
          mz = Math.sin(a) * 0.7 + ((target.z - bot.z) / Math.max(stop, 0.1)) * 0.4
        }
      } else {
        // Wander: a random open spot, a new one on arrival.
        if (!g.wanderTo || Math.hypot(g.wanderTo.x - bot.x, g.wanderTo.z - bot.z) < 1.5) g.wanderTo = game.world.randomSpot(random)
        const dir = steerTo(g.wanderTo, dt)
        if (dir) { mx = dir.x * 0.7; mz = dir.z * 0.7 }
      }
    }

    // Aim: turn towards what the rules name (or the way it moves), with a human's error, and
    // press `use` once lined up and the target has been seen long enough to react.
    const aimAt = pointOf(g.aim) ?? (g.use ? pointOf(g.go) : null)
    if (aimAt) {
      if (aimAt !== lastTarget) { seenT = 0; lastTarget = aimAt }
      seenT += dt
      let lx = aimAt.x, lz = aimAt.z
      if (aimAt.vx != null && g.lead) { const t = (Math.hypot(lx - bot.x, lz - bot.z) / g.lead) * p.skill; lx += aimAt.vx * t; lz += aimAt.vz * t }
      if (random() < 0.08) err = (random() - 0.5) * (1 - p.skill) * 0.6
      const want = Math.atan2(lz - bot.z, lx - bot.x) + err
      const turn = (5 + p.skill * 9) * dt
      aim += clamp(wrap(want - aim), -turn, turn)
      const ready = seenT > 0.5 - p.skill * 0.35
      if (g.use && ready && Math.abs(wrap(want - aim)) < (g.cone ?? 0.25) && game.world.sight(bot, aimAt)) use = true
    } else {
      seenT = 0
      if (mx || mz) aim += wrap(Math.atan2(mz, mx) - aim) * 0.15
    }
    if (g.use === "always") use = true

    // Keep a little room from the others, unless one is what it goes for.
    for (const o of game.actors) {
      if (o === bot || !o.alive || o === g.go) continue
      const dx = bot.x - o.x, dz = bot.z - o.z, d = Math.hypot(dx, dz)
      if (d < 2.2 && d > 1e-3) { const k = ((2.2 - d) / 2.2) * 0.6; mx += (dx / d) * k; mz += (dz / d) * k }
    }

    // Unstick: moving but going nowhere for a while → a short push in a random direction.
    if (mx || mz) {
      stuckT += dt
      if (stuckT > 0.8) {
        if (Math.hypot(bot.x - stuckAt.x, bot.z - stuckAt.z) < 0.8) { nudge = { a: random() * 6.28, t: 0.35 }; route = []; routeTo = null }
        stuckAt = { x: bot.x, z: bot.z }
        stuckT = 0
      }
    }
    if (nudge) { mx = Math.cos(nudge.a); mz = Math.sin(nudge.a); nudge.t -= dt; if (nudge.t <= 0) nudge = null }

    const len = Math.hypot(mx, mz)
    if (len > 1) { mx /= len; mz /= len }
    // Rookies drive a little slower and wobble.
    const pace = g.pace ?? 0.82 + p.skill * 0.18
    return { mx: mx * pace, mz: mz * pace, dash, use, aim: wrap(aim) }
  }

  return { think, reset, get goal() { return goal } }
}
