// Sky Crown: one crown pad is lit at a time, high over the abyss, and moves every 18 s. Hold it
// to score; ram whoever holds it with a boost to knock them off and stun them. No guns: a
// shield shrugs off a ram, an EMP clears the pad. (A sample: src/game.js of a game.)

export default {
  name: "Sky Crown",
  tagline: "Hold the lit pad · ram the king off it",
  controls: ["WASD steer", "Space boost-ram", "Q ability"],
  how: [["Hold", "Stay on the lit pad to score"], ["Ram", "Boost into the king to knock them off"], ["Move", "The pad jumps every 18 s"]],
  roundSeconds: 120,
  bots: 5,
  abilities: ["shield", "emp"],
  pickups: ["speed"],
  moves: { speed: 12, accel: 8, friction: 3.5, dashSpeed: 36, dashTime: 0.2, dashCooldown: 1.4, radius: 0.7 },
  zones: { crown: { on: "point", radius: 3.8, label: "Crown" } },

  setup(game) {
    move(game)
    game.every(18, () => move(game))
  },

  update(game, dt) {
    const pad = game.state.pad
    const king = game.hold(pad, dt, { rate: 1.5, contested: 0.5 })
    if (king !== game.state.king) {
      if (game.state.king) game.state.king.tag = ""
      game.state.king = king
      if (king) { king.tag = "♛"; pad.setColor(king.color); game.say(king, " took the crown") }
      else pad.setColor()
    }
  },

  // A boost into someone knocks them hard and stuns them, unless their shield is up.
  bump(hitter, hit, game) {
    if (!hitter.dashing) return
    if (hit.shielded) { hitter.knock(hit, 22); hitter.stun(0.5); return }
    hit.knock(hitter, hit === game.state.king ? 30 : 20)
    hit.stun(0.6)
    if (hit === game.state.king) { game.score(hitter, 2, "dethroned the king"); game.sound("explode", { at: hit, volume: 0.6 }) }
  },

  bot(bot, game) {
    const pad = game.state.pad, king = pad.holder
    if (king && king !== bot && bot.dashReady && game.dist(bot, king) < 8) return { go: king, stop: 0, dash: true, dashRange: 8 }
    return { go: pad, stop: 1.6, circle: true }
  },

  endText(game, winner, won) { return { title: won ? "Crowned" : `${winner.name} holds the sky`, subtitle: `${Math.round(winner.score)} points` } },
}

// Lights another pad, far from the last one.
function move(game) {
  const pads = game.zones("crown"), old = game.state.pad
  const choices = pads.filter((z) => z !== old && (!old || game.dist(z, old) > 10))
  const pad = game.pick(choices.length ? choices : pads.filter((z) => z !== old))
  game.state.pad = pad
  for (const z of pads) { z.setColor(z === pad ? undefined : 0x241a3a); z.marker?.set({ hidden: z !== pad }) }
  if (old) { game.toast("The crown moved", { color: 0xffd84d }); game.sound("alarm", { volume: 0.35 }) }
}
