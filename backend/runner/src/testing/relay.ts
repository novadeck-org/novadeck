import { randomBytes } from "node:crypto"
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
// slot key's 32 bytes at 2, and its own key's knock, 32 bytes at 70.
const admitted = (header: string | string[] | undefined) => {
  if (typeof header !== "string") return undefined
  const bytes = Buffer.from(header, "base64url")
  return {
    slot: slotOf(bytes.subarray(2, 34)),
    knock: bytes.subarray(70, 102).toString("base64url"),
  }
}

/** Local relay discovery, admission and an opaque data splice. The actual released
 * host and guest libraries perform the end-to-end handshake and device proof. */
export const poolRelay = async (
  resources: Resources,
  initial: "outdated" | "v1" = "v1",
  /** Over TLS, as a pool needs: this process trusts its certificate while the test runs. */
  secure = false,
) => {
  if (secure) {
    const trusted = getCACertificates("default")
    setDefaultCACertificates([...trusted, cert])
    resources.defer(() => setDefaultCACertificates(trusted))
  }
  let supported = initial === "v1"
  let control: WebSocket | undefined
  // Each computer's control socket, by its key's knock, as a guest asks for it.
  const hosts = new Map<string, WebSocket>()
  // The one slot it serves: the last admitted.
  let bound: string | null = null
  const reads: string[] = []
  const controls: string[] = []
  const waiting = new Map<string, { socket: WebSocket; knock: string }>()
  const answer = (request: IncomingMessage, response: ServerResponse) => {
    reads.push(request.url!)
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
        channels: [2],
        mode: "open",
        layout: "single",
        slot: bound,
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
    verifyClient: (_info, done) => {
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
      control = socket
      const who = admitted(request.headers["novadeck-tunnel-admit"])
      if (who !== undefined) {
        bound = who.slot
        hosts.set(who.knock, socket)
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
      const asked = hosts.get(knock) ?? control
      if (asked?.readyState !== WebSocket.OPEN) return
      const token = randomBytes(32).toString("base64url")
      waiting.set(token, { socket, knock })
      asked.send(`open ${token}`)
    })
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  return {
    url: `${secure ? "https" : "http"}://127.0.0.1:${(server.address() as AddressInfo).port}`,
    reads,
    controls,
    upgrade: () => {
      supported = true
    },
  }
}
