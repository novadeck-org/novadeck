// Night Haul's world: NIGHTHAUL's rainy city blocks, street runners, amber uplinks, green data.
export default {
  setting: "streets",
  params: { size: "medium", density: 0.6 },
  hero: "runner",
  rivals: "runner",
  player: { name: "You", color: 0x19e6ff },
  bots: { names: ["Kestrel", "Nyx.exe", "Juno-9", "Sable", "Razorfin"], colors: [0xff2bd6, 0xffb000, 0xa56bff, 0xff3b5c, 0x7cff4d] },
  zones: { uplink: { color: 0xffb000 } },
  things: { data: { shape: "shard", color: 0x29ffa8, size: 0.7 } },
  words: { score: "Banked", time: "Shift ends", standings: "Ledger", unit: "shards" },
  title: { kicker: "Sector 9 // shift live", button: "Jack in" },
  sounds: { pickup: "pickup", score: "coin" },
  music: "synthwave",
}
