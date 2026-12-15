// Insecure HTTP (not localhost): Chromium has getRandomValues but not randomUUID.
// The wire client uses randomUUID for clientId before the oRPC handshake.
;(function () {
  var c = globalThis.crypto
  if (!c || typeof c.randomUUID === "function") return
  if (typeof c.getRandomValues !== "function") return
  c.randomUUID = function randomUUID() {
    var bytes = new Uint8Array(16)
    c.getRandomValues(bytes)
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    var hex = Array.from(bytes, function (b) {
      return b.toString(16).padStart(2, "0")
    }).join("")
    return (
      hex.slice(0, 8) +
      "-" +
      hex.slice(8, 12) +
      "-" +
      hex.slice(12, 16) +
      "-" +
      hex.slice(16, 20) +
      "-" +
      hex.slice(20)
    )
  }
})()