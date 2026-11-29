// Gate Run: race through the setting's points in order, round and round. Each gate pays 1, a lap
// 3 more. A runner tucked in behind another runs faster; a dash shoves a rival off the line.
export default {
  name: "Gate Run",
  tagline: "Gate to gate · draft · shove",
  roundSeconds: 120,
  bots: 5,
  zones: { gate: { on: "point", radius: 2.6, label: "Gate" } },
  setup(game) {
    // The gates in order round the middle.
    const c = game.spots("center")[0] ?? { x: 0, z: 0 }
    game.state.gates = [...game.zones("gate")].sort((a, b) => Math.atan2(a.z - c.z, a.x - c.x) - Math.atan2(b.z - c.z, b.x - c.x))
    game.state.gates.forEach((z, i) => { z.order = i; z.marker?.set({ label: String(i + 1) }) })
    for (const a of game.actors) { a.data.next = 0; a.data.lap = 0 }
  },
  update(game) {
    for (const a of game.actors) {
      const front = game.nearest(a, game.actors, (o) => game.dist(a, o) < 5 && Math.cos(Math.atan2(o.z - a.z, o.x - a.x) - a.facing) > 0.7)
      a.speed = a.base.speed * (front ? 1.2 : 1)
      a.tag = `${a.data.next + 1}`
    }
  },
  enter(actor, zone, game) {
    if (zone.kind !== "gate" || zone.order !== actor.data.next) return
    const n = game.state.gates.length
    actor.data.next = (zone.order + 1) % n
    game.score(actor, 1)
    if (actor.data.next === 0) { actor.data.lap++; game.score(actor, 3, `finished lap ${actor.data.lap}`) }
  },
  bump(hitter, hit) { if (hitter.dashing) { hit.knock(hitter, 20); hit.stun(0.7) } },
  bot(bot, game) {
    const gate = game.state.gates[bot.data.next]
    const ahead = game.nearest(bot, game.actors, (a) => a.score >= bot.score && game.dist(bot, a) < 4)
    if (ahead && bot.dashReady && bot.persona.aggro > 0.5) return { go: ahead, stop: 0, dash: true }
    return { go: gate, stop: 0.5, dash: true, dashRange: 12 }
  },
}
