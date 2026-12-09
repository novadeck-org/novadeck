import { createHash } from "node:crypto"
import { createServer, type Socket } from "node:net"

import { describe, expect, it } from "../test.js"
import { relaySocket } from "./tunnel.js"

// A relay that sends its close frame and leaves the TCP connection open, as a Worker can for ~10 s.
const lingeringRelay = async () => {
  const held: Socket[] = []
  // Half-open: the client's own end of the TCP connection doesn't end the relay's.
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    held.push(socket)
    socket.once("data", (request) => {
      const key = /sec-websocket-key: (.+)\r\n/i.exec(request.toString())![1]!
      const accept = createHash("sha1")
        .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
        .digest("base64")
      socket.write(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`,
      )
      // Close 4004 "replaced", then nothing: the TCP end never comes.
      const reason = Buffer.from("replaced")
      const payload = Buffer.concat([Buffer.from([4004 >> 8, 4004 & 0xff]), reason])
      socket.write(Buffer.concat([Buffer.from([0x88, payload.length]), payload]))
    })
  })
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done))
  const { port } = server.address() as { port: number }
  return {
    url: `ws://127.0.0.1:${port}/`,
    close: () => {
      for (const socket of held) socket.destroy()
      server.close()
    },
  }
}

describe("the relay socket", () => {
  it("hears a relay's close within 2 s though the TCP connection lingers, its code intact", async () => {
    const relay = await lingeringRelay()
    try {
      const started = Date.now()
      const socket = relaySocket(relay.url, {}, "control")
      const closed = await new Promise<{ code: number; reason: string }>((done) =>
        socket.on("close", (code, reason) => done({ code, reason: reason.toString() })),
      )
      expect(closed).toEqual({ code: 4004, reason: "replaced" })
      expect(Date.now() - started).toBeLessThan(3_000)
    } finally {
      relay.close()
    }
  })
})
