// The game: what you do, what the bots want, how you score, when a round ends. kit/README.md
// lists all of it, with recipes (king of the hill, a heist, a deathmatch, waves, a race...).
// src/world.js says where it's played and how it looks.
//
// This one is a placeholder: cubes lie about; run over one for a point. Nothing else happens.
// Change it into a game.

export default {
  name: "Your game goes here",
  tagline: "A placeholder · run over the cubes",
  controls: ["WASD move", "Space dash"],
  roundSeconds: 120,
  bots: 5,

  // Each round's start: a cube on every item spot the setting has.
  setup(game) {
    for (const spot of game.spots("item")) game.spawn("cube", spot)
  },

  // An actor runs over a thing: a point, and the cube comes back somewhere else.
  touch(actor, thing, game) {
    if (thing.kind !== "cube") return
    thing.remove()
    game.score(actor, 1)
    game.after(3, () => game.spawn("cube", game.pick(game.spots("item"))))
  },

  // What a bot wants: the nearest cube.
  bot(bot, game) {
    const cube = game.nearest(bot, game.things("cube"))
    return cube ? { go: cube, stop: 0 } : { wander: true }
  },
}
