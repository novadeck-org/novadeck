// The abilities, after NIGHTHAUL's chrome (shared/constants.js CHROME, PULSE; server/room.js
// useAbility): camo, a deflector shield and an EMP. One a runner, on Q / right click (bots use
// theirs when it pays, kit/play/fight.js). Nothing drawn here.
//
// src/game.js names those on offer, `abilities: ["camo", "shield", "emp"]`, or adds its own:
// `abilities: { blink: { name: "Blink", desc: "…", duration: 0, cooldown: 6, use(actor, game) {…} } }`.
// `actor.abilT` is the seconds it has left running, `actor.abilCd` the seconds before it's ready.

export const ABILITIES = {
  camo: {
    name: "Ghostskin", desc: "Camo. Vanish, sprint and patch up. Firing breaks it.",
    duration: 4.5, cooldown: 11, speed: 1.28, regen: 12, sound: "camo",
  },
  shield: {
    name: "Aegis", desc: "Deflector field. Bounces incoming rounds back.",
    duration: 1.7, cooldown: 12.5, sound: "shield",
  },
  emp: {
    name: "Pulse", desc: "EMP burst. Staggers runners nearby, wipes their rounds.",
    duration: 0.35, cooldown: 10, radius: 8, damage: 22, stun: 1.1, slow: 1.4, knock: 26, sound: "emp",
  },
}

export const abilityTable = (spec) => {
  if (!spec) return {}
  const entries = Array.isArray(spec) ? spec.map((k) => [k, {}]) : Object.entries(spec)
  const out = {}
  for (const [key, def] of entries) {
    const base = ABILITIES[key] ?? { name: key, desc: "", duration: 0, cooldown: 8 }
    out[key] = { ...base, ...(def === true ? {} : def), key }
  }
  return out
}

// Starts `actor`'s ability. Returns true if it went off.
export const useAbility = (game, actor, ab) => {
  if (!ab || actor.abilCd > 0 || actor.stunT > 0 || !actor.alive) return false
  actor.abilT = ab.duration
  actor.abilCd = ab.cooldown
  actor.safeT = 0 // an ability, like a shot, ends spawn protection
  game.sound(ab.sound ?? "magic", { at: actor, volume: actor.isPlayer ? 0.9 : 0.5 })
  if (typeof ab.use === "function") ab.use(actor, game)
  else if (ab.key === "emp") emp(game, actor, ab)
  else if (ab.key === "camo") game.fx3d.ring(actor.x, actor.z, actor.color, 0.4, 2.2)
  else if (ab.key === "shield") game.fx3d.ring(actor.x, actor.z, 0xffffff, 0.6, 1.8)
  game.rules.ability?.(actor, ab.key, game)
  return true
}

// The EMP: knocks back, stuns and slows everyone in reach and in sight, and wipes their rounds.
const emp = (game, actor, ab) => {
  game.fx3d.ring(actor.x, actor.z, actor.color, 0.6, ab.radius)
  game.fx3d.flash(actor.x, actor.z, actor.color, ab.radius * 0.5, 0.25)
  if (actor.isPlayer) game.juice.shake(0.35)
  for (const o of game.actors) {
    if (o === actor || !o.alive || o.safeT > 0) continue
    if (game.dist(o, actor) > ab.radius || !game.world.sight(actor, o)) continue
    o.knock(actor, ab.knock)
    o.stun(ab.stun)
    o.slowT = Math.max(o.slowT ?? 0, ab.slow)
    if (o.ability === "camo") o.abilT = 0
    o.damage(ab.damage, actor)
  }
  game.clearShots((s) => s.from !== actor && game.dist(s, actor) < ab.radius)
}
