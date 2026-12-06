import type { RunnerErrorCode } from "@novadeck/runner-client"
import { WireError } from "@novadeck/wire"
import { websocket, type Transport } from "@novadeck/wire/client"

// The page's own runner, reached by the cookie it signed in with: the browser sends it with the
// WebSocket's upgrade, so the handshake carries no token.
export const cookieSocket = (url: string): Transport => websocket(url)

// How long the page waits for its own runner to answer a ticket: that runner asks the other
// machine over their link (up to 15 s), so a little more.
export const ticketWaitMs = 20_000

// Another machine, reached by a ticket the page asks its own runner for as each connection opens:
// a ticket is good for one handshake, so a reconnection asks for a new one. It is asked for in
// `prepare`, on its own time (`ticketWaitMs`), so a slow own runner doesn't eat the other
// machine's handshake time; the handshake reads `token` once `connect` resolves (libraries/wire's
// connection). The page keeps it nowhere else.
export const ticketSocket = (
  url: string | undefined,
  ticket: () => Promise<string | undefined>,
  waitMs = ticketWaitMs,
): Transport => {
  let token: string | undefined
  return {
    get token() {
      return token
    },
    async prepare(signal) {
      token = undefined
      // No address to dial: no ticket is asked for, which would go unused.
      if (url === undefined) return
      const bound = AbortSignal.any([signal, AbortSignal.timeout(waitMs)])
      token = await new Promise<string | undefined>((resolve, reject) => {
        const gaveUp = () =>
          reject(
            signal.aborted
              ? signal.reason
              : new WireError<RunnerErrorCode>("DISCONNECTED", "No ticket came in time."),
          )
        if (bound.aborted) return gaveUp()
        bound.addEventListener("abort", gaveUp, { once: true })
        ticket().then(
          (given) => {
            bound.removeEventListener("abort", gaveUp)
            resolve(given)
          },
          (error: unknown) => {
            bound.removeEventListener("abort", gaveUp)
            reject(error)
          },
        )
      })
    },
    async connect(signal) {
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
