import type { LookupFunction } from "node:net"

import { WebSocket, type ClientOptions } from "ws"

import type { Channel } from "./channel.js"
import { WireError } from "./errors.js"
import { otherServer, type Opened } from "./link.js"
import { guardSocket, type SocketGuards } from "./socket.js"

/** How a relayed handshake ended, as the far server answered it. */
export type RelayOutcome =
  /** The server proved to be the one expected; the page's session is open. */
  | { readonly type: "proven" }
  /** It refused the credential: `reason` is why, when it said (`revoked`). */
  | { readonly type: "refused"; readonly reason?: string }
  /** It and the page's client are outside each other's window of revisions. */
  | { readonly type: "incompatible" }
  /** It answered as another server than expected; nothing it said reached the page. */
  | { readonly type: typeof otherServer }
  /** It refused for another reason, or the socket never opened or ended before it answered. */
  | { readonly type: "failed" }

export type RelayChannelOptions = {
  /** The page's end: the frames of a client that sends no token. */
  readonly page: Channel
  /**
   * Opens the server's end, and says the token put in the handshake's body as it passes, in
   * place of any the page sent. `signal` aborts once either end is over.
   */
  readonly open: (signal: AbortSignal) => Promise<Opened>
  /** The id of the server it dials; another answering ends both ends. */
  readonly server: string
  /** How many bytes of the page's frames wait for the server's end; past it both ends end. */
  readonly bufferBytes?: number
  /** Told once, when the handshake's answer or the far end's end settles it. */
  readonly outcome: (outcome: RelayOutcome) => void
}

export type RelaySocketOptions = SocketGuards &
  Omit<RelayChannelOptions, "open"> & {
    readonly url: string | URL
    /** Put in the handshake's body as it passes, in place of any the page sent. */
    readonly token: string
    /** The largest message the server may send. */
    readonly maxPayloadBytes: number
    /** Options for the `ws` socket, and `lookup` to resolve the host another way. */
    readonly socket?: Omit<ClientOptions, "perMessageDeflate" | "maxPayload"> & {
      readonly lookup?: LookupFunction
    }
  }

const handshakePath = "/wire/handshake"
const defaultBufferBytes = 1024 * 1024

type Frame = string | Uint8Array<ArrayBuffer>

const frame = (data: unknown): Frame | undefined => {
  if (typeof data === "string") return data
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (ArrayBuffer.isView(data))
    return Uint8Array.from(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
  return undefined
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined

/** `text` with the token in the handshake's body, when it is a request to the handshake. */
const withToken = (text: string, token: string): { text: string; id: string } | undefined => {
  if (!text.includes(handshakePath)) return undefined
  let message: Record<string, unknown> | undefined
  try {
    message = record(JSON.parse(text))
  } catch {
    return undefined
  }
  const payload = record(message?.p)
  if (message === undefined || payload === undefined || message.t !== undefined) return undefined
  if (payload.u !== handshakePath && !String(payload.u).endsWith(handshakePath)) return undefined
  const body = record(payload.b) ?? {}
  const json = record(body.json) ?? {}
  return {
    id: String(message.i),
    text: JSON.stringify({
      ...message,
      p: { ...payload, b: { ...body, json: { ...json, token } } },
    }),
  }
}

/** What the handshake's answer in `text` says, when it is the answer to request `id`. */
const answered = (
  text: string,
  id: string,
): { status: number; body: Record<string, unknown> | undefined } | undefined => {
  let message: Record<string, unknown> | undefined
  try {
    message = record(JSON.parse(text))
  } catch {
    return undefined
  }
  if (message === undefined || String(message.i) !== id || message.t !== undefined) return undefined
  const payload = record(message.p)
  const status = typeof payload?.s === "number" ? payload.s : 200
  return { status, body: record(record(payload?.b)?.json) }
}

/**
 * Joins a page's channel to a channel to a server, which is how the desktop app's main process
 * reaches another machine for a page that holds no credential: frames pass both ways untouched,
 * except the page's handshake request, which gets the token set in its body. The answer to that
 * request is read as it passes and told to `outcome`; a server that isn't `server` ends both ends
 * before its answer reaches the page. The page's frames sent before the server's end is open
 * wait, up to `bufferBytes`. Either end closing closes the other. Returns a close.
 */
export const relayChannel = (options: RelayChannelOptions): { close(): void } => {
  const { page } = options
  const limit = options.bufferBytes ?? defaultBufferBytes
  const over = new AbortController()
  let far: Opened | undefined
  let told = false
  const tell = (outcome: RelayOutcome) => {
    if (told) return
    told = true
    options.outcome(outcome)
  }
  let done = false
  const finish = () => {
    if (done) return
    done = true
    tell({ type: "failed" })
    over.abort()
    if (far !== undefined) end(far.channel)
    if (page.open) page.close()
  }
  // The handshake request's id, while its answer is awaited.
  let waiting: string | undefined
  let queued: Frame[] = []
  let queuedBytes = 0
  const forward = ({ channel, token }: Opened, message: Frame) => {
    if (typeof message === "string") {
      const marked = withToken(message, token)
      if (marked !== undefined) {
        waiting = marked.id
        return channel.send(marked.text)
      }
    }
    channel.send(message)
  }
  const back = (data: unknown) => {
    if (done) return
    const message = frame(data)
    if (message === undefined) return
    if (waiting !== undefined && typeof message === "string") {
      const answer = answered(message, waiting)
      if (answer !== undefined) {
        waiting = undefined
        if (answer.status === 200) {
          const server = record(answer.body?.server)
          if (server?.id !== options.server) {
            tell({ type: otherServer })
            return finish()
          }
          tell({ type: "proven" })
        } else {
          const code = answer.body?.code
          const reason = record(answer.body?.data)?.reason
          if (code === "UNAUTHORIZED")
            tell({ type: "refused", ...(typeof reason === "string" && { reason }) })
          else if (code === "INCOMPATIBLE_PROTOCOL") tell({ type: "incompatible" })
          else tell({ type: "failed" })
        }
      }
    }
    if (page.open) page.send(message)
  }
  options.open(over.signal).then((opened) => {
    if (done) return end(opened.channel)
    far = opened
    opened.channel.listen(back)
    void opened.channel.closed.then(finish)
    const held = queued
    queued = []
    for (const message of held) forward(opened, message)
  }, finish)
  page.listen((data) => {
    const message = frame(data)
    if (message === undefined || done) return
    if (far !== undefined) return forward(far, message)
    queuedBytes += typeof message === "string" ? Buffer.byteLength(message) : message.byteLength
    if (queuedBytes > limit) return finish()
    queued.push(message)
  })
  void page.closed.then(finish)
  return { close: finish }
}

// A socket is dropped without waiting for the far end's word.
const end = (channel: Channel & { terminate?(): void }): void =>
  channel.terminate ? channel.terminate() : channel.close()

/** `relayChannel` to a server's URL, over a guarded WebSocket. */
export const relaySocket = (options: RelaySocketOptions): { close(): void } =>
  relayChannel({
    ...options,
    open: (signal) => {
      const socket = new WebSocket(options.url, {
        ...options.socket,
        perMessageDeflate: false,
        maxPayload: options.maxPayloadBytes,
      })
      const channel = guardSocket(socket, options)
      return new Promise((resolve, reject) => {
        signal.addEventListener("abort", () => channel.terminate(), { once: true })
        socket.once("open", () => resolve({ channel, token: options.token }))
        void channel.closed.then(() => reject(new WireError("DISCONNECTED", "The socket ended.")))
      })
    },
  })
