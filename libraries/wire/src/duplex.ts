import type { Channel } from "./channel.js"

// oRPC's peer protocol has no direction. A request is `{i, p:{u,b,h,m}}`, a response
// `{i, p:{s,h,b}}`, and a stream item or an abort is `{i, t:3|4, p}` whichever way it goes, and
// each side's ids count from "0". So on a channel both ends serve and call on, an item could be
// for the stream this end asked for or one the other end sends as a call's input, and both ends'
// first calls share an id. Each frame says which half of the receiver it is for, in its first
// character (text) or byte (binary).

// From the sender's client half (a call, its input stream, its abort): for the receiver's server
// half. From the sender's server half (an answer, its stream, its abort): for its client half.
const toServer = 0x71 // "q"
const toClient = 0x72 // "r"

// What the server half keeps for a reader it doesn't have yet, as the other end's first call
// arriving before this end serves it: a few frames, and so many bytes. Past either the channel
// is ended: no reader is coming. The client half keeps nothing: an answer comes only after this
// end called, which it does once it reads its half.
const waitingFrames = 16
const waitingBytes = 1024 * 1024

const tagged = (
  tag: number,
  message: string | Uint8Array<ArrayBuffer>,
): string | Uint8Array<ArrayBuffer> => {
  if (typeof message === "string") return String.fromCharCode(tag) + message
  const framed = new Uint8Array(message.byteLength + 1)
  framed[0] = tag
  framed.set(message, 1)
  return framed
}

const untagged = (data: unknown): { tag: number; body: string | Uint8Array } | undefined => {
  if (typeof data === "string")
    return data.length > 0 ? { tag: data.charCodeAt(0), body: data.slice(1) } : undefined
  const bytes =
    data instanceof Uint8Array
      ? data
      : data instanceof ArrayBuffer
        ? new Uint8Array(data)
        : undefined
  return bytes !== undefined && bytes.byteLength > 0
    ? { tag: bytes[0]!, body: bytes.subarray(1) }
    : undefined
}

/** A channel's two halves: `client` to call the far end on, `server` to serve it on. */
export type Halves = { readonly client: Channel; readonly server: Channel }

/**
 * Splits one channel both ends serve and call on into the half this end calls on and the half it
 * serves on, each an ordinary channel. The halves share the channel's fate: closing either closes
 * it, and its budget and heartbeat cover both. A frame for the server half before it has a
 * reader waits for one (a few, then the channel ends); one for the client half before it has a
 * reader, or without a known tag, ends the channel, as from a client that speaks untagged.
 */
export const split = (channel: Channel): Halves => {
  type Reader = { receive?: (data: unknown) => void; readonly waiting: unknown[]; bytes: number }
  const readers = new Map<number, Reader>([
    [toServer, { waiting: [], bytes: 0 }],
    [toClient, { waiting: [], bytes: 0 }],
  ])
  const half = (sends: number, reads: number): Channel => ({
    get open() {
      return channel.open
    },
    send: (message) => channel.send(tagged(sends, message)),
    listen: (receive) => {
      const reader = readers.get(reads)!
      if (reader.receive !== undefined) throw new Error("A half has one reader.")
      reader.receive = receive
      reader.bytes = 0
      for (const data of reader.waiting.splice(0)) receive(data)
    },
    closed: channel.closed,
    close: () => channel.close(),
  })
  channel.listen((data) => {
    const frame = untagged(data)
    const reader = frame && readers.get(frame.tag)
    if (reader === undefined) return channel.close()
    const { body } = frame!
    if (reader.receive !== undefined) return reader.receive(body)
    reader.bytes += typeof body === "string" ? body.length * 3 : body.byteLength
    if (frame!.tag === toClient || reader.waiting.length >= waitingFrames) return channel.close()
    if (reader.bytes > waitingBytes) return channel.close()
    reader.waiting.push(body)
  })
  void channel.closed.then(() => {
    for (const reader of readers.values()) reader.waiting.length = 0
  })
  return { client: half(toServer, toClient), server: half(toClient, toServer) }
}
