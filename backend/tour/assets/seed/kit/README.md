# The kit

A neon arena game that already runs: a 3D arena on a plane, a camera that follows you from above,
you on WASD with acceleration, friction and a dash, five named bots that play as rivals (each with a
role: hunter, collector, defender, opportunist), a round (title → 3-2-1 → about 2 minutes → end
screen with the scores → play again), a HUD, sound and juice.

**You change two files. The kit runs them; leave `kit/` and `src/main.js` as they are.**

- `src/rules.js`: what the game is. The objective, what the bots want, scoring, abilities, how
  a round ends.
- `src/arena.js`: where it's played. The layout, what lies in it, colours, the HUD's words,
  sounds, music.

Both are plain objects (`export default { ... }`). Every field is optional: a missing one keeps
the kit's default. An error in either shows in red at the bottom of the page.
`?play` in the page's address skips the title; `?seed=3` makes a round repeatable.
In the browser console, `game` is the running game (`game.player`, `game.bots`, `game.phase`).

## Watching a round

For a viewer that can only look at a page (a screenshot and the page's title, no keys, no clicks):

- `?watch&seed=1`: the round starts at once, and the player is played by the same bot brain as the
  rivals (`rules.bot(bot, game)`), so a round shows the objective the rules ask for. Nothing waits for input.
- `&t=40`: fast-forwards 40 seconds of the round before the first frame (about 0.2 s for 100 s),
  then it runs on live. Look at `?watch&seed=1&t=30`, `t=60`, `t=90`: the same seed is the same round
  every time. Past the round's length (`t=200`) the end screen with the scores shows.
- The page's title says where the round is: `play 0:42 · Juno-9 12 · You 9 · Kestrel 4`, and at
  the end `end · Juno-9 wins · Juno-9 30 · You 20 …`. An error in `src/rules.js` or `src/arena.js`
  comes first: `error: rules.update threw: …`. A title that starts with `loading` (or is `Arena`)
  means the page hadn't started yet: look again.

## Check it plays as a contest

`node kit/sim.mjs` plays 20 whole rounds of your rules on your arena in node, with nothing drawn,
in a few seconds, seeded as `?watch&seed=1` to `seed=20` are. (Node and the browser round some
maths in the last digit differently, so a seed's round can part from the page's after a crowded
moment: read the numbers over all the rounds, not one board.) Run it after every change to the
objective or the scoring:

```
$ node kit/sim.mjs
Data Heist: 20 rounds, 6 runners, seeds 1–20
 seed  scored  lead changes  margin  board
    1     6/6             3      30  You 170 · Juno-9 140 · Sable 120 · …
…
scored: 6 of 6 a round · 4+ scored in 20/20 rounds · lead changes: 3.2 a round · rounds with 5+ on 0: 0 · …
✓ plays as a contest
```

A contest: most runners score (4 of 6 in most rounds, never 5 on 0), the lead changes hands (2 or
more times a round) and someone scores every few seconds (6 or more scoring moments a minute). It
says what fell short. `--seed 7` plays one round with the scores every 20 s, `--seed 7 --trace 2`
prints what each runner goes for every 2 s (and when the kit turned it away from a crowd), `--seeds
50` plays more, `--json` gives it all as data, `--rules`/`--arena` take other files.

When it isn't a contest yet, look at the scoring first:

- **Nobody scores while it's contested** (`inside.length === 1`): score the zone's `holder` instead
  (`game.hold(zone, dt)`, below). A contested place should pay out slower, never freeze.
- **Points come in big lumps** (10 for a delivery, every 15 s): score in small steps (a point a
  second while holding, a few for a steal, a bonus for the delivery), so the lead can change.
- **One runner snowballs**: make pressure pay (a steal scores, the rich carry a bounty), or move
  the objective (the live zone moves every 20 s).
- **A place is far from some starts**: the default arena starts everyone on the edge; keep `P` and
  `B` there, or the runner starting next to the objective wins.

## Rules (`src/rules.js`)

```js
export default {
  name: "Data Heist", tagline: "Grab the data · bank it", controls: ["WASD move", "Space dash"],
  roundSeconds: 120,  // the round's length
  bots: 5,            // rivals (0–12)
  moves: { speed: 9 },   // how every runner moves (see Moves); player: {...} for yours only
  init(game) {},                 // once, when the page loads: HUD pieces that stay (game.ui.bar)
  setup(game) {},                // each round's start: spawn things, set actor.data, start timers
  start(game) {},                // the moment of GO
  update(game, dt) {},           // every step, 60 a second
  touch(actor, thing, game) {},  // an actor stands on a thing (every step while it does)
  enter(actor, zone, game) {}, leave(actor, zone, game) {},
  bump(hitter, hit, game) {},    // two actors collide; hitter is the one going harder into the other
  use(actor, game) {},           // E / click / J (the player), or a bot's goal says use
  dash(actor, game) {},          // an actor just dashed
  down(actor, by, game) {},      // hp hit 0; return false to stop the default (blown up, back in 2.5 s)
  bot(bot, game) { return { go: ... } },  // what a bot wants now (see Bots); asked ~5 times a second
  winner(game) {},               // who won when time runs out (default: the top score)
  endText(game, winner, won) { return { title, subtitle } },
}
```

`this` in these functions is the rules object, so `init` can keep things on it (`this.bar = ...`).

## The game

Every function above gets `game`:

- `game.player`, `game.bots`, `game.actors` (player first); `game.ranked()` the ones on the board.
- `game.phase` (`"title"`, `"countdown"`, `"play"`, `"end"`), `game.time` (seconds into the round),
  `game.timeLeft`, `game.round`.
- `game.state`: an empty object each round, for the rules' own state.
- `game.spawn(kind, at, { value, data, radius })` → a thing on the floor, drawn as
  `arena.things[kind]`. `at` is anything with `x` and `z` (a spot, an actor, a zone).
  A thing has `kind`, `x`, `z`, `value`, `data`, `remove()`, `move(x, z)`.
- `game.things(kind)`: the things lying there. `game.zones(kind)`: the zones (see Arena).
- `game.spots(kind)`: the places the layout marks with `{ spot: kind }`. `game.randomSpot()`.
- `game.nearest(from, list, filter?)`, `game.dist(a, b)`, `game.pick(list)`, `game.random()`.
- `game.score(actor, n, why?)`: adds to the score with a floating number; `why` also goes to the
  feed. Changing `actor.score` by hand works too (no number floats).
- `game.hold(zone, dt, { rate: 1, contested: 0.5 })`: scores the zone's `holder` (see Zones):
  `rate` points a second alone, `contested` times that while rivals are in it too, as whole
  points that float up. Returns the holder (or `null`). Call it from `update`.
- `game.leader()`: the top scorer. `game.end(winner?)` ends the round now (`game.end(null)`: nobody won).
- `game.after(seconds, fn)`, `game.every(seconds, fn)`: on the game's clock, gone at the round's end.
- `game.shoot(from, at, { speed: 32, damage: 25, range: 26, knock: 8, color, onHit(target, shot) })`:
  a glowing shot from an actor towards `at` (an angle, or anything with `x`/`z`). It stops at walls,
  flies over cover, and hits the first actor: `onHit`, or by default `knock` and `damage`.
- `game.addBot({ name, color, hp, moves, data, at, ranked: false })`: a bot joining mid-round
  (enemies, waves), off the board with `ranked: false`; gone at the round's end.
- `game.say(...parts)`: a line in the feed; actors in it show as their names in their colours
  (`game.say(a, " stole from ", b)`). `game.toast(text)`, `game.banner(text, sub)`.
- `game.mark(target, { label, color })`: a marker on it, at the screen's edge when it's off screen;
  `.set({ label, hidden })`, `.remove()`. Zones with a `label` get one by themselves.
- `game.sound(name, { at, volume })`: plays `arena.sounds[name]` (or a kit sound of that name),
  quieter the further `at` is from the player.
- `game.words`: `arena.words`. `game.arena`: the arena object. `game.world`: the grid (below).
- `game.ui`, `game.fx`, `game.juice`, `game.audio`, `game.stage`: the kit's parts (end of this file).

## Actors

The player and every bot. Fields: `name`, `color`, `isPlayer`, `isBot`, `x`, `z`, `vx`, `vz`,
`facing` and `aim` (angles), `score`, `scoredAt` (`game.time` it last scored), `hp`, `maxHp`,
`alive`, `dashing`, `dashReady`, `stunT`, `safeT` (seconds of spawn protection left), `guardT`
(seconds it can't be dashed back after landing a dash: no tag-backs), `persona` (bots: `role`,
`skill`, `aggro` and `nerve` from 0 to 1, `greed` from 2 to 6), `data` (an empty object each
round, for the rules), `tag` (a short text over its head, such as `"◆ 3"` or `"IT"`), and the
moves below.

- `actor.knock(from, power)`: shoved away from `from` (sparks, a shake if it's you).
- `actor.stun(seconds)`: can't move or dash. `actor.damage(n, by)`: loses hp; at 0, `rules.down`.
- `actor.kill(by, respawnSeconds | false)`, `actor.respawn(at?)`, `actor.remove()` (bots from addBot).
- `actor.boost(field, factor, seconds)`: e.g. `boost("speed", 1.5, 4)`; back to normal after.

**Moves** (`rules.moves`, all actors; `rules.player`, yours; `rules.botMoves`, the bots'; or set
them on an actor at any time, with `actor.base` holding the round's start values):
`speed` 9, `accel` 12, `friction` 7, `dashSpeed` 28 (0: no dash), `dashTime` 0.16,
`dashCooldown` 1.2, `radius` 0.55, `maxHp` 100.

## Bots

`rules.bot(bot, game)` returns a goal; the kit finds the way (paths round walls, steering round
the others, getting unstuck) and plays it with the bot's skill and role. A goal is one of:

- `{ go: target, stop: 0.5 }`: go to an actor, a thing, a zone or any `{ x, z }`, until `stop` away.
  `circle: true` keeps moving round it once there (holding a zone). `dash: true` dashes in when
  close (`dashRange`, 6). `pace: 0.5` walks slower.
- `{ flee: target }`: run from it, out of its sight where it can.
- `{ wander: true }` (or nothing): roam the arena.
- Add `aim: target, use: true` to any of them: turns towards it with a human's aim and reaction,
  then calls `rules.use` once lined up and in sight (`lead: shotSpeed` aims ahead of a mover,
  `cone` the angle it fires within, 0.25). `use: "always"` uses every step.

Write `bot` as if each bot were alone: "go to the best node", "chase the carrier". The kit makes
six of them play it as a contest:

- **Room.** A bot that would be one too many pressing a place (other runners already there or on
  their way, and nearer) asks your `bot` again with that place hidden from `game.zones`,
  `game.things` and `game.nearest`: your own second choice (the next node, another gem). With none
  (one hill, one carrier) it waits at the edge for a gap. Runners scoring there don't count as a
  crowd, so a shared bank stays shared; the runner the others are after (a carrier) always goes
  as asked.
- **Scrums.** In a crowd where nobody scores for longer than its role stands, a bot steps out of
  that place for a few seconds and plays your goals elsewhere.
- **Roles** (`bot.persona.role`), one of each in turn: `hunter` (presses in where the others are,
  and rams a nearby leader when your goal doesn't send it after someone), `collector` (goes for
  what nobody else is), `defender` (holds a place longest), `opportunist` (waits at the edge of a
  scrum for its gap). Your `bot` can read the role too: `if (bot.persona.role === "defender")
  return { go: base, circle: true }`. The player's runner under `?watch` is `runner`, an all-rounder.
- **Catch-up.** A bot behind the leader runs up to 12% faster, a bot in the lead 7% slower. Your
  own runner is never changed.
- **No tag-backs.** A runner that lands a dash can't be dashed back for a second (`guardT`): what
  it won it gets a moment to use. Rules without `bump` still get one: a dash knocks the other aside.

## Arena (`src/arena.js`)

```js
export default {
  look: "neon", accent: 0xff2bd6, accent2: 0x19e6ff,  // a kit look, and its two neon colours
  layout: ["#####", "#P.B#", "#####"],   // the map from above, one character a 2-unit cell
  legend: { U: { zone: "uplink", radius: 3.2 }, D: { spot: "data" } },
  zones: { uplink: { color: 0x29ffa8, label: "Uplink", column: 4 } },
  things: { data: { shape: "gem", color: 0xffe14d, size: 1, mark: false } },
  walls: { height: 2.4, outer: 3.4, cover: 1.1 },
  player: { name: "You", color: 0x19e6ff },
  bots: { names: ["Kestrel", ...], colors: [0xff2bd6, ...] },
  words: { score: "Score", time: "Time", standings: "Standings", unit: "pts" },
  sounds: { pickup: "pickup", score: "coin", bank: "levelup" },
  music: "synthwave", weather: "rain", camera: { height: 24, tilt: 0.62 },
}
```

- **Layout**: rows of the same length. `#` wall (stops running, sight and shots), `=` cover (stops
  running, not sight or shots), `.` floor, `P` the player's start, `B` a bot's start (several:
  they spread out; `P` and `B` are taken, use other letters for your own). The kit adds a wall
  round the edge. Any other character is what `legend` says: `{ spot: kind }` marks a place
  (`game.spots(kind)`), `{ zone: kind, radius, label, color, ...anything }` makes a zone there,
  and the extra fields stay on it (`{ zone: "gate", order: 1 }` → `zone.order`).
- **Zones**: a glowing ring on the floor with a light column. A zone has `kind`, `x`, `z`, `radius`,
  `label`, `inside` (the actors in it now), `holder` (the one alone in it, or when it's contested
  the strongest presence there: in longest, then nearest the middle, never a stunned one; `null`
  when empty), `contested` (more than one inside), `owner` and `data` (yours to set),
  `setColor(c)` (none: back to its own), `fill(0..1)` (an arc round the ring, for progress),
  `pulse()`, `marker` (its label's marker, `marker.set({ hidden: true })`).
- **Things**: `shape` is `gem`, `cube`, `orb`, `coin`, `ring`, `crystal`, `shard` or `star`; they
  spin and bob over a glow. `mark: "Boost"` puts a marker on each one.
- **Sounds**: the game's moments to the kit's sounds. The kit plays `pickup`, `score`, `dash`, `bump`,
  `hit`, `hurt`, `explode`, `shoot`, `countdown`, `go`, `tick` (last 10 s), `win`, `lose`; your rules
  can play any name you add here. `false` silences one. Kit sounds: `shoot`, `laser`, `hit`, `hurt`,
  `explode`, `jump`, `land`, `pickup`, `coin`, `powerup`, `heal`, `magic`, `step`, `dash`, `click`,
  `select`, `error`, `alarm`, `win`, `lose`, `levelup`.
- **Looks**: `neon`, `dusk`, `day`, `frost`, `ember`, `void`, `meadow`, `toxic`; `fog` changes its
  haze. **Music**: `action`, `calm`, `spooky`, `heroic`, `chiptune`, `synthwave`, `ambient`.
  **Weather**: `rain`, `snow`, `embers`, `dust`, `fireflies`, or `null`.

## Recipes

Each is a whole `src/rules.js` (or the part to add), tested on the default arena and with
`node kit/sim.mjs`: all of them play as contests there.

**King of the hill.** One hill is live at a time and moves every 20 s; its holder scores, slower
while it's contested. Arena: a few `H` round the map, `legend: { H: { zone: "hill", radius: 4 } }`,
`zones: { hill: { color: 0xffe14d, idle: 0x2a2450, label: "Hill" } }`.

```js
setup(game) { moveHill(game); game.every(20, () => moveHill(game)) },
update(game, dt) {
  const hill = game.state.hill
  const holder = game.hold(hill, dt) // a point a second alone, half that while contested
  if (holder !== hill.owner) { hill.owner = holder; hill.setColor(holder?.color ?? game.arena.zones.hill.color); if (holder) game.say(holder, " holds the hill") }
},
bump(hitter, hit) { if (hitter.dashing) { hit.knock(hitter, 18); hit.stun(0.4) } },
bot(bot, game) {
  const hill = game.state.hill, king = hill.holder
  if (king && king !== bot && bot.dashReady && game.dist(bot, king) < 7) return { go: king, stop: 0, dash: true }
  return { go: hill, stop: 1.5, circle: true }
},
// below the rules object:
function moveHill(game) {
  const hills = game.zones("hill"), old = game.state.hill
  const hill = game.pick(hills.filter((z) => z !== old))
  game.state.hill = hill
  for (const z of hills) { z.owner = null; z.setColor(z === hill ? undefined : game.arena.zones.hill.idle); z.marker?.set({ hidden: z !== hill }) }
  if (old) game.toast("The hill moved")
}
```

**Capture points.** Arena: three zones, `X: { zone: "node", label: "Node X" }` and so on.

```js
update(game, dt) {
  for (const z of game.zones("node")) {
    const taker = z.holder // alone, or the strongest presence when contested
    if (taker && taker !== z.owner) {
      if (taker !== z.data.taker) { z.data.taker = taker; z.data.p = 0 }
      z.data.p += dt / (z.contested ? 4 : 1.5) // 1.5 s alone takes it; contested, slower
      if (z.data.p >= 1) { z.owner = taker; z.data.p = 0; z.setColor(taker.color); z.pulse(); game.say(taker, ` took ${z.label}`) }
    } else if (!taker) z.data.p = Math.max(0, (z.data.p ?? 0) - dt / 4)
    z.fill(z.data.p ?? 0)
    if (z.owner) z.owner.score += dt // a point a second for each node held
  }
},
bump(hitter, hit) { if (hitter.dashing) { hit.knock(hitter, 22); hit.stun(0.7) } },
bot(bot, game) {
  const node = game.nearest(bot, game.zones("node"), (z) => z.owner !== bot) // the kit spreads bots over the nodes
  if (!node) return { go: game.nearest(bot, game.zones("node")), stop: 1, circle: true } // all mine: guard one
  const rival = node.holder !== bot && node.holder
  if (rival && bot.dashReady && game.dist(bot, rival) < 6) return { go: rival, stop: 0, dash: true }
  return { go: node, stop: 1.5, circle: true }
},
```

**Carry to the relay.** One core; carry it to the lit relay and stand in it to deliver (slower
while contested, never frozen); dash into the carrier to steal it, which scores too. Arena: three
`relay` zones (`W: { zone: "relay", radius: 3.2, label: "West" }`…), `C: { spot: "core" }`,
`zones: { relay: { color: 0xc7ff46, idle: 0x392348 } }`, `things: { core: { shape: "crystal", color: 0xffc247, mark: "Core" } }`.

```js
setup(game) { spawnCore(game); light(game, game.pick(game.zones("relay"))) },
touch(actor, thing, game) {
  if (thing.kind !== "core" || game.state.carrier) return
  thing.remove(); game.state.carrier = actor; actor.tag = "◆ CORE"; game.say(actor, " has the core")
},
update(game, dt) {
  const c = game.state.carrier, relay = game.state.relay
  if (!c || !relay.inside.includes(c)) { relay.data.p = Math.max(0, (relay.data.p ?? 0) - dt); relay.fill(relay.data.p); return }
  relay.data.p = (relay.data.p ?? 0) + dt / (relay.contested ? 2.5 : 1) // 1 s alone; contested, slower, never frozen
  relay.fill(relay.data.p)
  if (relay.data.p < 1) return
  game.score(c, 10, "delivered the core")
  c.tag = ""; game.state.carrier = null; relay.data.p = 0
  spawnCore(game)
  light(game, game.pick(game.zones("relay").filter((z) => z !== relay)))
},
bump(hitter, hit, game) {
  if (!hitter.dashing) return
  hit.knock(hitter, 16)
  if (game.state.carrier !== hit) return
  game.state.carrier = hitter; hit.tag = ""; hitter.tag = "◆ CORE"; hit.stun(0.6) // the kit keeps it from being stolen straight back
  game.score(hitter, 2, `stole the core from ${hit.name}`) // pressure pays
},
bot(bot, game) {
  const c = game.state.carrier, relay = game.state.relay
  if (c === bot) return { go: relay, stop: 0.8 }
  if (c) return bot.persona.role === "defender" ? { go: relay, stop: 1, circle: true } : { go: c, stop: 0, dash: true } // the kit keeps the crowd off
  return { go: game.things("core")[0], stop: 0 }
},
// below the rules object:
function spawnCore(game) { game.spawn("core", game.spots("core")[0]) }
function light(game, relay) {
  game.state.relay = relay
  for (const z of game.zones("relay")) { z.setColor(z === relay ? game.arena.zones.relay.color : game.arena.zones.relay.idle); z.marker?.set({ hidden: z !== relay }) }
}
```

**Tag.** Everyone but "it" scores a point a second; "it" tags by running into someone, and takes
up to 5 of their points.

```js
setup(game) { tagIt(game, game.pick(game.bots)) },
update(game, dt) { for (const a of game.ranked()) if (a !== game.state.it) a.score += dt },
bump(hitter, hit, game) {
  if (hitter !== game.state.it || game.time < game.state.since + 1) return
  const took = Math.min(5, Math.floor(hit.score)) // a tag takes up to 5 points off the tagged
  hit.score -= took; hitter.score += took
  tagIt(game, hit); hit.stun(1); hitter.knock(hit, 10)
},
bot(bot, game) {
  const it = game.state.it
  // "It" hunts the leaders it can reach; the rest keep away from it.
  if (bot === it) return { go: game.nearest(bot, game.ranked(), (a) => a.score >= game.leader().score - 8) ?? game.nearest(bot, game.actors), stop: 0, dash: true }
  return game.dist(bot, it) < 9 ? { flee: it } : { wander: true }
},
// below the rules object:
function tagIt(game, actor) {
  const old = game.state.it
  if (old) { old.tag = ""; old.speed = old.base.speed }
  game.state.it = actor; game.state.since = game.time
  actor.tag = "IT"; actor.speed = actor.base.speed * 1.15
  game.say(actor, " is it")
}
```

**Waves (survive).** `bots: 0`; drones come in growing waves; dash through them.

```js
bots: 0, // no rivals: only the drones
init(game) { this.shield = game.ui.bar("Shield", { color: 0x19e6ff, max: 100 }) },
setup(game) { game.state.wave = 0; nextWave(game); game.every(20, () => nextWave(game)) },
update(game) { this.shield.set(game.player.hp) },
bot(bot, game) {
  // The drones run at you; your own runner (under ?watch) dashes through the nearest one.
  if (bot.isPlayer) return { go: game.nearest(bot, game.actors, (a) => a.data.drone) ?? { x: 0, z: 0 }, stop: 0, dash: true }
  return { go: game.player, stop: 0 }
},
bump(hitter, hit, game) {
  const drone = [hitter, hit].find((a) => a.data.drone), you = [hitter, hit].find((a) => a.isPlayer)
  if (!drone || !you) return
  if (you.dashing) drone.damage(100, you)
  else { you.damage(15, drone); you.knock(drone, 12) }
},
down(actor, by, game) {
  if (actor.isPlayer) { game.end(null); return false } // nobody won: you lost
  game.score(game.player, 10); actor.kill(by, false); actor.remove(); return false
},
winner(game) { return game.player }, // still up when time ran out
endText(game, winner, won) { return { title: won ? "You survived" : "Signal lost", subtitle: `Wave ${game.state.wave}` } },
// below the rules object:
function nextWave(game) {
  game.state.wave++
  game.banner(`Wave ${game.state.wave}`)
  for (let i = 0; i < 2 + game.state.wave * 2; i++)
    game.addBot({ name: "Drone", color: 0xff3b3b, ranked: false, hp: 1, data: { drone: true },
      moves: { speed: 5 + game.state.wave * 0.6, dashSpeed: 0 }, at: game.pick(game.spots("bot")) })
}
```

**A blaster.** E or a click fires where the mouse points; bots shoot rivals they can see. A
take-down scores 5, more for a rich target.

```js
use(actor, game) {
  if (game.time < (actor.data.reload ?? 0)) return
  actor.data.reload = game.time + 0.3
  game.shoot(actor, actor.aim, { speed: 34, damage: 34, range: 24 })
},
down(actor, by, game) { if (by) game.score(by, 5 + Math.floor(actor.score / 10)) }, // a bounty on the rich; then the default: blown up, back in 2.5 s
bot(bot, game) {
  const foe = game.nearest(bot, game.actors, (a) => game.dist(bot, a) < 16 && game.world.sight(bot, a))
  if (foe) return { go: foe, stop: 8, circle: true, aim: foe, use: true, lead: 34 }
  // Nobody in sight: hunters go after the leader, the rest roam (or the game's own goals).
  const lead = game.leader()
  return bot.persona.role === "hunter" && lead !== bot ? { go: lead, stop: 10 } : { wander: true }
},
```

**A race.** Arena: gates `1`–`4` round the map, `legend: { 1: { zone: "gate", order: 1, radius: 2.5, label: "1" }, ... }`.
A runner tucked in behind another runs faster (a slipstream), and a dash shoves a rival off the line.

```js
setup(game) { for (const a of game.actors) { a.data.next = 1; a.data.lap = 0 } },
update(game) {
  for (const a of game.actors) {
    const front = game.nearest(a, game.actors, (o) => game.dist(a, o) < 5 && Math.cos(Math.atan2(o.z - a.z, o.x - a.x) - a.facing) > 0.7)
    a.speed = a.base.speed * (front ? 1.2 : 1)
  }
},
enter(actor, zone, game) {
  if (zone.kind !== "gate" || zone.order !== actor.data.next) return
  const gates = game.zones("gate").length
  actor.data.next = (zone.order % gates) + 1
  game.score(actor, 1)
  if (zone.order === gates) { actor.data.lap++; game.say(actor, ` finished lap ${actor.data.lap}`); if (actor.data.lap === 5) game.end(actor) }
  actor.tag = `Lap ${actor.data.lap + 1}`
},
bump(hitter, hit) { if (hitter.dashing) { hit.knock(hitter, 20); hit.stun(0.8) } },
bot(bot, game) {
  const gate = game.zones("gate").find((z) => z.order === bot.data.next)
  const ahead = game.nearest(bot, game.actors, (a) => a.score >= bot.score && game.dist(bot, a) < 5)
  if (ahead && bot.dashReady && bot.persona.aggro > 0.4) return { go: ahead, stop: 0, dash: true }
  return { go: gate, stop: 0.5, dash: true, dashRange: 12 }
},
```

**Power-ups.** Arena: `things: { boost: { shape: "star", color: 0x29ffa8, mark: "Boost" } }`.

```js
setup(game) { game.every(8, () => game.spawn("boost", game.randomSpot())) },
touch(actor, thing, game) {
  if (thing.kind !== "boost") return
  thing.remove()
  actor.boost("speed", 1.5, 4)
  game.sound("powerup", { at: actor })
  if (actor.isPlayer) game.toast("Overdrive!")
},
```

## The world (`game.world`)

`world.sight(a, b)` (walls block it), `world.clear(a, b, radius)` (a straight walk),
`world.path(a, b)` → waypoints or null, `world.solid(x, z)`, `world.circleFree(x, z, r)`,
`world.width`, `world.height` (the arena is centred on 0, 0; x along a row, z down the rows).

## The kit's parts

For effects beyond the defaults:

- `game.fx.burst(name, { x, y, z }, { color, count })`: `explosion`, `hit`, `sparks`, `smoke`,
  `magic`, `heal`, `pickup`, `confetti`, `dust`, `portal`, `lightning`.
- `game.juice.shake(0..1)`, `.hitstop(seconds)`, `.slowmo(0.3, seconds)`, `.punch(object, 1.3)`,
  `.float(text, { x, y, z }, { color })`, `.flash(color, amount)`.
- `game.ui.bar(label, { color, max })` → `.set(v)`; `game.ui.counter(label)` → `.set(n)`;
  `game.ui.toast(text)`, `game.ui.banner(text, { sub })`, `game.ui.prompt(text)` (`null` hides it).
- `game.audio.play(sound, { volume, pitch })`, `game.audio.music(mood)`, `game.audio.intensity = 0..1`.
- `game.stage.post.bloom`, `.vignette`, `.saturation`; `game.stage.post.flash(color, amount)`.
- `game.THREE` and `game.stage.scene` for meshes of your own. Add no lights while it runs (every
  shader recompiles: a freeze of up to a second); glow comes from colours brighter than 1.
