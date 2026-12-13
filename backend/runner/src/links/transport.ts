import { checkServerIdentity, TLSSocket } from "node:tls"

import type { WebSocket } from "ws"

/** Evidence from the opened socket, never an advertised address or forwarding header. */
export const verifiedWss = (socket: WebSocket): boolean => {
  try {
    const url = new URL(socket.url)
    if (url.protocol !== "wss:" || !("_socket" in socket)) return false
    // eslint-disable-next-line no-underscore-dangle -- ws exposes the actual TLS socket here.
    const tls = socket._socket
    if (!(tls instanceof TLSSocket) || !tls.authorized) return false
    // Check again ourselves: a caller's socket options may replace checkServerIdentity.
    const hostname = url.hostname.replace(/^\[|\]$/g, "")
    return checkServerIdentity(hostname, tls.getPeerCertificate()) === undefined
  } catch {
    return false
  }
}
