// Every setting the kit has, by the name src/world.js gives as `setting`. Imported statically,
// so the page's first frame needs no extra round trip; a setting imports nothing at its top (it
// gets THREE in build), so kit/sim.mjs reads layouts from here in node.
export { default as greybox } from "./greybox.js"
export { default as streets } from "./streets.js"
export { default as rooftops } from "./rooftops.js"
export { default as vault } from "./vault.js"
export { default as docks } from "./docks.js"
export { default as wasteland } from "./wasteland.js"
