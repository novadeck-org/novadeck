import { randomBytes } from "node:crypto"
import dns from "node:dns"
import { once } from "node:events"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { createServer as createSecureServer } from "node:https"
import type { AddressInfo } from "node:net"
import { getCACertificates, setDefaultCACertificates } from "node:tls"

import { WebSocket, WebSocketServer } from "ws"

import { cert, key } from "../links/transport.fixture.js"
import { slotOf } from "../tunnel/keys.js"
import type { Resources } from "./resources.js"

// Who an admission says the computer is (novadeck-link's PROTOCOL.md, §1.4): its slot, by the
// slot key's 32 bytes at 2; its run, 16 at 54; its own key's knock, 32 at 70; and the slot it
// would take a relay with one slot over from.
const admitted = (header: string | string[] | undefined) => {
  if (typeof header !== "string") return undefined
  const bytes = Buffer.from(header, "base64url")
  const from = bytes[102] ?? 0
  return {
    slot: slotOf(bytes.subarray(2, 34)),
    instance: bytes.subarray(54, 70).toString("base64url"),
    knock: bytes.subarray(70, 102).toString("base64url"),
    ...(bytes[1] === 1 && { expected: from ? bytes.subarray(103, 103 + from).toString() : null }),
  }
}

export type TestRelayOptions = {
  /** Over TLS, as a pool needs: this process trusts its certificate while the test runs. */
  readonly secure?: boolean
  /** A host name for each slot, as Novadeck's relay has; else one for the one slot it serves. */
  readonly wildcard?: boolean
  /** The channel versions its phone page speaks. */
  readonly channels?: readonly number[]
}

/** Local relay discovery, admission and an opaque data splice. The actual released
 * host and guest libraries perform the end-to-end handshake and device proof. */
export const poolRelay = async (
  resources: Resources,
  initial: "outdated" | "v1" = "v1",
  { secure = false, wildcard = false, channels = [2] }: TestRelayOptions = {},
) => {
  if (wildcard) {
    // Not every system's resolver knows `<slot>.relay.localhost` for this computer.
    const { lookup } = dns
    dns.lookup = ((hostname: string, options: dns.LookupOptions, callback: never) =>
      lookup(
        hostname.endsWith(".localhost") ? "127.0.0.1" : hostname,
        options,
        callback,
      )) as typeof dns.lookup
    resources.defer(() => {
      dns.lookup = lookup
    })
  }
  if (secure) {
    const trusted = getCACertificates("default")
    setDefaultCACertificates([...trusted, cert])
    resources.defer(() => setDefaultCACertificates(trusted))
  }
  let supported = initial === "v1"
  // Each computer's control socket, by its key's knock, as a guest asks for it.
  const hosts = new Map<string, { readonly socket: WebSocket; readonly instance: string }>()
  const seat = (host: string | undefined, knock: string) =>
    `${wildcard ? host?.split(".")[0] : bound} ${knock}`
  // The one slot it serves, where it has one host name.
  let bound: string | null = null
  const reads: string[] = []
  const controls: string[] = []
  const waiting = new Map<string, { socket: WebSocket; knock: string }>()
  const answer = (request: IncomingMessage, response: ServerResponse) => {
    reads.push(request.url!)
    if (wildcard && request.headers.host!.startsWith("relay."))
      return void response
        .writeHead(404, { "Novadeck-Tunnel-Reason": "not-a-slot" })
        .end("not-a-slot")
    if (request.url !== "/version" && (!supported || request.url !== "/v1/state")) {
      response.writeHead(404, { "Novadeck-Tunnel-Reason": "not-found" }).end("not-found")
      return
    }
    response.setHeader("Content-Type", "application/json")
    response.end(
      JSON.stringify({
        relay: "novadeck-link",
        protocols: supported ? ["v1"] : ["r1", "r2"],
        maxHosts: 16,
        channels,
        mode: "open",
        layout: wildcard ? "wildcard" : "single",
        slot: wildcard ? null : bound,
        configured: true,
        rate: 10_485_760,
        burst: 10_485_760,
        time: Date.now(),
      }),
    )
  }
  const server = secure ? createSecureServer({ cert, key }, answer) : createServer(answer)
  const sockets = new WebSocketServer({
    server,
    verifyClient: ({ req }, done) => {
      // A relay with one slot keeps to it, unless asked to move from that very one.
      const who = wildcard ? undefined : admitted(req.headers["novadeck-tunnel-admit"])
      if (who && bound !== null && bound !== who.slot && who.expected !== bound) {
        const [status, reason] =
          who.expected === undefined
            ? ([403, "not-this-relay"] as const)
            : ([409, "conflict"] as const)
        return done(false, status, reason, { "Novadeck-Tunnel-Reason": reason })
      }
      if (supported) done(true)
      else done(false, 404, "not-found", { "Novadeck-Tunnel-Reason": "not-found" })
    },
  })
  resources.defer(
    () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets.clients) socket.terminate()
        sockets.close(() => server.close(() => resolve()))
      }),
  )
  sockets.on("connection", (socket, request) => {
    if (request.url === "/v1/host") {
      controls.push(request.url)
      const who = admitted(request.headers["novadeck-tunnel-admit"])
      if (who !== undefined) {
        if (!wildcard && bound !== who.slot) {
          for (const { socket: old } of hosts.values()) old.close(4003, "rebound")
          hosts.clear()
          bound = who.slot
        }
        const at = seat(request.headers.host, who.knock)
        const before = hosts.get(at)
        hosts.set(at, { socket, instance: who.instance })
        if (before?.instance === who.instance) before.socket.close(1000, "superseded")
        else before?.socket.close(4004, "replaced")
        socket.once("close", () => {
          if (hosts.get(at)?.socket === socket) hosts.delete(at)
        })
      }
      socket.on("message", (data, binary) => {
        if (!binary && data.toString() === "ping") socket.send("pong")
      })
      socket.send("admitted")
      return
    }
    if (request.url === "/v1/data") {
      const token = request.headers["novadeck-tunnel-pair"]
      const guest = typeof token === "string" ? waiting.get(token) : undefined
      if (!guest) return socket.close(4006, "unknown-pair")
      waiting.delete(token as string)
      for (const [one, other] of [
        [socket, guest.socket],
        [guest.socket, socket],
      ] as const) {
        one.on("message", (data, binary) => {
          if (binary && other.readyState === WebSocket.OPEN) other.send(data, { binary: true })
        })
        one.once("close", (code, reason) => {
          if (other.readyState === WebSocket.OPEN)
            other.close(code === 1005 ? 1000 : code, reason.toString())
        })
      }
      socket.send("ready rate=10485760 burst=10485760 cap=10485760")
      guest.socket.send(`ready host=${guest.knock}`)
      return
    }
    if (request.url !== "/v1/guest") return socket.close(4003, "wrong-protocol")
    socket.on("message", (data, binary) => {
      const [word, knock] = data.toString().split(" ")
      if (binary || word !== "open" || !knock) return
      const asked = hosts.get(seat(request.headers.host, knock))?.socket
      if (asked?.readyState !== WebSocket.OPEN) return
      const token = randomBytes(32).toString("base64url")
      waiting.set(token, { socket, knock })
      asked.send(`open ${token}`)
    })
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  return {
    url: `${secure ? "https" : "http"}://${wildcard ? "relay.localhost" : "127.0.0.1"}:${(server.address() as AddressInfo).port}`,
    reads,
    controls,
    upgrade: () => {
      supported = true
    },
  }
}
