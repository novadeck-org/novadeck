# Your game

A neon arena game seen from above: you against five bots, a two-minute round, scores, sound. What
runs now is a greybox placeholder (grey floor, white boxes, "Your game goes here"): the kit holds
the parts, and your game is what you compose from them.

## What is where

- `src/game.js`: what the game is (the objective, its places, weapons and abilities, pickups,
  scoring, the bots' goals, how a round ends).
- `src/world.js`: where it's played and how it looks (a setting, who plays as which actor,
  colours, the title's and HUD's words, sounds, music).
- `kit/`: the parts: detailed settings (streets, rooftops, vault, docks, wasteland), actors,
  weapons, abilities, bots, HUD, sound, effects. `kit/README.md` lists everything the two files
  can use, with recipes; `kit/samples/` holds whole games to start from. Don't change `kit/`.
- `src/main.js`: starts the kit with the two files. Leave it.
- `vendor/`: three.js r187 as files, which the kit runs on; kept out of git.

Plain JavaScript modules, no build step and nothing to install: save a file and the page shows it.

## Run it

```sh
node dev.mjs        # or: python3 dev.py
```

Then open http://127.0.0.1:5180/ (or name a port: `node dev.mjs 3000`). Add `?play` to skip the
title. The page reloads by itself when a file changes. The dev server lays the work of every git
worktree of this repo over this folder, so the page shows all of it at once, before any of it is
merged. Where two worktrees change the same file, the page shows the one changed last.

## Check it plays as a contest

```sh
node kit/sim.mjs    # 20 whole rounds in node, nothing drawn, a few seconds
```

It plays src/game.js in src/world.js as `?watch` does and says whether the round is a contest: how many
runners scored, how often the lead changed, how far ahead the winner was. `kit/README.md` → "Check
it plays as a contest" says what to change when it isn't.

