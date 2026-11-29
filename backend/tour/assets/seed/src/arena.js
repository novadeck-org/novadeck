// The arena: its layout, what lies in it, how it looks, the HUD's words and the sounds.
// The kit draws and runs it; src/rules.js says what the game is. kit/README.md → Arena lists
// every field.

export default {
  // The look: one of the kit's looks (kit/looks.js), with its two neon colours changed here.
  look: "neon",
  accent: 0xff2bd6, // walls' trim
  accent2: 0x19e6ff, // the outer wall, cover and the floor's tile joints

  // The map, seen from above, one character a cell of 2 units. Each row the same length.
  //   # wall (blocks running and sight)   = cover (blocks running, not sight or shots)
  //   . floor   P the player's start   B a bot's start (all on the edge, so nobody starts nearer
  //   the middle than the rest; P on the far edge, where no wall stands between it and the camera)
  //   anything else: what the legend below says
  layout: [
    "B.....D..........P...............B",
    "..####......D..........D....####..",
    "..#............====...........#...",
    "..#...D....#...........#..D...#...",
    "...........#....D.D....#..........",
    "....===....#...........#....===...",
    "......................D...........",
    ".D......D....##....##.......D.....",
    "..............#.D..#..............",
    "...####.......#....#.......####...",
    "...#..............................",
    "...#..U.......=.....=........U..#.",
    "...#............................#.",
    "...####.......#....#.......####...",
    "..............#..D.#..............",
    ".D......D....##....##.......D.....",
    "...........D......................",
    "....===....#...........#....===...",
    "...........#....D.D....#..........",
    "..#...D....#...........#..D...#...",
    "..#............====...........#...",
    "..####......D....U.....D....####..",
    "B..............................D.B",
  ],
  legend: {
    U: { zone: "uplink", radius: 3.2 },
    D: { spot: "data" },
  },

  // How zones and things of each kind look.
  zones: {
    uplink: { color: 0x29ffa8, idle: 0x2a2450, label: "Uplink" },
  },
  things: {
    // shape: gem, cube, orb, coin, ring, crystal, shard or star
    data: { shape: "gem", color: 0xffe14d, size: 0.8 },
  },
  walls: { height: 2.4, outer: 3.4, cover: 1.1 },

  // Who plays.
  player: { name: "You", color: 0x19e6ff },
  bots: {
    names: ["Kestrel", "Nyx.exe", "Juno-9", "Sable", "Razorfin", "Vex", "Mirage", "Hexley"],
    colors: [0xff2bd6, 0xff7a1a, 0x8b5cff, 0xff3b5c, 0x4d7cff, 0xd6ff3b, 0xff9de2, 0xb07aff],
  },

  // The HUD's words.
  words: { score: "Banked", time: "Time", standings: "Runners", unit: "MB" },

  // The game's moments → the kit's sounds (kit/README.md → Sounds). false silences one.
  sounds: {
    pickup: "pickup", score: "coin", bank: "levelup", steal: "explode", dash: "dash", bump: "hit",
    countdown: "click", go: "powerup", tick: "click", win: "win", lose: "lose",
  },
  music: "synthwave", // action, calm, spooky, heroic, chiptune, synthwave, ambient
  weather: "rain", // rain, snow, embers, dust, fireflies, or null

  // The camera: how high above the player, and how far behind per unit of height.
  camera: { height: 24, tilt: 0.62 },
}
