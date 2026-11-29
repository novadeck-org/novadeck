// Last Light: no rivals, only drone waves, each bigger, from the edges. Shoot them down (a point
// each); a drone that reaches you hurts. Still standing at the end: you win.
export default {
  name: "Last Light",
  tagline: "Hold out · the drones come in waves",
  roundSeconds: 120,
  bots: 0,
  weapons: ["smg", "scatter"],
  abilities: ["emp", "shield"],
  pickups: ["health", "power"],
  respawn: false,
  setup(game) { game.state.wave = 0; wave(game); game.every(20, () => wave(game)) },
  update(game) { if (!game.player.alive) game.end(null) },
  bump(hitter, hit, game) {
    const drone = [hitter, hit].find((a) => a.data.drone), you = [hitter, hit].find((a) => a.isPlayer)
    if (drone && you) { you.damage(12, drone); you.knock(drone, 14) }
  },
  down(actor, by, game) {
    if (!actor.data.drone) return
    game.score(game.player, 1)
    actor.kill(by, false); actor.remove()
    return false
  },
  bot(bot, game) {
    if (bot.isPlayer) {
      const d = game.nearest(bot, game.actors, (a) => a.data.drone)
      if (bot.hp < 40) { const h = game.nearest(bot, game.things("health")); if (h) return { go: h, stop: 0 } }
      return d ? { hunt: d } : { wander: true }
    }
    return { go: game.player, stop: 0, fight: false }
  },
  winner(game) { return game.player.alive ? game.player : null },
  endText(game, winner, won) { return { title: won ? "You held out" : "The light went out", subtitle: `Wave ${game.state.wave} · ${Math.round(game.player.score)} drones down` } },
}
function wave(game) {
  game.state.wave++
  game.banner(`Wave ${game.state.wave}`)
  for (let i = 0; i < 2 + game.state.wave * 2; i++)
    game.addBot({ name: "Drone", actor: "drone", color: 0xff3b3b, ranked: false, hp: 20, weapon: null, ability: null, data: { drone: true }, moves: { speed: 4 + game.state.wave * 0.5, dashSpeed: 0 }, at: game.pick(game.spots("bot")) })
}
