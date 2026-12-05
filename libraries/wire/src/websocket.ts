import { createHash, timingSafeEqual } from "node:crypto"
import type { IncomingMessage } from "node:http"
import type { Duplex } from "node:stream"

import { WebSocketServer, type WebSocket } from "ws"

import { positive } from "./limits.js"
import { serveChannel } from "./serve.js"
import type { Sessions, Verdict } from "./sessions.js"
import { guardSocket, type GuardedSocket } from "./socket.js"

export type WebSocketOptions = SocketServerOptions & {
  /** The secret clients prove in their handshake, from 32 to 512 characters. */
  readonly token?: string
  /**
   * Checks the handshake's token in place of `token`, for other authentication, as a server
   * whose devices have credentials of their own (`Verdict`), with what the socket's upgrade
   * said (`Upgrade`): the browser origin it came from, as for a credential good only from one
   * page, and its cookies, as for a page signed in by one.
   */
  readonly verify?: (token: string | undefined, upgrade: Upgrade) => Verdict
  /** Calls one session may have in flight. An untrusted peer may not queue unbounded work. */
  readonly maxCalls?: number
}

/** What a socket's upgrade request said of where it came from, where it said it. */
export type Upgrade = {
  /** The browser origin (`Origin`). */
  readonly origin: string | undefined
  /** The `Cookie` header, as sent. */
  readonly cookie: string | undefined
}

const digest = (value: string): Buffer => createHash("sha256").update(value).digest()

const refuse = (socket: Duplex, status: number, message: string): void => {
  socket.end(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
}

/**
 * Whether a handshake's token is `token`, a secret of 32 to 512 characters, compared in
 * constant time; for a `verify` that takes other credentials beside it.
 */
export const tokenCheck = (token: string | undefined): ((token: string | undefined) => boolean) => {
  if (token === undefined) throw new Error("A WebSocket server needs a token or verify")
  if (token.length < 32 || token.length > 512) {
    throw new Error("The token must contain between 32 and 512 characters")
  }
  // Compared as digests, in constant time, so neither the token nor its length leaks.
  const secret = digest(token)
  return (given) => given !== undefined && timingSafeEqual(secret, digest(given))
}

/** What every socket server of the wire takes: where, from whom, how many, how guarded. */
export type SocketServerOptions = {
  /** Where clients connect; any other path is refused. */
  readonly path: string
  /**
   * Browser origins allowed to connect, or what tells, asked at each upgrade, as for origins
   * that come and go; clients that send no origin, such as Node's, may connect too.
   */
  readonly origins: readonly string[] | ((origin: string) => boolean)
  /** Sockets open at once, authenticated or not. */
  readonly maxConnections?: number
  /** How often a peer must answer a ping, or be dropped. */
  readonly heartbeatMs?: number
  /** How long a socket has to complete its handshake. */
  readonly authMs?: number
  /** The largest message a peer may send. */
  readonly maxPayloadBytes: number
  /** Bytes a socket may have waiting to send; a peer that can't keep up past it is dropped. */
  readonly sendBudgetBytes: number
}

/** A socket a socket server took, guarded, and what the server asks of it in return. */
export type Accepted = {
  /** The socket as a channel, with its heartbeat and send budget (`guardSocket`). */
  readonly channel: GuardedSocket
  /** Tells the server the socket authenticated: its handshake deadline no longer holds. */
  readonly authenticated: () => void
  /** Sets what ends with the socket, at once as it ends (`guardSocket`'s `ended`). */
  readonly ending: (ended: () => void) => void
  /** The browser origin its upgrade came from, where it sent one. */
  readonly origin: string | undefined
  /** Its upgrade's `Cookie` header, where it sent one. */
  readonly cookie: string | undefined
}

/**
 * The upgrades of one path into guarded sockets, each handed to `accept`: a socket that doesn't
 * authenticate within `authMs` is closed. Pass `upgrade` an HTTP server's upgrade requests.
 */
export const socketServer = (options: SocketServerOptions, accept: (socket: Accepted) => void) => {
  const maxConnections = positive("maxConnections", options.maxConnections ?? 32)
  const heartbeatMs = positive("heartbeatMs", options.heartbeatMs ?? 30_000)
  const authMs = positive("authMs", options.authMs ?? 10_000)
  const sendBudgetBytes = positive("sendBudgetBytes", options.sendBudgetBytes)
  const maxPayload = positive("maxPayloadBytes", options.maxPayloadBytes)
  const wss = new WebSocketServer({ noServer: true, maxPayload, perMessageDeflate: false })
  let closing: Promise<void> | undefined
  const allowed =
    typeof options.origins === "function"
      ? options.origins
      : (origin: string) => (options.origins as readonly string[]).includes(origin)

  wss.on("connection", (socket: WebSocket, request: IncomingMessage) => {
    const timer = setTimeout(() => socket.close(1008, "Authentication required"), authMs)
    timer.unref()
    let ended: (() => void) | undefined
    const channel = guardSocket(socket, { sendBudgetBytes, heartbeatMs }, () => {
      clearTimeout(timer)
      ended?.()
    })
    accept({
      channel,
      authenticated: () => clearTimeout(timer),
      ending: (then) => {
        ended = then
      },
      origin: request.headers.origin,
      cookie: request.headers.cookie,
    })
  })

  return {
    /** Takes an HTTP server's upgrade request: a socket on `path`, unless refused. */
    upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
      if (request.url !== options.path) return refuse(socket, 404, "Not Found")
      if (closing) return refuse(socket, 503, "Service Unavailable")
      const origin = request.headers.origin
      if (origin !== undefined && !allowed(origin)) {
        return refuse(socket, 403, "Forbidden")
      }
      if (wss.clients.size >= maxConnections) return refuse(socket, 429, "Too Many Requests")
      wss.handleUpgrade(request, socket, head, (client) => wss.emit("connection", client, request))
    },
    /** Refuses new sockets and ends every open one. */
    close(): Promise<void> {
      closing ??= (async () => {
        for (const socket of wss.clients) socket.terminate()
        await new Promise<void>((resolve, reject) => {
          wss.close((error) => (error ? reject(error) : resolve()))
        })
      })()
      return closing
    },
  }
}

/**
 * Serves sessions to WebSocket clients that authenticate in their handshake. Pass `upgrade`
 * an HTTP server's upgrade requests.
 */
export const serveWebSocket = (sessions: Sessions, options: WebSocketOptions) => {
  if (options.token !== undefined && options.verify !== undefined)
    throw new Error("A WebSocket server takes a token or verify, not both")
  const verify = options.verify ?? tokenCheck(options.token)
  const maxCalls = positive("maxCalls", options.maxCalls ?? 32)
  return socketServer(options, ({ channel, authenticated, ending, origin, cookie }) => {
    const session = serveChannel(sessions, channel, {
      verify: (token) => verify(token, { origin, cookie }),
      origin,
      maxCalls,
      authenticated,
      terminate: () => channel.terminate(),
    })
    // Released as the socket ends, before a close the client asked for is answered, so a client
    // that sees its socket close can connect again at once and take over what it held.
    ending(() => sessions.close(session))
  })
}
