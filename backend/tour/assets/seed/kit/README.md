# The kit

A box of finished parts for a neon arena game seen from above, you against bots that play like
rivals. It holds detailed worlds to play in (settings), robots and machines to play as (actors),
guns, abilities, pickups, bots that fight and chase whatever you tell them to, a HUD, sound and
effects. It is not a game: **you compose the game from the parts, and write what's new.**

**You change two files. The kit runs them; leave `kit/` and `src/main.js` as they are.**

- `src/game.js` (the Rules builder): what the game is. The objective and its places, weapons and
  abilities on offer, pickups, scoring, what the bots want, how a round ends, and any mechanic of
  your own.
- `src/world.js` (the World builder): where it's played and how it looks. The setting and its
  params, who plays as which actor, colours, the title's and HUD's words, sounds, music, and any
  props or effects of your own.

Both are plain objects (`export default { ... }`). Every field is optional: a missing one keeps the
kit's default. An error in either shows in red at the bottom of the page. `?play` skips the title;
`?seed=3` makes a round repeatable. In the browser console, `game` is the running game.

The starting page is a **greybox**: a grey floor, white boxes, capsules, "Your game goes here".
It is a placeholder, so your first version should look nothing like it.

## Make it yours

1. **Pick the place** in `src/world.js`: a `setting` (below) and its `params`, a `hero` and
   `rivals` actor, the player's and bots' names and colours. This alone changes the whole look.
2. **Pick the play** in `src/game.js`: an objective (the recipes below), its places (`zones`
   on the setting's spots), `weapons`, `abilities` and `pickups` on offer, or none of them.
3. **Write the twist**: the one rule nobody else's game has. A hook (`touch`, `bump`, `down`,
   `update`, `hit`), a thing you spawn, a timer, a new weapon or ability (`fire`, `use`), a mesh of
   your own (`world.js` `build`). The kit is the floor, not the ceiling.
4. **Say it**: `name`, `tagline` and `how` in `src/game.js`; `words`, `title` and `sounds` in
   `src/world.js`, so the title, HUD and end screen speak your game.
5. **Check it**: `node kit/sim.mjs` until it prints "✓ plays as a contest", and look at
   `?watch&seed=1&t=50`.

`kit/samples/` holds whole games, each a `game.js` and a `world.js` exactly as `src/` would have
them: Night Haul (`heist`, streets), Sky Crown (`crown`, rooftops), Overclock (`overclock`, vault),
Bounty Run (`bounty`), Last Light (`waves`), Gate Run (`race`). Copy one into `src/` to start
from it, or read them for how a mechanic is written. `node kit/sim.mjs --game kit/samples/crown/game.js --world kit/samples/crown/world.js` plays one.

## The world (`src/world.js`)

```js
export default {
  setting: "streets",            // greybox, streets, rooftops, vault, docks, wasteland
  params: { size: "medium", density: 0.6 },  // the setting's knobs (below)
  map: 1,                        // which of the setting's layouts: another number, another map
  hero: "runner",                // your actor; rivals: "runner" or ["mech", "drone"] (bots take them in turn)
  rivals: "runner",
  player: { name: "You", color: 0x19e6ff },
  bots: { names: ["Kestrel", ...], colors: [0xff2bd6, ...] },
  accent: 0xff2bd6, accent2: 0x19e6ff,   // the setting's two neon colours, changed (HUD and title follow)
  zones: { hill: { color: 0xffd84d, idle: 0x241a3a } },    // how the game's places look
  things: { data: { shape: "shard", color: 0x29ffa8, size: 0.8 } },  // how the game's things look
  words: { score: "Banked", time: "Shift ends", standings: "Ledger", unit: "shards", weapon: "Gun", ability: "Chrome" },
  title: { kicker: "Sector 9 // live", button: "Jack in" },  // the title screen's small words
  sounds: { pickup: "pickup", score: "coin" },  // the game's moments → the kit's sounds; false silences one
  music: "synthwave",            // action, calm, spooky, heroic, chiptune, synthwave, ambient, or null
  camera: { height: 26, tilt: 0.62 },  // how high above the player, how far behind per unit of height
  build({ THREE, scene, group, layout, look, game }) { /* your own meshes */ return { update(dt, time) {} } },
}
```

**Settings** (`kit/settings/`), each a complete, detailed world with its own sky and weather:

| setting | what it is | params beyond `size` (small, medium, large) |
| --- | --- | --- |
| `greybox` | the plain placeholder: grey floor, white boxes | `density` |
| `streets` | rainy night city blocks: towers with lit windows, signs, cars, stalls | `density`, `height` |
| `rooftops` | platforms and bridges over a glowing abyss, billboards, wind | see the file's header |
| `vault` | a server hall: rack rows, cable trenches, a holo floor, low light | see the file's header |
| `docks` | a flooded harbour: water, containers, cranes, fog | see the file's header |
| `wasteland` | synthwave dusk: sand, ruins, a sun disc, heat haze | see the file's header |

Every setting has the same kinds of **spots**, so any game plays anywhere: `player` (1), `bot`
(6+, round the edge), `point` (4–6 objective places with open ground round them, spread out),
`item` (12–24 loose spots over the floor), `pickup` (6–10), `center` (1). Some add their own
(vault: `terminal`). `game.spots("item")` lists them.

**Actors** (`kit/actors/`): `capsule` (the placeholder), `runner` (NIGHTHAUL's street runner), and
the others the folder holds (hover-bike, mech, spider drone). Each animates its own run, dash,
hit, stun, camo and shield, and turns its gun to aim.

`build` is for what the kit doesn't have: a mesh of your own, an effect, a sky. Use `game.THREE`
or the `THREE` it gets; add meshes to `group`; return `update` to animate. Add no lights (every
shader recompiles: a freeze); glow comes from colours brighter than 1 (`color.multiplyScalar(3)`
with `toneMapped: false`).

## The game (`src/game.js`)

```js
export default {
  name: "Night Haul", tagline: "Grab the data · bank it", controls: ["WASD move", "Mouse aim & fire", "Space dash", "Q ability"],
  how: [["Grab", "Run over data shards"], ["Bank", "Hold the lit uplink"]],  // the title's how-to lines
  roundSeconds: 120,       // the round's length
  bots: 5,                 // rivals (0–12)
  moves: { speed: 9 },     // how every runner moves (see Moves); player: {...} yours, botMoves: {...} theirs
  weapons: ["smg", "scatter", "rail"],   // none: no guns. The title offers them; bots carry them all
  abilities: ["camo", "shield", "emp"],  // none: no abilities
  pickups: ["health"],     // health, speed, power, armor: on the setting's pickup spots, back after a while
  regen: true,             // health comes back after 4 s without a hit ({ delay, rate }, or false)
  respawn: 3,              // seconds before the downed come back (false: they stay down)
  zones: { uplink: { on: "point", count: 3, radius: 3.4, label: "Uplink" } },  // the game's places
  things: { data: { shape: "shard" } },  // things the game spawns (looks: world.js things)
  init(game) {},                 // once, when the page loads: HUD pieces that stay (game.ui.bar)
  setup(game) {},                // each round's start: spawn things, set actor.data, start timers
  start(game) {},                // the moment of GO
  update(game, dt) {},           // every step, 60 a second
  touch(actor, thing, game) {},  // an actor stands on a thing (every step while it does)
  enter(actor, zone, game) {}, leave(actor, zone, game) {},
  bump(hitter, hit, game) {},    // two actors collide; hitter is the one going harder into the other
  hit(target, by, damage, game) {},  // about to take damage: return a number to change it, false to call it off
  down(actor, by, game) {},      // hp hit 0; return false to stop the default (down, back after `respawn`)
  ability(actor, key, game) {},  // an actor just used its ability
  use(actor, game) {},           // E (the player), or a bot's goal says use
  dash(actor, game) {},          // an actor just dashed
  bot(bot, game) { return { go: ... } },  // what a bot wants now (see Bots); asked ~5 times a second
  winner(game) {},               // who won when time runs out (default: the top score)
  endText(game, winner, won) { return { title, subtitle } },
}
```

`this` in these functions is the game object, so `init` can keep things on it (`this.bar = ...`).

**Places** (`zones`): each kind sits on a kind of the setting's spots (`on: "point"`, the default),
`count` of them, or on points of your own (`at: [{ x, z }]`). Extra fields stay on the zone
(`{ on: "point", reward: 5 }` → `zone.reward`). The setting draws them in its own style.

**Weapons** (after NIGHTHAUL's): `smg` (Wasp: relentless, mid range), `scatter` (Mauler: eight
pellets, brutal up close), `rail` (Longbow: instant, heavy, slow). Your own, or one changed:
`weapons: { smg: { damage: 12 }, flak: { name: "Flak", desc: "…", cooldown: 0.5, pellets: 4, damage: 14, speed: 40, spread: 0.2, range: 16 } }`,
or a gun that does something else: `{ name: "Hook", cooldown: 2, fire(actor, game, aim) { ... } }`.
Fields: `cooldown` (s), `pellets`, `damage`, `speed` (0 with `hitscan: true`), `spread` (radians),
`range`, `knock`, `color`, `sound`, `ideal` (the range bots fight it at).

**Abilities**: `camo` (Ghostskin: vanish, run faster, heal; firing or a hit breaks it), `shield`
(Aegis: rounds bounce back off it), `emp` (Pulse: knocks, stuns and slows everyone near, wipes
their rounds). Your own: `abilities: { blink: { name: "Blink", desc: "…", duration: 0, cooldown: 6, use(actor, game) { ... } } }`.
On an actor: `actor.weapon`, `actor.ability` (keys), `actor.abilT` (seconds running), `actor.abilCd`,
`actor.camo`, `actor.shielded`, `actor.damageK` (damage multiplier).

The person picks a weapon and an ability on the title screen; the bots carry all of them in turn.
Controls: WASD move, the mouse aims and its left button fires (J fires where you face, at the
rival you face), Space dashes, Q or the right button uses the ability, E is `use`.

## The `game`

Every function above gets `game`:

- `game.player`, `game.bots`, `game.actors` (player first); `game.ranked()` the ones on the board.
- `game.phase` (`"title"`, `"countdown"`, `"play"`, `"end"`), `game.time`, `game.timeLeft`, `game.round`.
- `game.state`: an empty object each round, for your own state.
- `game.spawn(kind, at, { value, data, radius })` → a thing on the floor, drawn as `world.things[kind]`.
  `at` is anything with `x` and `z`. A thing has `kind`, `x`, `z`, `value`, `data`, `remove()`, `move(x, z)`.
- `game.things(kind)`, `game.zones(kind)`, `game.spots(kind)`, `game.randomSpot()`.
- `game.nearest(from, list, filter?)`, `game.dist(a, b)`, `game.pick(list)`, `game.random()`.
- `game.score(actor, n, why?)`: adds with a floating number; `why` also goes to the feed.
- `game.hold(zone, dt, { rate: 1, contested: 0.5 })`: scores the zone's `holder`, slower while
  rivals are in it too. Call it from `update`. Returns the holder (or `null`).
- `game.leader()`, `game.end(winner?)` (`game.end(null)`: nobody won).
- `game.after(seconds, fn)`, `game.every(seconds, fn)`: on the game's clock, gone at the round's end.
- `game.shoot(from, at, { speed, damage, range, knock, color, onHit(target, shot) })`: one round
  from an actor towards `at` (an angle or a point); `game.clearShots(filter?)` wipes rounds in flight.
- `game.addBot({ name, actor, color, hp, moves, data, at, weapon, ability, team, scale, ranked: false })`:
  a bot joining mid-round (waves, a boss), off the board with `ranked: false`; `actor: "drone"`
  picks its model; `weapon: null` leaves it unarmed. Gone at the round's end.
- `game.say(...parts)`: a line in the feed, actors as their names in their colours.
  `game.toast(text, { color })`, `game.banner(text, sub)`.
- `game.mark(target, { label, color })`: a marker on it, at the screen's edge when it's off screen.
- `game.sound(name, { at, volume })`: `world.sounds[name]` or a kit sound of that name.
- `game.words`, `game.arena`, `game.world` (below), `game.combat` (weapons, abilities, the loadout).
- `game.fx3d`, `game.fx`, `game.juice`, `game.ui`, `game.audio`, `game.stage`, `game.THREE`: the
  kit's parts (end of this file).

## Actors

The player and every bot. Fields: `name`, `color`, `isPlayer`, `isBot`, `x`, `z`, `vx`, `vz`,
`facing` and `aim` (angles), `score`, `hp`, `maxHp`, `alive`, `dashing`, `dashReady`, `stunT`,
`safeT` (spawn protection left), `persona` (bots: `role`, `skill`, `aggro`, `nerve` 0..1, `greed`
2..6), `data` (an empty object each round, yours), `tag` (a short text over its head, `"◆ 3"`),
`team` (bots from addBot), and the combat fields above.

- `actor.knock(from, power)`, `actor.stun(seconds)`, `actor.damage(n, by)`,
  `actor.kill(by, respawnSeconds | false)`, `actor.respawn(at?)`, `actor.remove()`.
- `actor.boost(field, factor, seconds)`: e.g. `boost("speed", 1.5, 4)`.

**Moves** (`moves`, all; `player`, yours; `botMoves`, theirs; or set on an actor, with
`actor.base` the round's start values): `speed` 9, `accel` 12, `friction` 7, `dashSpeed` 28 (0:
no dash), `dashTime` 0.16, `dashCooldown` 1.2, `radius` 0.55, `maxHp` 100.

## Bots

`bot(bot, game)` returns a goal; the kit finds the way, steers round the others, gets unstuck,
and plays it with the bot's skill and role. With guns in the game, **every bot also fights on its
way**: it shoots rivals it can see, keeps its gun's range, and uses its ability when it pays.

- `{ go: target, stop: 0.5 }`: go to an actor, a thing, a zone or any `{ x, z }`. `circle: true`
  keeps moving round it there. `dash: true` dashes in when close (`dashRange`, 6). `pace: 0.5` walks slower.
- `{ hunt: rival }`: go after it and fight it at the gun's best range.
- `{ flee: target }`: run from it, out of its sight where it can.
- `{ wander: true }` (or nothing): roam.
- `fight: false` on any goal: don't shoot (a carrier running home); `fight: rival`: shoot that one first.
- `crowd: false` on any goal: go even when others are there already (a race's gate); without it
  a bot that would be one too many at a place waits its turn or takes your second choice.
- `aim: target, use: true`: turn to it and call `use` once lined up (`use: "always"` every step).

Write `bot` as if each bot were alone. The kit makes six of them play it as a contest: a bot
that would be one too many pressing a place asks your `bot` again with that place hidden (your
second choice); bots stuck in a scrum where nobody scores step out; roles (`hunter`, `collector`,
`defender`, `opportunist`) play the same goal their own way and fight their own way (hunters go
after the leader, opportunists the wounded); a bot behind the leader runs up to 12% faster.

## Watching a round

For a viewer that can only look at a page (a screenshot and the title):

- `?watch&seed=1`: the round starts at once and the player is played by the bot brain, so a
  round shows the objective played. Nothing waits for input; nothing animates in the HUD.
- `&t=40`: fast-forwards 40 seconds first (about 0.3 s for 100 s); the first frame is drawn
  before the page's `load`. `t=200` shows the end screen.
- The title says where the round is: `play 0:42 · Juno-9 12 · You 9 · …`, at the end
  `end · Juno-9 wins · …`. An error comes first: `error: rules.update threw: …`, or
  `error: src/game.js:12: Unexpected token`. A title of `loading` means the page hadn't started.

## Check it plays as a contest

`node kit/sim.mjs` plays 20 whole rounds of `src/game.js` in `src/world.js` in node, nothing
drawn, in a few seconds, seeded as `?watch&seed=1` to `seed=20` are; guns, abilities and the
setting's walls play as they do on the page.

```
$ node kit/sim.mjs
Night Haul (Streets): 20 rounds, 6 runners, seeds 1–20
…
✓ plays as a contest
```

A contest: most runners score (4 of 6 in most rounds, never 5 on 0), the lead changes hands (2+
times a round), someone scores every few seconds. It says what fell short. `--seed 7` plays one
round with the scores every 20 s, `--trace 2` prints what each runner goes for (and shoots at),
`--seeds 50` plays more, `--json` gives it all as data, `--game`/`--world` take other files.

When it isn't a contest yet:

- **Nobody scores while it's contested**: score the zone's `holder` (`game.hold`). A contested
  place should pay out slower, never freeze.
- **Points come in big lumps**: score in small steps, so the lead can change.
- **One runner snowballs**: make pressure pay (a takedown scores, the rich carry a bounty), or
  move the objective.
- **Guns decide it all**: take-downs that pay too much drown the objective; pay 1–2 for a
  takedown and more for the objective.

## Recipes

Each is the part of `src/game.js` (and the `src/world.js` lines) that makes the game; the whole
game is in `kit/samples/<name>/`. All play as contests in the sim.

**Heist with guns** (`heist`: streets, runners). Shards on `item` spots; carry them; hold the lit
uplink to bank them one at a time; get downed and your haul spills.

```js
weapons: ["smg", "scatter", "rail"], abilities: ["camo", "shield", "emp"], pickups: ["health"],
zones: { uplink: { on: "point", radius: 3.4, label: "Uplink" } },
setup(game) {
  for (const spot of game.spots("item")) game.spawn("data", spot)
  for (const a of game.actors) a.data.carry = 0
  light(game, game.pick(game.zones("uplink")))
  game.every(25, () => light(game, game.pick(game.zones("uplink").filter((z) => z !== game.state.uplink))))
},
touch(actor, thing, game) { if (thing.kind === "data") { thing.remove(); actor.data.carry++ } },
update(game, dt) {
  const up = game.state.uplink, h = up.holder
  if (h?.data.carry && (h.data.bankT = (h.data.bankT ?? 0) + dt / (up.contested ? 2 : 1)) >= 0.3) { h.data.bankT = 0; h.data.carry--; game.score(h, 1) }
  for (const a of game.actors) a.tag = a.data.carry ? `◆ ${a.data.carry}` : ""
},
down(actor, by, game) {  // the haul spills where they fell
  for (let i = 0; i < actor.data.carry; i++) game.spawn("data", { x: actor.x + Math.cos(i) * 1.5, z: actor.z + Math.sin(i) * 1.5 })
  actor.data.carry = 0
  if (by && by !== actor) game.score(by, 1)
},
bot(bot, game) {
  if (bot.data.carry >= bot.persona.greed + 2) return { go: game.state.uplink, stop: 1.5, circle: true }
  const rich = game.nearest(bot, game.actors, (a) => a.data.carry >= 6)
  if (rich && bot.persona.role === "hunter") return { hunt: rich }
  const shard = game.nearest(bot, game.things("data"))
  return shard ? { go: shard, stop: 0 } : { wander: true }
},
// below: function light(game, up) { game.state.uplink = up; for (const z of game.zones("uplink")) { z.setColor(z === up ? 0xffb000 : 0x3a2a12); z.marker?.set({ hidden: z !== up }) } }
```

**King of the hill with rams** (`crown`: rooftops, no guns). One pad lit at a time, moving every
18 s; its holder scores; a dash into the king knocks them off and pays.

```js
abilities: ["shield", "emp"], moves: { speed: 12, accel: 8, friction: 3.5, dashSpeed: 36, dashCooldown: 1.4 },
zones: { crown: { on: "point", radius: 3.8, label: "Crown" } },
setup(game) { move(game); game.every(18, () => move(game)) },
update(game, dt) { const king = game.hold(game.state.pad, dt, { rate: 1.5 }); for (const a of game.actors) a.tag = a === king ? "♛" : "" },
bump(hitter, hit, game) {
  if (!hitter.dashing) return
  if (hit.shielded) { hitter.knock(hit, 22); return }  // a shield shrugs off a ram
  hit.knock(hitter, 30); hit.stun(0.6)
  if (hit === game.state.pad.holder) game.score(hitter, 2, "dethroned the king")
},
bot(bot, game) {
  const king = game.state.pad.holder
  if (king && king !== bot && bot.dashReady && game.dist(bot, king) < 8) return { go: king, stop: 0, dash: true, dashRange: 8 }
  return { go: game.state.pad, stop: 1.6, circle: true }
},
// below: function move(game) { const pads = game.zones("crown"); game.state.pad = game.pick(pads.filter((z) => z !== game.state.pad)); for (const z of pads) z.marker?.set({ hidden: z !== game.state.pad }) }
```

**Capture points with guns** (`overclock`: vault, mechs). Three cores; stand in one alone to take
it; each core you own pays a point every 2 s; a takedown pays 2, the leader's 4.

```js
weapons: ["scatter", "rail"], abilities: ["shield", "emp"], pickups: ["health", "armor"],
moves: { speed: 7.5, radius: 0.75, maxHp: 150 },
zones: { core: { on: "point", count: 3, radius: 3.4, label: "Core" } },
update(game, dt) {
  for (const z of game.zones("core")) {
    const taker = z.holder
    if (taker && taker !== z.owner) {
      if (taker !== z.data.taker) { z.data.taker = taker; z.data.p = 0 }
      z.data.p += dt / (z.contested ? 4 : 1.6)
      if (z.data.p >= 1) { z.owner = taker; z.data.p = 0; z.setColor(taker.color); game.say(taker, ` took ${z.label}`) }
    }
    z.fill(z.data.p ?? 0)
    if (z.owner && (z.data.pay = (z.data.pay ?? 0) + dt) >= 2) { z.data.pay -= 2; game.score(z.owner, 1) }
  }
},
down(actor, by, game) { if (by && by !== actor) game.score(by, actor === game.leader() ? 4 : 2) },
bot(bot, game) {
  const core = game.nearest(bot, game.zones("core"), (z) => z.owner !== bot)  // the kit spreads bots over them
  if (!core) return { go: game.nearest(bot, game.zones("core")), stop: 1.5, circle: true }
  return { go: core, stop: 1.5, circle: true, fight: core.holder !== bot ? core.holder ?? true : true }
},
```

**Deathmatch with bounties** (`bounty`: any setting). A takedown pays 1, plus the victim's streak;
the leader pays 3.

```js
weapons: ["smg", "scatter", "rail"], abilities: ["camo", "shield", "emp"], pickups: ["health", "power"],
down(actor, by, game) {
  const streak = actor.data.streak ?? 0
  actor.data.streak = 0
  if (!by || by === actor) return
  by.data.streak = (by.data.streak ?? 0) + 1
  game.score(by, actor === game.leader() ? 3 : 1 + streak)
},
bot(bot, game) {
  const lead = game.leader()
  if (lead && lead !== bot && bot.persona.role === "hunter") return { hunt: lead }
  return { hunt: game.nearest(bot, game.actors) }
},
```

**Waves** (`waves`: you alone against growing drone waves). `bots: 0`, `respawn: false`.

```js
bots: 0, respawn: false, weapons: ["smg", "scatter"], abilities: ["emp"],
setup(game) { game.state.wave = 0; wave(game); game.every(20, () => wave(game)) },
update(game) { if (!game.player.alive) game.end(null) },
bump(hitter, hit, game) { const d = [hitter, hit].find((a) => a.data.drone); if (d && (hitter.isPlayer || hit.isPlayer)) game.player.damage(12, d) },
down(actor, by, game) { if (!actor.data.drone) return; game.score(game.player, 1); actor.kill(by, false); actor.remove(); return false },
bot(bot, game) { return bot.isPlayer ? { hunt: game.nearest(bot, game.actors, (a) => a.data.drone) } : { go: game.player, stop: 0, fight: false } },
winner(game) { return game.player.alive ? game.player : null },
// below: function wave(game) { game.state.wave++; game.banner(`Wave ${game.state.wave}`)
//   for (let i = 0; i < 2 + game.state.wave * 2; i++) game.addBot({ name: "Drone", actor: "drone", ranked: false, hp: 20, weapon: null, data: { drone: true }, moves: { speed: 4 + game.state.wave * 0.5, dashSpeed: 0 }, at: game.pick(game.spots("bot")) }) }
```

**A race** (`race`: rooftops). One gate lit at a time, in order round the middle; first through
takes 3, anyone through in the 2 s after takes 1, then the next lights. `crowd: false` tells the
bots a gate is no place to wait their turn at.

```js
zones: { gate: { on: "point", radius: 2.8, label: "Gate" } },
setup(game) {
  const c = game.spots("center")[0]
  game.state.gates = [...game.zones("gate")].sort((a, b) => Math.atan2(a.z - c.z, a.x - c.x) - Math.atan2(b.z - c.z, b.x - c.x))
  game.state.gates.forEach((z, i) => (z.order = i))
  light(game, 0)
},
enter(actor, zone, game) {
  const s = game.state
  if (zone !== s.gate || s.through.has(actor)) return
  s.through.add(actor)
  if (s.through.size > 1) return game.score(actor, 1)
  game.score(actor, 3, `took gate ${zone.order + 1}`)
  game.after(2, () => light(game, (zone.order + 1) % s.gates.length))
},
bump(hitter, hit) { if (hitter.dashing) { hit.knock(hitter, 20); hit.stun(0.7) } },
bot(bot, game) {
  const s = game.state, next = s.through.has(bot) ? s.gates[(s.gate.order + 1) % s.gates.length] : s.gate
  return { go: next, stop: 0.5, dash: true, dashRange: 12, crowd: false }
},
// below: function light(game, n) { const s = game.state; s.gate = s.gates[n]; s.through = new Set(); for (const z of s.gates) z.marker?.set({ hidden: z !== s.gate }) }
```

## The world's grid (`game.world`)

`world.sight(a, b)` (walls block it, cover doesn't), `world.clear(a, b, radius)` (a straight
walk), `world.path(a, b)` → waypoints or null, `world.solid(x, z)`, `world.circleFree(x, z, r)`,
`world.raycast(x, z, dx, dz, max)`, `world.width`, `world.height` (centred on 0, 0; x across, z down).

## The kit's parts

- `game.fx3d`: the combat effects. `.beam(x1, z1, x2, z2, color)`, `.spark(x, z, color, dx, dz, n)`,
  `.explosion(x, z, color, big)`, `.muzzle(x, z, dx, dz, color, big)`, `.ring(x, z, color, from, to)`,
  `.flash(x, z, color, size)`, `.glow(x, y, z, color, size)`, `.burst(x, y, z, color, n, speed)`.
- `game.fx.burst(name, { x, y, z }, { color, count })`: `explosion`, `hit`, `sparks`, `smoke`,
  `magic`, `heal`, `pickup`, `confetti`, `dust`, `portal`, `lightning`.
- `game.juice.shake(0..1)`, `.hitstop(seconds)`, `.slowmo(0.3, seconds)`, `.punch(object, 1.3)`,
  `.float(text, { x, y, z }, { color })`, `.flash(color, amount)`.
- `game.ui.bar(label, { color, max })` → `.set(v)`; `game.ui.counter(label)` → `.set(n)`;
  `game.ui.toast(text)`, `game.ui.banner(text, { sub })`, `game.ui.prompt(text)` (`null` hides it).
- `game.audio.play(sound, { volume, pitch })`, `game.audio.music(mood)`, `game.audio.intensity = 0..1`.
  Sounds: `smg`, `scatter`, `rail`, `hit`, `hurt`, `kill`, `death`, `explosion`, `respawn`, `dash`,
  `camo`, `shield`, `emp`, `deflect`, `pickup`, `heal`, `coin`, `bank`, `powerup`, `alarm`, `win`,
  `lose`, `levelup`, `click`, `select`, `error`, `magic`, `jump`, `land`, `step`.
- `game.stage.scene`, `game.stage.post.bloom` / `.vignette` / `.saturation`, `game.THREE`.
