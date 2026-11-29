// How a bot fights while it plays the rules' goal, after NIGHTHAUL's server/bots.js (perceive,
// fight, chrome): who it shoots at, when it pulls the trigger, how it keeps its range, and when
// it uses its ability. kit/bots.js asks it each step; the rules steer it from a goal:
//   { go: node, fight: false }   run there and don't shoot (a carrier, a pacifist round)
//   { go: node, fight: rival }   shoot that one when it can be seen, whoever else is nearer
//   { hunt: rival }              go after it and fight it at the gun's best range
// Its role shapes it: hunters pick fights and lean on the leader, collectors shoot only what is
// close or shooting them, defenders shoot whoever comes near their goal, opportunists the weak.

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a))
const pointOf = (t) => (t && Number.isFinite(t.x) && Number.isFinite(t.z) ? t : null)

export const createFighter = (bot, game) => {
  const random = game.random
  const p = bot.persona
  let target = null, lastHp = bot.hp, hurtT = 0

  // Who to shoot, a few times a second: in sight, in reach, not in spawn protection, a cloaked one
  // only up close; the rules' named rival first, then by the bot's role.
  const perceive = (goal) => {
    target = null
    if (goal?.fight === false) return null
    // Without a gun it still keeps an eye on the nearest rival, for its ability (an EMP, a ram).
    const w = game.combat.arm.weapon(bot)
    const named = pointOf(goal?.hunt) ?? (goal?.fight && goal.fight !== true ? pointOf(goal.fight) : null)
    const seeing = w ? w.range + 8 : 12
    const goalAt = pointOf(goal?.go)
    let best = null, bestScore = Infinity
    for (const o of game.actors) {
      if (o === bot || !o.alive || o.safeT > 0 || o.removed) continue
      if (bot.team != null && o.team === bot.team) continue
      const d = game.dist(bot, o)
      if (d > seeing || (o.camo && d > 5)) continue
      if (!game.world.sight(bot, o)) continue
      let score = d
      if (o === named) score -= 40
      if (o === target) score -= 4
      if (o.firedAt != null && game.time - o.firedAt < 1 && hurtT > 0) score -= 6 // whoever is shooting it
      if (p.role === "hunter") score -= (o.score - bot.score) * 0.3
      if (p.role === "opportunist") score -= (1 - o.hp / o.maxHp) * 12
      if (p.role === "defender" && goalAt) score += game.dist(o, goalAt) * 0.6
      if (score < bestScore) { bestScore = score; best = o }
    }
    // Peaceable ones leave a far rival be, unless it's the rules' pick or it is shooting them.
    const calm = p.role === "collector" ? 7 : 10
    if (best && best !== named && game.dist(bot, best) > calm + p.aggro * 14 && hurtT <= 0) best = null
    target = best
    return target
  }

  // Each step: whether to shoot (once lined up, seen long enough to react, in the gun's reach) and
  // whether to use the ability. `want` is the angle to the target, `aim` where the bot points now.
  const trigger = (dt, want, aim, seenT, goal) => {
    hurtT -= dt
    if (bot.hp < lastHp - 0.5) hurtT = 0.9
    lastHp = bot.hp
    const out = { fire: false, ability: false, dash: false }
    const w = game.combat.arm.weapon(bot), ab = game.combat.arm.ability(bot)
    const t = target && target.alive ? target : null
    if (t && w) {
      const d = game.dist(bot, t)
      const reach = w.range * (w.pellets > 1 ? 0.7 : 0.9)
      const reaction = 0.55 - p.skill * 0.35
      // Cloaked, it holds its fire unless the ambush is point blank.
      const holding = bot.camo && (d > 7 || bot.hp < bot.maxHp / 2)
      if (seenT > reaction && d < reach && Math.abs(wrap(want - aim)) < 0.2 && !holding) {
        // A rail is a considered shot; anything else sprays.
        if (!w.hitscan || random() < 0.04 + p.skill * 0.1) out.fire = true
      }
    }
    if (hurtT > 0 && random() < 0.012 * (0.5 + p.skill)) out.dash = true
    // Watching (?watch), your runner keeps its camo off: a viewer's pictures should show it.
    if (ab && bot.abilCd === 0 && !(bot.isPlayer && game.watch && ab.key === "camo")) {
      if (ab.key === "camo") out.ability = (bot.hp < bot.maxHp / 2 && hurtT > 0) || (goal?.fight === false && t && random() < 0.02)
      else if (ab.key === "shield") out.ability = hurtT > 0.5 && random() < 0.06 * (0.4 + p.skill)
      else if (ab.key === "emp") {
        const near = game.actors.filter((o) => o !== bot && o.alive && game.dist(o, bot) < (ab.radius ?? 8) * 0.8).length
        out.ability = (t && game.dist(t, bot) < (ab.radius ?? 8) * 0.7 && random() < 0.03) || near >= 2 && random() < 0.05
      } else out.ability = !!t && random() < 0.01 // a game's own ability: now and then, in a fight
    }
    return out
  }

  // While it fights with nowhere the rules need it (wandering, or hunting this one), it holds the
  // gun's best range and strafes. Returns a move, or null to keep the rules' one.
  let strafe = random() < 0.5 ? 1 : -1, strafeT = 0
  const hold = (dt, goal) => {
    const t = target
    if (!t || !t.alive || !game.combat.arm.weapon(bot)) return null
    const hunting = goal?.hunt === t || pointOf(goal?.go) === t
    if (!hunting && (goal?.go || goal?.flee)) return null
    const w = game.combat.arm.weapon(bot)
    const ideal = w?.ideal ?? 10
    strafeT -= dt
    if (strafeT <= 0) { strafeT = 0.3 + random() * 0.7; strafe = random() < 0.5 ? -1 : 1 }
    const d = game.dist(bot, t), toward = Math.atan2(t.z - bot.z, t.x - bot.x)
    if (d > ideal * 1.2 || !game.world.sight(bot, t)) return { chase: t }
    const push = d < ideal * 0.6 ? -0.8 : 0
    return { mx: Math.cos(toward) * push + Math.cos(toward + 1.57) * strafe * 0.8, mz: Math.sin(toward) * push + Math.sin(toward + 1.57) * strafe * 0.8 }
  }

  return {
    perceive, trigger, hold,
    get target() { return target },
    get hurt() { return hurtT > 0 },
    reset() { target = null; hurtT = 0; lastHp = bot.hp },
  }
}
