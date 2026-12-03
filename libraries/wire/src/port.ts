import type { RPCHandler } from "@orpc/server/message-port"

import type { Channel } from "./channel.js"
import { positive } from "./limits.js"
import { serveChannel } from "./serve.js"
import type { Sessions } from "./sessions.js"

/** A port to serve one client over: a DOM `MessagePort` or Electron's `MessagePortMain`. */
export type ServedPort = Parameters<RPCHandler<object>["upgrade"]>[0] & {
  start?(): void
  close(): void
}

const onClose = (port: ServedPort, listener: () => void): void => {
  if ("addEventListener" in port) port.addEventListener("close", listener)
  else if ("on" in port) port.on("close", listener)
}

const onMessage = (port: ServedPort, listener: (data: unknown) => void): void => {
  if ("addEventListener" in port) port.addEventListener("message", (event) => listener(event.data))
  else if ("on" in port)
    port.on("message", (event: { data?: unknown } | undefined) => listener(event?.data))
}

// The port as a channel, which closes when either end closes it.
const portOf = (port: ServedPort): Channel => {
  let open = true
  let settle: (() => void) | undefined
  const closed = new Promise<void>((resolve) => {
    settle = () => {
      open = false
      resolve()
    }
  })
  onClose(port, () => settle?.())
  return {
    get open() {
      return open
    },
    send: (message) => port.postMessage(message),
    listen: (receive) => {
      onMessage(port, receive)
      port.start?.()
    },
    closed,
    close: () => {
      port.close()
      settle?.()
    },
  }
}

/**
 * Serves one trusted client over a MessagePort, such as an Electron renderer's port to a
 * utility process. Holding the port is the credential, so the handshake needs no token.
 * Returns a function that ends the session and closes the port.
 */
export const servePort = (
  sessions: Sessions,
  port: ServedPort,
  options: {
    /**
     * Calls the client may have in flight. A trusted client may keep many busy at once, such
     * as a desktop app's acknowledgements, input and saves across all its terminals; the
     * bound only stops a runaway one from queueing unbounded work.
     */
    readonly maxCalls?: number
  } = {},
): (() => void) => {
  const maxCalls = positive("maxCalls", options.maxCalls ?? 1024)
  const channel = portOf(port)
  const session = serveChannel(sessions, channel, { verify: () => true, maxCalls })
  return () => {
    sessions.close(session)
    channel.close()
  }
}
