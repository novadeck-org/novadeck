// The game's rules: what you do, what the bots want, how you score, when it ends.
// The kit runs everything else. kit/README.md lists the `game` these functions get, and recipes
// for other games (king of the hill, tag, waves, races, shooting...).
//
// This one, Data Heist: data lies around the arena. Run over it to carry it, then stand in the
// live uplink to bank it, point by point. The live uplink moves every 30 s. Dash into a runner
// who carries data to knock half of it loose. Most banked when time runs out wins.

const CARRY_MAX = 8 // data one runner can carry
const BANK_EVERY = 0.25 // seconds to bank one piece, standing in the uplink
const POINTS = 10 // per piece banked
const UPLINK_TURN = 30 // seconds before the live uplink moves

export default {
  name: "Data Heist",
  tagline: "Grab the data · bank it at the uplink · ram the rich",
  controls: ["WASD move", "Space dash", "Dash into a runner to steal"],
  roundSeconds: 120,
  bots: 5,
  // How every runner moves (see kit/README.md → Moves); `player` changes only yours.
  moves: { speed: 9, accel: 12, friction: 7, dashSpeed: 28, dashCooldown: 1.2 },
  player: {},

  // Once, when the game loads: HUD pieces that stay.
  init(game) {
    this.bar = game.ui.bar("Data", { color: game.arena.things.data.color, max: CARRY_MAX })
  },

  // Each round's start.
  setup(game) {
    for (const spot of game.spots("data")) game.spawn("data", spot)
    for (const a of game.actors) a.data.carry = 0
    liveUplink(game, 0)
    game.every(UPLINK_TURN, () => liveUplink(game, game.state.live + 1, true))
    // Keep the floor stocked.
    game.every(2.5, () => {
      const spots = game.spots("data")
      if (game.things("data").length < spots.length * 0.8) game.spawn("data", game.pick(spots))
    })
  },

  // An actor runs over a thing.
  touch(actor, thing, game) {
    if (thing.kind !== "data" || actor.data.carry >= CARRY_MAX) return
    actor.data.carry++
    thing.remove()
    game.sound("pickup", { at: actor, volume: actor.isPlayer ? 1 : 0.3 })
  },

  // Every step (1/60 s).
  update(game, dt) {
    const up = game.state.uplink
    for (const a of up.inside) {
      if (!a.data.carry) { a.data.bankT = 0; continue }
      a.data.bankT = (a.data.bankT ?? 0) + dt
      if (a.data.bankT < BANK_EVERY) continue
      a.data.bankT = 0
      a.data.carry--
      a.data.banked = (a.data.banked ?? 0) + 1
      game.score(a, POINTS)
      up.pulse()
      if (a.data.carry === 0) {
        game.say(a, ` banked ${a.data.banked * POINTS} ${game.words.unit}`)
        if (a.isPlayer) game.sound("bank")
        a.data.banked = 0
      }
    }
    for (const a of game.actors) a.tag = a.data.carry ? `◆ ${a.data.carry}` : ""
    this.bar.set(game.player.data.carry ?? 0)
  },

  // Two runners collide; `hitter` is the one going harder into the other.
  bump(hitter, hit, game) {
    if (!hitter.dashing) return
    hit.knock(hitter, 14)
    if (!hit.data.carry || hit.safeT > 0) return
    const lost = Math.ceil(hit.data.carry / 2)
    hit.data.carry -= lost
    hit.stun(0.5)
    for (let i = 0; i < lost; i++) {
      const a = (i / lost) * Math.PI * 2 + game.random()
      const spot = { x: hit.x + Math.cos(a) * 2.2, z: hit.z + Math.sin(a) * 2.2 }
      game.spawn("data", game.world.circleFree(spot.x, spot.z, 0.5) ? spot : hit)
    }
    game.say(hitter, ` knocked ${lost} data off `, hit)
    game.sound("steal", { at: hit })
    if (hit.isPlayer) game.toast(`${hitter.name} rammed you: −${lost} data`)
    if (hitter.isPlayer) game.toast(`Rammed ${hit.name}: ${lost} data loose`)
  },

  // What a bot wants, asked a few times a second. Returns a goal (kit/README.md → Bots).
  bot(bot, game) {
    const up = game.state.uplink
    const carry = bot.data.carry ?? 0
    const bank = { go: up, stop: up.radius * 0.5, circle: true }
    if (carry >= Math.min(bot.persona.greed, CARRY_MAX) || (carry > 0 && game.timeLeft < 15)) return bank
    // Carrying, with a rival close and ready to dash: run.
    const hunter = carry >= 2 && game.nearest(bot, game.actors, (a) => a.dashReady && game.dist(bot, a) < 5)
    if (hunter && bot.persona.nerve < 0.6) return { flee: hunter }
    // A loaded rival near: ram it.
    const rich = game.nearest(bot, game.actors, (a) => (a.data.carry ?? 0) >= 3 && game.dist(bot, a) < 8 + bot.persona.aggro * 10)
    if (rich && bot.persona.aggro > 0.4 && bot.dashReady) return { go: rich, stop: 0, dash: true }
    const data = game.nearest(bot, game.things("data"))
    return data ? { go: data, stop: 0 } : carry ? bank : { wander: true }
  },

  // The words on the end screen.
  endText(game, winner, won) {
    return {
      title: won ? "Heist complete" : `${winner.name} wins`,
      subtitle: `${Math.round(winner.score)} ${game.words.unit} banked`,
    }
  },
}

// Lights up one uplink and dims the others.
function liveUplink(game, n, announce) {
  const ups = game.zones("uplink")
  if (!ups.length) return
  n %= ups.length
  game.state.live = n
  game.state.uplink = ups[n]
  const look = game.arena.zones.uplink
  ups.forEach((z, i) => {
    z.setColor(i === n ? look.color : look.idle)
    z.marker?.set({ hidden: i !== n })
  })
  if (announce) {
    game.toast("The uplink moved", { color: look.color })
    game.sound("alarm", { volume: 0.4 })
  }
}
