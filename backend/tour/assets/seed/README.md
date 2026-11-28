# Your game

A neon arena game that already plays: you against five bots on a 3D arena seen from above, a
two-minute round, scores, sound. The game in it now (Data Heist) is a placeholder to change.

## What is where

- `src/rules.js`: what the game is (the objective, the bots' goals, scoring, how a round ends).
- `src/arena.js`: where it's played (the layout, pickups, colours, the HUD's words, sounds).
- `kit/`: the engine that runs those two. `kit/README.md` lists everything they can use, with
  recipes (king of the hill, capture points, tag, waves, a blaster, a race, power-ups). Read it;
  don't change `kit/`.
- `src/main.js`: starts the kit with the two files. Leave it.
- `models/` and `src/models.js`: glTF models, if a game wants one (`models/README.md`).
- `vendor/`: three.js r187 as files, kept out of git.

Plain JavaScript modules, no build step and nothing to install: save a file and the page shows it.

## Run it

```sh
node dev.mjs        # or: python3 dev.py
```

Then open http://127.0.0.1:5180/ (or name a port: `node dev.mjs 3000`). Add `?play` to skip the
title. The page reloads by itself when a file changes. The dev server lays the work of every git
worktree of this repo over this folder, so the page shows all of it at once, before any of it is
merged. Where two worktrees change the same file, the page shows the one changed last.
