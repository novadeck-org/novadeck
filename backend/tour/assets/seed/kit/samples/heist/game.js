// Night Haul: data shards lie in the streets. Run over them to carry them, then hold the live
// uplink to bank them, a shard at a time. Banked is score; carried is only yours till you drop.
// Get flatlined and you spill what you carry, so the rich are worth shooting. The uplink moves
// every 25 s. (A sample: src/game.js of a game, with ./world.js as its src/world.js.)

const BANK_EVERY = 0.3 // seconds a shard, holding the uplink alone (slower contested)

export default {
  name: "Night Haul",
  tagline: "Grab the data · bank it at the uplink · flatline the rich",
  controls: ["WASD move", "Mouse aim & fire", "Space dash", "Q ability"],
  how: [["Grab", "Run over data shards to carry them"], ["Bank", "Hold the lit uplink to cash them in"], ["Hunt", "Flatline a carrier and their haul spills"]],
  roundSeconds: 120,
  bots: 5,
  weapons: ["smg", "scatter", "rail"],
  abilities: ["camo", "shield", "emp"],
  pickups: ["health"],
  zones: { uplink: { on: "point", radius: 3.4, label: "Uplink" } },

  init(game) { this.carry = game.ui.bar("Carried", { color: 0x29ffa8, max: 20 }) },

  setup(game) {
    for (const spot of game.spots("item")) game.spawn("data", spot)
    for (const a of game.actors) a.data.carry = 0
    light(game, game.pick(game.zones("uplink")))
    game.every(25, () => light(game, game.pick(game.zones("uplink").filter((z) => z !== game.state.uplink)), true))
    game.every(2, () => { if (game.things("data").length < game.spots("item").length * 0.7) game.spawn("data", game.pick(game.spots("item"))) })
  },

  touch(actor, thing, game) {
    if (thing.kind !== "data" || actor.data.carry >= 20) return
    thing.remove()
    actor.data.carry += thing.value
    game.sound("pickup", { at: actor, volume: actor.isPlayer ? 0.8 : 0.25 })
  },

  update(game, dt) {
    const up = game.state.uplink, h = up.holder
    if (h?.data.carry) {
      h.data.bankT = (h.data.bankT ?? 0) + dt / (up.contested ? 2 : 1)
      if (h.data.bankT >= BANK_EVERY) { h.data.bankT = 0; h.data.carry--; game.score(h, 1); up.pulse() }
      up.fill(1 - (h.data.carry % 5) / 5)
    } else up.fill(0)
    for (const a of game.actors) { a.tag = a.data.carry ? `◆ ${a.data.carry}` : ""; a.data.carrying = a.data.carry > 0 }
    this.carry.set(game.player.data.carry ?? 0)
  },

  // Flatlined: the haul spills where you fell; the one who did it gets a point a 4 shards.
  down(actor, by, game) {
    const n = actor.data.carry ?? 0
    actor.data.carry = 0
    for (let i = 0; i < n; i++) {
      const a = (i / Math.max(1, n)) * Math.PI * 2, r = 1 + (i % 3) * 0.7
      const at = { x: actor.x + Math.cos(a) * r, z: actor.z + Math.sin(a) * r }
      game.spawn("data", game.world.circleFree(at.x, at.z, 0.4) ? at : actor)
    }
    if (by && by !== actor) game.score(by, 1 + Math.floor(n / 4))
    if (n >= 6 && by) game.say(by, ` dropped `, actor, ` with ${n} shards`)
  },

  bot(bot, game) {
    const up = game.state.uplink, carry = bot.data.carry ?? 0
    if (carry >= bot.persona.greed + 2 || (carry && game.timeLeft < 15) || (carry >= 3 && bot.hp < 40)) return { go: up, stop: up.radius * 0.5, circle: true }
    if (bot.hp < 45) { const h = game.nearest(bot, game.things("health")); if (h) return { go: h, stop: 0, fight: false } }
    // Hunters go after the richest carrier they know of.
    const rich = game.nearest(bot, game.actors, (a) => (a.data.carry ?? 0) >= 6)
    if (rich && bot.persona.role === "hunter") return { hunt: rich }
    const shard = game.nearest(bot, game.things("data"))
    return shard ? { go: shard, stop: 0 } : { go: up, stop: 2, circle: true }
  },

  endText(game, winner, won) {
    return { title: won ? "Haul banked" : `${winner.name} cashed out`, subtitle: `${Math.round(winner.score)} shards banked` }
  },
}

// Lights one uplink and dims the rest.
function light(game, up, moved) {
  game.state.uplink = up
  for (const z of game.zones("uplink")) { z.setColor(z === up ? 0xffb000 : 0x3a2a12); z.marker?.set({ hidden: z !== up }); z.fill(0) }
  if (moved) { game.toast("The uplink moved", { color: 0xffb000 }); game.sound("alarm", { volume: 0.4 }) }
}
