import type { LookupFunction } from "node:net"

import { WebSocket, type ClientOptions } from "ws"

import type { Channel } from "./channel.js"
import { split } from "./duplex.js"
import { WireError } from "./errors.js"
import { serveChannel } from "./serve.js"
import type { ProvenSession, Session, Sessions, Verdict } from "./sessions.js"
import { guardSocket, type SocketGuards } from "./socket.js"
import type { Answer, Transport } from "./transport.js"
import { socketServer, type SocketServerOptions } from "./websocket.js"

// A link: two servers on one WebSocket, each serving its sessions to the other and calling the
// other's, over the two halves `split` makes of it. One end can be reached and listens
// (`serveLinks`); the other dials it (`dial`). Each end's calls go through the wire's own
// `connect` or `keep` on its client half, with a handshake each way: the dialler's proves its
// credential to the listener, and the listener's, on the socket the dialler opened itself, is
// trusted by the dialler as the server it dialled. One socket carries both ways, so one budget,
// one heartbeat and one close cover both: a big stream either way drops the link for both, and
// a refused handshake either way ends the socket. A call answered by calling back holds a call
// of each end's sessions until it returns, so a link's handlers call back at most one hop
// (A to B to A), or a chain uses up `maxCalls` and fails `RESOURCE_LIMIT`.

/** Why a dialler refuses the server that answered: it isn't the one it dialled. */
export const otherServer = "other-server"

export type DialOptions = SocketGuards & {
  /** The dialler's credential, presented in its handshake. */
  readonly token: string
  /** The largest message the listener may send. */
  readonly maxPayloadBytes: number
  /**
   * The id of the server it dials, when known: another server answering is refused
   * `UNAUTHORIZED` with reason `other-server` (`otherServer`), and the socket ended.
   */
  readonly server?: string
  /**
   * Serves the listener's calls on the socket's other half, once the dialler's handshake proved
   * the listener is the server it dialled (`Answer`). Its frames wait for this.
   */
  readonly serve: (half: Channel, answer: Answer) => void
  /**
   * Options for each socket `ws` opens, and `lookup` to resolve the host another way, which
   * `ws` hands to Node's request.
   */
  readonly socket?: Omit<ClientOptions, "perMessageDeflate" | "maxPayload"> & {
    readonly lookup?: LookupFunction
  }
  /** Told of each socket it opens. */
  readonly opened?: (socket: WebSocket) => void
}

/** A channel a dialler opened itself, and the credential for it alone. */
export type Opened = { readonly channel: Channel; readonly token: string }

/** `dial`, over channels opened another way than by a socket to a URL. */
export type DialOverOptions = Pick<DialOptions, "server" | "serve"> & {
  /** Opens one channel; gives up when `signal` aborts. */
  readonly open: (signal: AbortSignal) => Promise<Opened>
}

/** The dialler's transport over the channels `open` makes: `dial`'s, whatever carries them. */
export const dialOver = (options: DialOverOptions): Transport => {
  // Each client half, by the server half of its channel.
  const servers = new WeakMap<Channel, Channel>()
  let token: string | undefined
  return {
    // Read once `connect` resolves: each channel's own.
    get token() {
      return token
    },
    async connect(signal) {
      const opened = await options.open(signal)
      token = opened.token
      const halves = split(opened.channel)
      servers.set(halves.client, halves.server)
      return halves.client
    },
    opened(channel, answer) {
      if (options.server !== undefined && answer.server?.id !== options.server)
        throw new WireError("UNAUTHORIZED", "Another server answered.", {
          data: { reason: otherServer },
        })
      const server = servers.get(channel)
      if (server === undefined) throw new WireError("DISCONNECTED", "Not a channel it dialled.")
      options.serve(server, answer)
    },
  }
}

/**
 * The dialler's transport, for `connect` or `keep`: each connection opens a `ws` socket to `url`
 * (Node's global WebSocket can't ping), guards it at this end too, and hands the connection the
 * client half; the server half is served (`serve`) once the handshake shows who answered.
 */
export const dial = (url: string | URL, options: DialOptions): Transport =>
  dialOver({
    serve: options.serve,
    ...(options.server !== undefined && { server: options.server }),
    async open(signal) {
      const socket = new WebSocket(url, {
        ...options.socket,
        perMessageDeflate: false,
        maxPayload: options.maxPayloadBytes,
      })
      try {
        await new Promise<void>((resolve, reject) => {
          const failed = () => reject(new WireError("DISCONNECTED", "Could not reach the server."))
          signal.addEventListener("abort", () => reject(signal.reason as Error), { once: true })
          socket.once("open", () => resolve())
          socket.once("error", failed)
          socket.once("close", failed)
        })
      } catch (error) {
        socket.terminate()
        throw error
      }
      options.opened?.(socket)
      return { channel: guardSocket(socket, options), token: options.token }
    },
  })

/** The listener's transport to one dialler: the client halves of the sockets it dials in. */
export type Inbound = Transport & {
  /** Hands over the client half of a socket the dialler opened and proved itself on. */
  arrive(half: Channel): void
}

/**
 * The listener's transport back to one dialler, for `keep`: it can't dial, so each "connection"
 * is the client half of the next socket the dialler opened and proved itself on (`arrive`),
 * waited for until the connection's timeout. Only the latest arrival is kept. Give its `keep` a
 * `retryDelay` of 0: each attempt waits for an arrival itself, and the dialler backs off, so a
 * delay here would only leave a link that came back one-way meanwhile.
 */
export const inbound = (token?: string): Inbound => {
  let waiting: ((half: Channel) => void) | undefined
  let ready: Channel | undefined
  return {
    ...(token !== undefined && { token }),
    arrive(half) {
      if (waiting === undefined) {
        ready = half
        return
      }
      const take = waiting
      waiting = undefined
      take(half)
    },
    connect(signal) {
      const take = ready
      ready = undefined
      if (take?.open) return Promise.resolve(take)
      return new Promise((resolve, reject) => {
        const abort = () => {
          waiting = undefined
          reject(new WireError("DISCONNECTED", "The other side hasn't connected."))
        }
        if (signal.aborted) return abort()
        signal.addEventListener("abort", abort, { once: true })
        waiting = (half) => {
          signal.removeEventListener("abort", abort)
          resolve(half)
        }
      })
    },
  }
}

export type LinksOptions = SocketServerOptions & {
  /** What a dialler's handshake token proves (`Verdict`). */
  readonly verify: (token: string | undefined) => Verdict
  /** Calls one dialler may have in flight. */
  readonly maxCalls?: number
  /**
   * Told once per socket, when its dialler first proves itself: the socket's client half, to
   * call that dialler back on (an `Inbound`'s `arrive`), and its session.
   */
  readonly arrived: (half: Channel, session: ProvenSession) => void
}

/** A channel a dialler opened, as the listener serves it (`serveLink`). */
export type LinkChannelOptions = Pick<LinksOptions, "verify" | "maxCalls" | "arrived"> & {
  /** Ends the channel at once; its `close` by default. */
  readonly terminate?: () => void
  /** Told each time the dialler proves itself. */
  readonly authenticated?: () => void
}

/**
 * The listener's end of one link, whatever carries its channel: the channel is split, its server
 * half serving `sessions` to the dialler, its client half handed to `arrived` once the dialler's
 * handshake proved it.
 */
export const serveLink = (
  sessions: Sessions,
  channel: Channel,
  options: LinkChannelOptions,
): Session => {
  const terminate = options.terminate ?? (() => channel.close())
  const halves = split(channel)
  // Whom the dialler first proved itself as: its client half was handed over as that one's.
  let first: string | undefined
  return serveChannel(sessions, halves.server, {
    verify: options.verify,
    maxCalls: options.maxCalls ?? 32,
    terminate,
    authenticated: (proven) => {
      options.authenticated?.()
      const who = JSON.stringify(proven.principal)
      if (first === undefined) {
        first = who
        return options.arrived(halves.client, proven)
      }
      // A channel stays whom it was handed over as: proving itself as another ends it.
      if (who !== first) terminate()
    },
  })
}

/**
 * The listener's end of links: a socket server on `path` whose every socket is a link
 * (`serveLink`). Pass `upgrade` an HTTP server's upgrade requests on that path.
 */
export const serveLinks = (sessions: Sessions, options: LinksOptions) =>
  socketServer(options, ({ channel, authenticated, ending }) => {
    const session = serveLink(sessions, channel, {
      verify: options.verify,
      arrived: options.arrived,
      ...(options.maxCalls !== undefined && { maxCalls: options.maxCalls }),
      terminate: () => channel.terminate(),
      authenticated,
    })
    ending(() => sessions.close(session))
  })
