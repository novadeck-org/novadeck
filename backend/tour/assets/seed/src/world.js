// Where the game is played and how it looks: the setting (kit/settings), who plays as what
// (kit/actors), colours, the HUD's words, sounds. kit/README.md lists every field.
// src/game.js says what the game is.
//
// This one is the plain starter: the greybox setting and capsule runners. Pick a setting.

export default {
  setting: "greybox", // greybox, streets, rooftops, vault, docks, wasteland
  params: { size: "medium" },
  hero: "capsule",
  rivals: "capsule",

  player: { name: "You", color: 0xffffff },
  bots: { names: ["Bot 1", "Bot 2", "Bot 3", "Bot 4", "Bot 5"], colors: [0xc8c8c8, 0xb4b4b4, 0xa0a0a0, 0x8c8c8c, 0x787878] },
  things: { cube: { shape: "cube", color: 0xffffff, glow: 1, size: 0.8 } },
  words: { score: "Score", time: "Time", standings: "Players" },
  music: null,
}
