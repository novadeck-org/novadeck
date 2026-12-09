import { WebSocketServer } from "ws"

import { describe, expect, it } from "../test.js"
import { relaySocket } from "./tunnel.js"

// The relay's sockets as `ws` opens them: a message past what the relay may send on each kind closes
// it before it is held, so a broken or hostile relay can't make the runner buffer 100 MiB a
// socket (`ws`'s default).

/** A relay that sends one message of `bytes` on every socket it accepts. */
const sending = async (bytes: number) => {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" })
  server.on("connection", (socket) => socket.send(Buffer.alloc(bytes)))
  await new Promise<void>((done) => server.once("listening", done))
  const { port } = server.address() as { port: number }
  return { url: `ws://127.0.0.1:${port}/`, close: () => server.close() }
}

/** What a socket of `kind` hears first: a message's size, or the error that closed it. */
const heard = (url: string, kind: "control" | "data") =>
  new Promise<{ message: number } | { error: string }>((done) => {
    const socket = relaySocket(url, {}, kind)
    socket.on("error", (error: Error & { code?: string }) => done({ error: error.code ?? "" }))
    socket.on("message", (data: Buffer) => {
      done({ message: data.length })
      socket.close()
    })
  })

describe("the relay's sockets", () => {
  it.each([
    ["control", 4 * 1024, 4 * 1024 + 1],
    ["data", 65_535, 64 * 1024 + 1],
  ] as const)(
    "take a %s message up to its size, and close on a longer one",
    async (kind, fits, over) => {
      const small = await sending(fits)
      const large = await sending(over)
      try {
        expect(await heard(small.url, kind)).toEqual({ message: fits })
        expect(await heard(large.url, kind)).toEqual({ error: "WS_ERR_UNSUPPORTED_MESSAGE_LENGTH" })
      } finally {
        small.close()
        large.close()
      }
    },
  )
})
