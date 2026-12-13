import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"

import { WebSocket, WebSocketServer } from "ws"

import type { Resources } from "./resources.js"

/** Local relay discovery, admission and an opaque data splice. The actual released
 * host and guest libraries perform the end-to-end handshake and device proof. */
export const poolRelay = async (resources: Resources, initial: "outdated" | "v1" = "v1") => {
  let supported = initial === "v1"
  let control: WebSocket | undefined
  const reads: string[] = []
  const controls: string[] = []
  const waiting = new Map<string, { socket: WebSocket; knock: string }>()
  const server = createServer((request, response) => {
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
        slot: null,
        time: Date.now(),
      }),
    )
  })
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
      guest.socket.send(`ready host=${guest.knock} rate=10485760 burst=10485760 cap=10485760`)
      return
    }
    if (request.url !== "/v1/guest") return socket.close(4003, "wrong-protocol")
    socket.on("message", (data, binary) => {
      const [word, knock] = data.toString().split(" ")
      if (binary || word !== "open" || !knock || control?.readyState !== WebSocket.OPEN) return
      const token = randomBytes(32).toString("base64url")
      waiting.set(token, { socket, knock })
      control.send(`open ${token}`)
    })
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    reads,
    controls,
    upgrade: () => {
      supported = true
    },
  }
}
