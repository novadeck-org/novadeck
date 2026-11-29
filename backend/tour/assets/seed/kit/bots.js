// Bot brains: rivals that play like people. Each bot asks the rules what it wants (a goal,
// `rules.bot(bot, game)`, a few times a second) and this file gets it there: grid paths, steering
// round the others, fleeing out of sight, dashing, aiming with a human's error and reaction, and
// getting itself unstuck. The output is the same input a player gives: { mx, mz, dash, use, aim }.
// Goal-driven brain and nav after NIGHTHAUL's bots.js; flee and dodge after swarm-test6's.
// With guns in the game (src/game.js `weapons`), kit/play/fight.js picks whom it shoots on the way.
import { createFighter } from "./play/fight.js"

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a))
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))

// What a bot is like to play against. Bots take the roles in turn (the player's runner, index 0,
// is an all-rounder), so a lobby always has some of each, and each role plays the same rules its
// own way: how many others it will press in beside (room) and how long it stays in a scrum where
// nobody scores before it backs off (stall, seconds).
export const ROLES = ["collector", "hunter", "defender", "opportunist"]
const STYLES = {
  hunter: { room: 3, stall: 5 }, // goes where the others are, and leans on them
  collector: { room: 2, stall: 3 }, // takes what nobody else is going for
  defender: { room: 2, stall: 7 }, // holds a place once it's there
  opportunist: { room: 1, stall: 2.5 }, // waits at the edge of a scrum for its gap
  runner: { room: 2, stall: 4 },
}
// Who a bot is: its role, how good, how bold, how greedy. Spread so a lobby has rookies and sharks.
export const persona = (index, random = Math.random) => {
  const skill = clamp(0.2 + ((index * 0.6180339887) % 1) * 0.7 + (random() - 0.5) * 0.1, 0.15, 0.95)
  const role = index === 0 ? "runner" : ROLES[(index - 1) % ROLES.length]
  const r = [random(), random(), random()]
  const bold = { hunter: 0.65 + r[0] * 0.35, collector: r[0] * 0.3, defender: 0.35 + r[0] * 0.3, opportunist: 0.4 + r[0] * 0.4 }[role] ?? r[0]
  const nerve = { defender: 0.6 + r[1] * 0.4, opportunist: r[1] * 0.4, hunter: 0.4 + r[1] * 0.5 }[role] ?? r[1]
  const greed = { collector: 4 + Math.floor(r[2] * 3), hunter: 2 + Math.floor(r[2] * 2) }[role] ?? 2 + Math.floor(r[2] * 5)
  return {
    role, // hunter, collector, defender or opportunist (the player's runner: runner)
    skill, // 0..1: aim, reaction, how cleanly it dashes
    aggro: bold, // 0..1: how much it goes after other players
    greed, // 2..6, a number the rules may read (the default: data to carry before banking)
    nerve, // 0..1: how long it holds on when threatened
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

  // Crowds: how long it has been in a scrum, the place it has stepped out of (and until when),
  // and the place it holds off from while others press it.
  let scrumT = 0, retreat = null, holdOff = null
  const fighter = game.combat?.on || game.combat?.abilityOn ? createFighter(bot, game) : null
  const reset = () => { fighter?.reset(); goal = null; route = []; routeTo = null; nudge = null; fleeSpot = null; seenT = 0; scrumT = 0; retreat = null; holdOff = null; brain.target = null }

  const scoringNow = (a) => game.time - (a.scoredAt ?? -Infinity) < 1.5
  const rivals = () => game.actors.filter((o) => o !== bot && o.alive && o.ranked && !o.removed)
  // How close counts as pressing in on a target, and who else is doing it without scoring: those
  // near it, or on their way to it and nearer it than this bot. Someone scoring there isn't a
  // crowd (a shared bank, or the one to knock off); the target itself isn't either.
  const pressRange = (t) => (t.isZone ? t.radius + 2 : t.isThing ? t.radius + 2.5 : 3)
  const crowdAt = (t) => {
    const reach = pressRange(t), mine = Math.hypot(t.x - bot.x, t.z - bot.z)
    let closer = 0
    for (const o of rivals()) {
      if (o === t || scoringNow(o)) continue
      const d = Math.hypot(t.x - o.x, t.z - o.z)
      if ((d < reach || o.brain?.target === t) && d < mine) closer++
    }
    return { closer, mine, reach }
  }
  const sameTarget = (a, b) => a === b || (a && b && !a.alive && !b.alive && Math.hypot(a.x - b.x, a.z - b.z) < 1)
  const leader = () => {
    let top = null
    for (const o of game.actors) if (o.ranked && !o.removed && o.score > 0 && (!top || o.score > top.score)) top = o
    return top
  }
  const inRetreat = (at) => retreat && Math.hypot(at.x - retreat.x, at.z - retreat.z) < retreat.r

  // The rules say what a bot wants; this makes a lobby play it as a contest.
  // - Room: a bot that would be one too many pressing a place (its role's room) asks the rules
  //   again with that place hidden from game.zones / game.things / game.nearest: their own
  //   second choice. With none (one hill, one carrier), it holds off at the edge for a gap.
  // - Scrums: two or more others round it, nobody scoring, for longer than its role stands: it
  //   steps out of that place for a few seconds and plays what the rules want elsewhere.
  const style = () => STYLES[p.role] ?? STYLES.runner
  const contest = (g) => {
    brain.why = "rules"
    // crowd: false: a place nobody takes from anyone (a race's gate): no holding off for others.
    if (!bot.ranked || bot.temporary || g?.crowd === false) return g
    const now = game.time
    if (retreat && retreat.until <= now) retreat = null
    const scoring = scoringNow(bot)
    const around = rivals().filter((o) => !scoringNow(o) && Math.hypot(o.x - bot.x, o.z - bot.z) < 3.5)
    if (!scoring && around.length >= 2) {
      scrumT += thinkEvery
      if (scrumT > style().stall) {
        const n = around.length + 1
        retreat = { x: (bot.x + around.reduce((s, o) => s + o.x, 0)) / n, z: (bot.z + around.reduce((s, o) => s + o.z, 0)) / n, r: 6, until: now + 2.5 + random() * 2 }
        scrumT = 0
      }
    } else scrumT = Math.max(0, scrumT - thinkEvery * 0.5)
    // Hunters lean on the leader: one close by, with a clear line and the dash ready, gets rammed,
    // unless the rules already send it after someone (a carrier, a rival on the hill).
    const after = g?.go && game.actors.includes(g.go)
    if (p.role === "hunter" && bot.dashReady && !after && !g?.flee && !g?.use) {
      const lead = leader()
      if (lead && lead !== bot && lead.score >= bot.score + 3 && lead.alive && Math.hypot(lead.x - bot.x, lead.z - bot.z) < 6 && game.world.clear(bot, lead, bot.radius)) {
        brain.why = "after the leader"
        return { go: lead, stop: 0, dash: true }
      }
    }
    const t = pointOf(g?.go)
    if (!t || g.flee) return g
    // A runner the others are after (a carrier, the one in the lead) is the play: it goes as asked.
    if (rivals().some((o) => o.brain?.target === bot)) return g
    // Once holding off a place, it waits a moment before it tries again.
    const waiting = holdOff && sameTarget(holdOff.t, t) && holdOff.until > now
    const { closer, reach } = crowdAt(t)
    const excess = !scoring && (closer >= style().room || waiting)
    if (!excess && !inRetreat(t)) return g
    // The rules' second choice, with this place hidden. Rules that read the hidden place without
    // looking (game.zones("hill")[0].x) throw here: that only means they have no second choice.
    let alt = null
    try { alt = game.without([t], () => game.rules.bot?.(bot, game)) } catch {}
    const at = pointOf(alt?.go)
    if (at && !alt.flee && at !== t && Math.hypot(at.x - t.x, at.z - t.z) > 2 && !inRetreat(at) && crowdAt(at).closer < style().room) { brain.why = "second choice"; return alt }
    if (inRetreat(t)) {
      // Out of the scrum, on its own side, ready to go back in.
      brain.why = "backing off"
      return standOff(retreat, retreat.r + 1)
    }
    // None: wait at the edge, and keep the dash for the gap.
    if (!waiting) holdOff = { t, until: now + 1.5 + random() }
    brain.why = "holding off"
    return standOff(t, reach + 1.5)
  }
  // A spot r from a place, on this bot's side of it, to wait at: walked out to if it's nearer.
  const standOff = (at, r) => {
    const dx = bot.x - at.x, dz = bot.z - at.z, d = Math.hypot(dx, dz) || 1
    if (d > r + 1) return { go: at, stop: r, pace: 0.8 }
    for (const turn of [0, 0.6, -0.6, 1.2, -1.2]) {
      const a = Math.atan2(dz, dx) + turn
      const spot = { x: at.x + Math.cos(a) * r, z: at.z + Math.sin(a) * r }
      if (game.world.circleFree(spot.x, spot.z, bot.radius + 0.2)) return { go: spot, stop: 0.6, pace: 0.8 }
    }
    return { flee: at }
  }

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

  let thinkEvery = 0.2
  // Catch-up: a ranked bot behind the leader runs up to 12% faster, the one in the lead 7% slower,
  // so a round stays close whatever the rules score. (The person's own runner is never changed.)
  let paceK = 1, paceT = 0
  const catchUp = () => {
    if (!bot.ranked || bot.temporary || game.phase !== "play") return 1
    if ((paceT -= 1 / 60) > 0) return paceK
    paceT = 0.5
    let top = 0, second = 0
    for (const o of game.actors) if (o.ranked && !o.removed) { if (o.score > top) { second = top; top = o.score } else if (o.score > second) second = o.score }
    if (top <= 0) return (paceK = 1)
    paceK = bot.score >= top && top > second ? 0.93 : 1 + 0.12 * clamp((top - bot.score) / Math.max(8, top), 0, 1)
    return paceK
  }
  const think = (dt) => {
    thinkT -= dt
    strafeT -= dt
    if (thinkT <= 0) {
      thinkEvery = thinkT = 0.15 + random() * 0.12 + (1 - p.skill) * 0.08
      let g = null
      try { g = game.rules.bot?.(bot, game) ?? null } catch (e) { game.warn("rules.bot", e) }
      g = contest(g)
      if (g?.flee !== goal?.flee) fleeSpot = null
      goal = g
      brain.target = pointOf(g?.go) ?? pointOf(g?.hunt)
      fighter?.perceive(g)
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
      const target = pointOf(g.go) ?? pointOf(g.hunt)
      if (target) {
        const d = Math.hypot(target.x - bot.x, target.z - bot.z)
        const stop = g.stop ?? (g.hunt ? game.combat?.arm.weapon(bot)?.ideal ?? 8 : 0.4)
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

    // In a fight with nowhere the rules need it: hold the gun's range and strafe.
    const held = fighter?.hold(dt, g)
    if (held?.chase) { const dir = steerTo(held.chase, dt); if (dir) { mx = dir.x; mz = dir.z } }
    else if (held) { mx = held.mx; mz = held.mz }

    // Aim: turn towards what the rules name (or the rival it fights, or the way it moves), with a
    // human's error, and press `use` (or fire) once lined up and seen long enough to react.
    const foe = fighter?.target?.alive ? fighter.target : null
    const aimAt = pointOf(g.aim) ?? (g.use ? pointOf(g.go) : null) ?? foe
    let want = aim
    if (aimAt) {
      if (aimAt !== lastTarget) { seenT = 0; lastTarget = aimAt }
      seenT += dt
      let lx = aimAt.x, lz = aimAt.z
      const lead = g.lead ?? (aimAt === foe ? game.combat.arm.weapon(bot)?.speed || 0 : 0)
      if (aimAt.vx != null && lead) { const t = (Math.hypot(lx - bot.x, lz - bot.z) / lead) * p.skill; lx += aimAt.vx * t; lz += aimAt.vz * t }
      if (random() < 0.08) err = (random() - 0.5) * (1 - p.skill) * 0.6
      want = Math.atan2(lz - bot.z, lx - bot.x) + err
      const turn = (5 + p.skill * 9) * dt
      aim += clamp(wrap(want - aim), -turn, turn)
      const ready = seenT > 0.5 - p.skill * 0.35
      if (g.use && ready && Math.abs(wrap(want - aim)) < (g.cone ?? 0.25) && game.world.sight(bot, aimAt)) use = true
    } else {
      seenT = 0
      if (mx || mz) aim += wrap(Math.atan2(mz, mx) - aim) * 0.15
    }
    if (g.use === "always") use = true
    let fire = false, ability = false
    if (fighter) {
      const t = fighter.trigger(dt, foe && aimAt === foe ? want : aim + 9, aim, foe && aimAt === foe ? seenT : 0, g)
      fire = t.fire; ability = t.ability; dash = dash || t.dash
    }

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
    // Rookies run a little slower (not so much slower that the best bot always wins a race).
    const pace = (g.pace ?? 0.9 + p.skill * 0.1) * catchUp()
    return { mx: mx * pace, mz: mz * pace, dash, use, fire, ability, aim: wrap(aim) }
  }

  // target: the point its goal goes to; why: "rules" (the rules' goal as given), "second choice",
  // "holding off", "backing off" or "after the leader" (kit/sim.mjs --trace shows them).
  const brain = { think, reset, target: null, why: "rules", get goal() { return goal }, get foe() { return fighter?.target ?? null } }
  return brain
}
