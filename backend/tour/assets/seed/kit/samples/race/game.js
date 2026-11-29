// Gate Run: one gate is lit at a time, in order round the middle. First through it takes 3, anyone
// through in the 2 s after takes 1, then the next one lights. Boost cells lie off the line (worth
// the detour?); a runner tucked in behind another runs faster; a dash shoves a rival off the line.
// (A sample: src/game.js of a game, with ./world.js as its src/world.js.)

export default {
  name: "Gate Run",
  tagline: "First through the gate · draft · shove",
  controls: ["WASD steer", "Space dash"],
  how: [["Race", "First through the lit gate takes 3"], ["Draft", "Tuck in behind a rival to run faster"], ["Boost", "Grab the stars for a burst"]],
  roundSeconds: 120,
  bots: 5,
  zones: { gate: { on: "point", radius: 2.8, label: "Gate" } },

  setup(game) {
    // The gates in order round the middle.
    const c = game.spots("center")[0] ?? { x: 0, z: 0 }
    game.state.gates = [...game.zones("gate")].sort((a, b) => Math.atan2(a.z - c.z, a.x - c.x) - Math.atan2(b.z - c.z, b.x - c.x))
    game.state.gates.forEach((z, i) => { z.order = i; z.marker?.set({ label: `Gate ${i + 1}` }) })
    light(game, 0)
    for (const spot of game.spots("item")) game.spawn("boost", spot)
  },

  touch(actor, thing, game) {
    if (thing.kind !== "boost") return
    thing.remove()
    actor.data.boostT = game.time + 2
    game.sound("powerup", { at: actor, volume: actor.isPlayer ? 0.8 : 0.3 })
    game.after(8, () => game.spawn("boost", thing))
  },

  update(game) {
    for (const a of game.actors) {
      const front = game.nearest(a, game.actors, (o) => game.dist(a, o) < 5 && Math.cos(Math.atan2(o.z - a.z, o.x - a.x) - a.facing) > 0.7)
      a.speed = a.base.speed * (front ? 1.15 : 1) * (game.time < (a.data.boostT ?? 0) ? 1.45 : 1)
    }
  },

  enter(actor, zone, game) {
    const s = game.state
    if (zone !== s.gate || s.through.has(actor)) return
    s.through.add(actor)
    if (s.through.size === 1) {
      game.score(actor, 3, `took gate ${zone.order + 1}`)
      zone.setColor(actor.color); zone.pulse()
      game.after(2, () => light(game, (zone.order + 1) % s.gates.length))
    } else game.score(actor, 1)
  },

  bump(hitter, hit) { if (hitter.dashing) { hit.knock(hitter, 20); hit.stun(0.7) } },

  bot(bot, game) {
    const gate = game.state.gate
    if (game.state.through.has(bot)) {
      // Through already: head for the next gate early.
      const next = game.state.gates[(gate.order + 1) % game.state.gates.length]
      return { go: next, stop: 2, crowd: false }
    }
    const ahead = game.nearest(bot, game.actors, (a) => game.dist(bot, a) < 4 && game.dist(a, gate) < game.dist(bot, gate))
    if (ahead && bot.dashReady && bot.persona.aggro > 0.5) return { go: ahead, stop: 0, dash: true }
    const boost = game.nearest(bot, game.things("boost"), (b) => game.dist(bot, b) < 3 + bot.persona.greed && game.dist(b, gate) < game.dist(bot, gate))
    if (boost && bot.persona.role !== "defender") return { go: boost, stop: 0, crowd: false }
    return { go: gate, stop: 0.5, dash: true, dashRange: 12, crowd: false }
  },
}

// Lights gate n and dims the others.
function light(game, n) {
  const s = game.state
  s.gate = s.gates[n]
  s.through = new Set()
  for (const z of s.gates) { z.setColor(z === s.gate ? undefined : 0x1d2a26); z.marker?.set({ hidden: z !== s.gate }) }
}
