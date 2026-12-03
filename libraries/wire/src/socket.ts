import { WebSocket } from "ws"

import type { Channel } from "./channel.js"
import { positive } from "./limits.js"

/** What guards one `ws` socket, at either end. */
export type SocketGuards = {
  /** Bytes the socket may have waiting to send; past it the socket is ended, not queued. */
  readonly sendBudgetBytes: number
  /** How often the far end must answer a ping, or be dropped. */
  readonly heartbeatMs: number
}

/** A guarded socket as a channel, which `close` closes and `terminate` drops without a word. */
export type GuardedSocket = Channel & { terminate(): void }

/**
 * A channel over a `ws` socket that guards it at its own end, whichever end opened it: a
 * heartbeat (a ping unanswered by the next drops the socket) and a send budget (a far end that
 * can't keep up is dropped rather than queued for). `ended` is told once, at once, as the socket
 * ends for any reason, before a close the far end asked for is answered, so a client that sees
 * its socket close finds its session already released.
 */
export const guardSocket = (
  socket: WebSocket,
  guards: SocketGuards,
  ended: () => void = () => {},
): GuardedSocket => {
  const budget = positive("sendBudgetBytes", guards.sendBudgetBytes)
  const heartbeatMs = positive("heartbeatMs", guards.heartbeatMs)
  socket.binaryType = "arraybuffer"
  let settle: (() => void) | undefined
  const closed = new Promise<void>((resolve) => {
    settle = resolve
  })
  let over = false
  let heartbeat: ReturnType<typeof setInterval> | undefined
  const end = () => {
    if (over) return
    over = true
    clearInterval(heartbeat)
    ended()
    settle?.()
  }
  // ws closes the socket itself on the far end's close frame: end first, then answer it.
  const close = socket.close.bind(socket)
  socket.close = (code, reason) => {
    end()
    close(code, reason)
  }
  const terminate = () => {
    end()
    socket.terminate()
  }
  socket.on("close", end)
  socket.on("error", terminate)
  let alive = true
  socket.on("pong", () => {
    alive = true
  })
  heartbeat = setInterval(() => {
    if (!alive) return terminate()
    alive = false
    if (socket.readyState === WebSocket.OPEN) socket.ping()
  }, heartbeatMs)
  heartbeat.unref()
  return {
    get open() {
      return !over && socket.readyState === WebSocket.OPEN
    },
    send: (message) => {
      const bytes = typeof message === "string" ? Buffer.byteLength(message) : message.byteLength
      if (socket.bufferedAmount + bytes > budget) return terminate()
      if (socket.readyState === WebSocket.OPEN) socket.send(message)
    },
    // Text arrives as a Buffer, binary as an ArrayBuffer (`binaryType`).
    listen: (receive) =>
      socket.on("message", (data, binary) => receive(binary ? data : data.toString())),
    closed,
    close: () => socket.close(),
    terminate,
  }
}
