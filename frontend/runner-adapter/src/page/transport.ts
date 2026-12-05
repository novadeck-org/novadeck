import type { RunnerErrorCode } from "@novadeck/runner-client"
import { WireError } from "@novadeck/wire"
import { websocket, type Transport } from "@novadeck/wire/client"

// The page's own runner, reached by the cookie it signed in with: the browser sends it with the
// WebSocket's upgrade, so the handshake carries no token.
export const cookieSocket = (url: string): Transport => websocket(url)

// Another machine, reached by a ticket the page asks its own runner for as each connection opens:
// a ticket is good for one handshake, so a reconnection asks for a new one. The handshake reads
// `token` once `connect` resolves (libraries/wire's connection), which is when it holds the ticket
// just asked for; the page keeps it nowhere else.
export const ticketSocket = (
  url: string | undefined,
  ticket: () => Promise<string | undefined>,
): Transport => {
  let token: string | undefined
  return {
    get token() {
      return token
    },
    async connect(signal) {
      // No address to dial: no ticket is asked for, which would go unused.
      token = url === undefined ? undefined : await ticket()
      if (url === undefined || token === undefined)
        throw new WireError<RunnerErrorCode>("DISCONNECTED", "No ticket to reach it with.")
      return websocket(url).connect(signal)
    },
  }
}

// The address of the runner that served the page: its device address beside the page, over
// `wss:` where the page came over `https:`.
export const pageRunnerUrl = (page: Pick<Location, "href">): string => {
  const url = new URL("api/rpc", page.href)
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:"
  url.hash = ""
  url.search = ""
  return url.toString()
}
