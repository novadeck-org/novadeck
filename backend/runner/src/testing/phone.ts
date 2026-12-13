import type { Channel } from "@novadeck/wire"
import { WebSocket } from "ws"

import { knockOf } from "../tunnel/keys.js"
import type { Resources } from "./resources.js"

type GuestSocket = {
  onOpen(listener: () => void): void
  onText(listener: (text: string) => void): void
  onBinary(listener: (bytes: Uint8Array) => void): void
  onClose(listener: () => void): void
  markReady(): void
  sendText(text: string): void
  sendBinary(bytes: Uint8Array): void
}
type Established = {
  handshakeHash: Uint8Array
  transport: {
    send: { seal(bytes: Uint8Array): Uint8Array }
    receive: { open(bytes: Uint8Array): Uint8Array }
  }
}

/** Use the pinned library's actual Noise handshake, as channel2-host.test.ts does.
 * Its channel 2 framing lets this fixture work with both released guest APIs. */
export const phoneChannel = async (
  options: { origin: string; slot: string; hostKey: Uint8Array; id: string; privateKey: CryptoKey },
  resources: Resources,
): Promise<{ channel: Channel; token: string }> => {
  const host = import.meta.resolve("@novadeck/link-client/host")
  const module = (name: string) => import(new URL(`../${name}`, host).href)
  const [relay, handshake] = await Promise.all([module("relay.js"), module("handshake.js")])
  const websocket = new WebSocket(`${options.origin.replace(/^http/, "ws")}/r1/guest`)
  resources.defer(() => websocket.terminate())
  const socket = new relay.RelaySocket(websocket) as GuestSocket
  const ready = new Promise<void>((resolve, reject) => {
    socket.onText((text) => {
      if (!text.startsWith("ready ")) return
      socket.markReady()
      resolve()
    })
    socket.onClose(() => reject(new Error("The test phone disconnected before relay pairing.")))
  })
  socket.onOpen(() =>
    socket.sendText(`knock ${Buffer.from(knockOf(options.hostKey)).toString("base64url")}`),
  )
  await ready
  const established = (await handshake.initiate(socket, {
    hostKey: options.hostKey,
    slot: options.slot,
    origin: options.origin,
    versions: [2],
    oldestSafe: 2,
    clock: relay.realClock,
    timeoutMs: 5_000,
  })) as Established
  let open = true
  let ended: (() => void) | undefined
  const closed = new Promise<void>((resolve) => {
    ended = () => {
      open = false
      resolve()
    }
  })
  socket.onClose(() => ended?.())
  const listeners = new Set<(data: unknown) => void>()
  socket.onBinary((bytes) => {
    const frame = Buffer.from(established.transport.receive.open(bytes))
    if (frame[0] === 6) ended?.()
    if (frame[0] === 2) {
      const body = frame.subarray(6)
      for (const listener of listeners)
        listener(frame[1]! & 2 ? Uint8Array.from(body).buffer : body.toString())
    }
  })
  const channel: Channel = {
    get open() {
      return open && websocket.readyState === WebSocket.OPEN
    },
    closed,
    close: () => {
      ended?.()
      websocket.close()
    },
    listen: (listener) => void listeners.add(listener),
    send: (message) => {
      const body = Buffer.from(message)
      const frame = Buffer.alloc(6 + body.length)
      frame.set([2, typeof message === "string" ? 4 : 6])
      frame.writeUInt32BE(body.length, 2)
      frame.set(body, 6)
      socket.sendBinary(established.transport.send.seal(frame))
    },
  }
  resources.defer(() => channel.close())
  socket.sendBinary(established.transport.send.seal(new Uint8Array([1, 1])))
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    options.privateKey,
    Buffer.concat([Buffer.from("wire"), established.handshakeHash]),
  )
  return { channel, token: `k1.${options.id}.${Buffer.from(signature).toString("base64url")}` }
}
