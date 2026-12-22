// The sockets this computer opens to a relay: the tunnel's own, and those it joins another through.
import type { ClientRequestArgs } from "node:http"
import type { LookupFunction } from "node:net"

import { WebSocket, type ClientOptions } from "ws"

/**
 * How the runner dials the relay: a `ws` socket with these request headers, its control socket
 * a data socket for a phone,
 * or a guest socket to another computer.
 */
export type TunnelSocket = (
  url: string,
  headers: Record<string, string>,
  kind: "control" | "data" | "guest",
) => WebSocket

// How long a socket has to open.
const openMs = 10_000
// The largest message the relay may send (`ws` closes the socket with 1009 past it): a line on the
// control socket, where the relay's own cap is 256 bytes and unknown lines are room to grow; one
// channel message, at most 65,535 bytes, on a data socket (contract 1, §1.4, §1.7).
const maxPayload = { control: 4 * 1024, data: 64 * 1024, guest: 64 * 1024 } as const

// Every `<slot>.localhost`, as a local relay names its slots, is this computer: Node's resolver
// doesn't say so on every system.
const localLookup: LookupFunction = (hostname, options, callback) => {
  const local = hostname === "localhost" || hostname.endsWith(".localhost")
  void import("node:dns").then(({ lookup }) =>
    lookup(local ? "127.0.0.1" : hostname, options, callback as never),
  )
}

// A relay's close frame is acted on at once: on Cloudflare the TCP connection can linger ~10 s
// after it (contract 1 draft 3), and `ws` would wait 30 s to call it closed.
const closeMs = 2_000

/** The relay sockets the tunnel opens: its control socket and the library's data dials. */
export const relaySocket: TunnelSocket = (url, headers, kind) => {
  // `closeTimeout` is ws 8's, which its types don't name yet.
  const options: ClientOptions & ClientRequestArgs & { readonly closeTimeout: number } = {
    headers,
    lookup: localLookup,
    handshakeTimeout: openMs,
    closeTimeout: closeMs,
    // The channel is encrypted: compressing it costs CPU and saves nothing (as the library's wsDial).
    // This is the library's wsDial on purpose: Node's global WebSocket hears a relay-passed close
    // ~10 s late on Cloudflare.
    perMessageDeflate: false,
    maxPayload: maxPayload[kind],
  }
  return new WebSocket(url, options)
}
