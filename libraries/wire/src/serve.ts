import { StandardRPCHandler } from "@orpc/server/standard"
import { createServerPeerHandleRequestFn } from "@orpc/server/standard-peer"
import { ServerPeer } from "@orpc/standard-server-peer"

import type { Channel } from "./channel.js"
import { positive } from "./limits.js"
import type { ProvenSession, Session, Sessions, Verdict } from "./sessions.js"

export type ServeChannelOptions = {
  /** What the handshake's token proves (`Verdict`); a trusted channel accepts any, even none. */
  readonly verify: (token: string | undefined) => Verdict
  /** Calls the client may have in flight; beyond it, calls fail with `RESOURCE_LIMIT`. */
  readonly maxCalls: number
  /** Told each time the session's handshake proves it, the first time and any later one. */
  readonly authenticated?: (session: ProvenSession) => void
  /**
   * Ends the channel at once, as when a newer connection of its client takes over from one
   * that may be dead; `channel.close()` by default.
   */
  readonly terminate?: () => void
  /** The browser origin the channel came from (`Session.origin`), where it says one. */
  readonly origin?: string | undefined
}

// What oRPC's peer hands over to send, as a channel sends it.
const sendable = (
  message: string | ArrayBufferLike | Uint8Array,
): string | Uint8Array<ArrayBuffer> =>
  typeof message === "string"
    ? message
    : Uint8Array.from(message instanceof Uint8Array ? message : new Uint8Array(message))

/**
 * Serves `sessions` to the one client at the far end of a channel: a WebSocket, a port, or a
 * link's half of one. One session for the channel's life, ended when the channel closes; ending
 * the session (a newer connection of its client taking over, a revoke) closes the channel. A
 * message the server can't read is told to the sessions' `failed`, and the next is served as ever.
 */
export const serveChannel = (
  sessions: Sessions,
  channel: Channel,
  options: ServeChannelOptions,
): Session => {
  const { verify, authenticated, terminate = () => channel.close() } = options
  const session: Session = sessions.open({
    verify,
    terminate,
    authenticated: () => authenticated?.(session as ProvenSession),
    maxCalls: positive("maxCalls", options.maxCalls),
    ...(options.origin !== undefined && { origin: options.origin }),
  })
  const peer = new ServerPeer((message) => {
    if (channel.open) channel.send(sendable(message))
  })
  const handle = createServerPeerHandleRequestFn(new StandardRPCHandler(sessions.router, {}), {
    context: { session },
  })
  // Not awaited: each call's answer, or its whole stream, is awaited inside, and calls run at once.
  channel.listen((data) => {
    peer
      .message(data as string | ArrayBuffer | Uint8Array, handle)
      .catch((error: unknown) => sessions.failed([], error))
  })
  void channel.closed.then(() => {
    peer.close()
    sessions.close(session)
  })
  return session
}
