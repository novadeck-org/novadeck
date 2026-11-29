// Bounty Run: a deathmatch where the price follows the leader. A takedown pays 1, and 1 more for
// each takedown the victim made in a row (a streak). The round's leader glows and pays 3.
export default {
  name: "Bounty Run",
  tagline: "Every takedown pays · end a streak for more",
  roundSeconds: 120,
  bots: 5,
  weapons: ["smg", "scatter", "rail"],
  abilities: ["camo", "shield", "emp"],
  pickups: ["health", "power"],
  update(game) { const lead = game.leader(); for (const a of game.actors) a.tag = a === lead && a.score > 0 ? "★ 3" : a.data.streak >= 2 ? `🔥${a.data.streak}` : "" },
  down(actor, by, game) {
    const streak = actor.data.streak ?? 0
    actor.data.streak = 0
    if (!by || by === actor) return
    by.data.streak = (by.data.streak ?? 0) + 1
    game.score(by, actor === game.leader() ? 3 : 1 + streak)
    if (streak >= 2) game.say(by, " ended ", actor, `'s streak of ${streak}`)
  },
  bot(bot, game) {
    if (bot.hp < 45) { const h = game.nearest(bot, game.things("health")); if (h) return { go: h, stop: 0 } }
    const lead = game.leader()
    if (lead && lead !== bot && (bot.persona.role === "hunter" || bot.persona.aggro > 0.6)) return { hunt: lead }
    const near = game.nearest(bot, game.actors)
    return near ? { hunt: near } : { wander: true }
  },
}
