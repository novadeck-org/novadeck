// Fighting, with nothing drawn: each runner's weapon and ability, health that comes back after a
// few quiet seconds, respawns, and the pickups on the setting's pickup spots. kit/core.js runs it
// every step for the page and for kit/sim.mjs alike. After NIGHTHAUL's server/room.js (fire,
// hurt, regen, health sites).
//
// Read from src/game.js: weapons, abilities, pickups, regen (true, or { delay, rate }), respawn
// (seconds), loadout ({ weapon, ability } the player starts with).
import { weaponTable, fire } from "./weapons.js"
import { abilityTable, useAbility } from "./abilities.js"

// The pickups the kit knows: what each does when touched, and how it looks.
export const PICKUPS = {
  health: { shape: "cross", color: 0x29ffa8, every: 16, label: "Health", take: (a) => (a.hp < a.maxHp ? (a.hp = Math.min(a.maxHp, a.hp + 50), true) : false), sound: "heal" },
  speed: { shape: "star", color: 0x19e6ff, every: 20, label: "Overdrive", take: (a, game) => (a.boost("speed", 1.4, 5), true), sound: "powerup" },
  power: { shape: "crystal", color: 0xff2bd6, every: 24, label: "Overcharge", take: (a, game) => { a.damageK = 2; game.after(6, () => { a.damageK = 1 }); return true }, sound: "powerup" },
  armor: { shape: "ring", color: 0xffb000, every: 20, label: "Plating", take: (a) => { a.maxHp = a.base.maxHp + 50; a.hp = a.maxHp; return true }, sound: "powerup" },
}

export const createCombat = (game) => {
  const rules = game.rules
  const weapons = weaponTable(rules.weapons)
  const abilities = abilityTable(rules.abilities)
  const pickupKinds = !rules.pickups ? {} : Object.fromEntries((Array.isArray(rules.pickups) ? rules.pickups.map((k) => [k, {}]) : Object.entries(rules.pickups)).map(([k, v]) => [k, { ...PICKUPS[k], ...(v === true ? {} : v), kind: k }]))
  const regen = rules.regen === false ? null : { delay: 4, rate: 14, ...(typeof rules.regen === "object" ? rules.regen : {}) }
  const weaponKeys = Object.keys(weapons), abilityKeys = Object.keys(abilities)
  const combat = {
    weapons, abilities, pickups: pickupKinds,
    on: weaponKeys.length > 0,
    abilityOn: abilityKeys.length > 0,
    // The player's pick from the title's loadout; bots get theirs from their seed.
    loadout: { weapon: rules.loadout?.weapon ?? weaponKeys[0] ?? null, ability: rules.loadout?.ability ?? abilityKeys[0] ?? null },
  }

  // Each round's start: every runner's kit and timers.
  combat.arm = (a, i) => {
    const pick = (keys, n) => (keys.length ? keys[n % keys.length] : null)
    if (a.isPlayer) { a.weapon = combat.loadout.weapon; a.ability = combat.loadout.ability }
    else if (!a.armed) {
      // A lobby carries every gun and ability: bots take them in turn from a seeded start.
      // null (game.addBot({ weapon: null })) stays unarmed.
      if (a.weapon === undefined) a.weapon = pick(weaponKeys, i + Math.floor(game.random() * 3))
      if (a.ability === undefined) a.ability = pick(abilityKeys, i + Math.floor(game.random() * 3))
    }
    a.armed = true
    a.fireCd = 0; a.abilT = 0; a.abilCd = 0; a.slowT = 0; a.quietT = 0; a.damageK = 1; a.shots = 0
  }
  combat.arm.weapon = (a) => weapons[a.weapon] ?? null
  combat.arm.ability = (a) => abilities[a.ability] ?? null

  const pickupThings = []
  combat.setup = () => {
    pickupThings.length = 0
    const spots = game.spots("pickup")
    const kinds = Object.keys(pickupKinds)
    if (!kinds.length) return
    spots.forEach((spot, i) => {
      const kind = kinds[i % kinds.length]
      pickupThings.push({ spot, kind, thing: game.spawn(kind, spot), at: 0 })
    })
  }
  // A pickup: true when the kit took it (rules.touch hears of everything else).
  combat.touch = (a, thing) => {
    const p = pickupKinds[thing.kind]
    if (!p) return false
    if (!p.take(a, game)) return true
    thing.remove()
    game.sound(p.sound ?? "pickup", { at: a, volume: a.isPlayer ? 1 : 0.35 })
    if (a.isPlayer) game.toast(p.label, { color: p.color })
    const slot = pickupThings.find((s) => s.thing === thing)
    if (slot) { slot.thing = null; slot.at = game.time + p.every }
    return true
  }

  // One step of a runner: its input's fire and ability, its timers, its health coming back.
  combat.step = (a, inp, dt) => {
    const dec = (k) => { a[k] = a[k] > dt ? a[k] - dt : 0 }
    dec("fireCd"); dec("abilT"); dec("abilCd"); dec("slowT")
    a.quietT += dt
    a.camo = a.ability === "camo" && a.abilT > 0
    a.shielded = a.ability === "shield" && a.abilT > 0
    const ab = abilities[a.ability]
    a.slow = (a.camo ? ab.speed ?? 1.28 : 1) * (a.slowT > 0 ? 0.55 : 1)
    if (!a.alive || a.frozen) return
    if (inp.ability && ab && useAbility(game, a, ab)) { a.camo = a.ability === "camo"; a.shielded = a.ability === "shield" }
    const w = weapons[a.weapon]
    if (inp.fire && w && a.fireCd === 0 && a.stunT === 0) {
      a.fireCd = w.cooldown
      if (a.camo) { a.abilT = 0; a.camo = false } // firing breaks camo
      a.safeT = 0
      a.firedAt = game.time
      fire(game, a, w, Number.isFinite(inp.aim) ? inp.aim : a.aim)
    }
    if (a.camo && ab.regen) a.hp = Math.min(a.maxHp, a.hp + ab.regen * dt)
    if (regen && a.quietT > regen.delay && a.hp < a.maxHp) a.hp = Math.min(a.maxHp, a.hp + regen.rate * dt)
  }
  // Taking damage resets the quiet time and breaks camo, after NIGHTHAUL's hurt.
  combat.hurt = (a) => {
    a.quietT = 0
    if (a.camo) a.abilT = Math.min(a.abilT, 0.6)
  }

  combat.tick = () => {
    for (const s of pickupThings) if (!s.thing && game.time >= s.at) s.thing = game.spawn(s.kind, s.spot)
  }
  return combat
}
