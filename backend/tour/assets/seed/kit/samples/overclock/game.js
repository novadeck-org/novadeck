// Overclock: three server cores stand in the vault. Stand in one alone to take it over; every
// core you hold pays a point every 2 s. Mechs carry scatterguns and rails; a takedown pays 2,
// and the leader carries a bounty. (A sample: src/game.js of a game.)

export default {
  name: "Overclock",
  tagline: "Take the cores · hold them · tear down the leader",
  controls: ["WASD walk", "Mouse aim & fire", "Space thrust", "Q ability"],
  how: [["Take", "Stand in a core alone to take it over"], ["Hold", "Each core you own pays a point every 2 s"], ["Tear down", "Takedowns pay 2, the leader 4"]],
  roundSeconds: 120,
  bots: 5,
  weapons: ["scatter", "rail"],
  abilities: ["shield", "emp"],
  pickups: ["health", "armor", "power"],
  moves: { speed: 7.5, accel: 9, dashSpeed: 22, dashCooldown: 2.2, radius: 0.75, maxHp: 150 },
  respawn: 3,
  zones: { core: { on: "point", count: 3, radius: 3.4, label: "Core" } },

  setup(game) {
    for (const z of game.zones("core")) { z.data.p = 0; z.data.pay = 0 }
  },

  update(game, dt) {
    for (const z of game.zones("core")) {
      const taker = z.holder
      if (taker && taker !== z.owner) {
        if (taker !== z.data.taker) { z.data.taker = taker; z.data.p = 0 }
        z.data.p += dt / (z.contested ? 4 : 1.6)
        if (z.data.p >= 1) {
          z.owner = taker; z.data.p = 0; z.setColor(taker.color); z.pulse()
          game.say(taker, ` overclocked ${z.label}`)
          game.sound("powerup", { at: z, volume: 0.6 })
        }
      } else if (!taker) z.data.p = Math.max(0, z.data.p - dt / 3)
      z.fill(z.data.p)
      if (z.owner) {
        z.data.pay += dt
        if (z.data.pay >= 2) { z.data.pay -= 2; game.score(z.owner, 1) }
      }
    }
    const lead = game.leader()
    for (const a of game.actors) a.tag = a === lead && lead.score > 0 ? "BOUNTY" : ""
  },

  down(actor, by, game) {
    if (!by || by === actor) return
    const bounty = actor.tag === "BOUNTY"
    game.score(by, bounty ? 4 : 2, bounty ? `collected the bounty on ${actor.name}` : undefined)
  },

  bot(bot, game) {
    const cores = game.zones("core")
    const core = game.nearest(bot, cores, (z) => z.owner !== bot)
    if (bot.hp < bot.maxHp * 0.35) { const h = game.nearest(bot, game.things("health")); if (h && game.dist(bot, h) < 25) return { go: h, stop: 0 } }
    const lead = game.leader()
    if (bot.persona.role === "hunter" && lead && lead !== bot && lead.score > bot.score + 4) return { hunt: lead }
    if (!core) return { go: game.nearest(bot, cores), stop: 1.5, circle: true }
    return { go: core, stop: 1.5, circle: true, fight: core.holder && core.holder !== bot ? core.holder : true }
  },

  endText(game, winner, won) { return { title: won ? "System overclocked" : `${winner.name} owns the vault`, subtitle: `${Math.round(winner.score)} cycles` } },
}
