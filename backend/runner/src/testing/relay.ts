import { randomBytes } from "node:crypto"
import { once } from "node:events"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"

import { WebSocket, WebSocketServer } from "ws"

import type { Resources } from "./resources.js"

/** Local relay discovery, admission and an opaque data splice. The actual released
 * host and guest libraries perform the end-to-end handshake and device proof. */
export const poolRelay = async (resources: Resources, initial: "r1" | "r2" = "r2") => {
  let protocol = initial
  let control: WebSocket | undefined
  const reads: string[] = []
  const controls: string[] = []
  const waiting = new Map<string, { socket: WebSocket; knock: string }>()
  const server = createServer((request, response) => {
    reads.push(request.url!)
    response.setHeader("Content-Type", "application/json")
    response.end(
      JSON.stringify({
        relay: "novadeck-link",
        protocols: [protocol],
        ...(protocol === "r2" && { maxHosts: 16 }),
        channels: [1, 2],
        mode: "open",
        layout: "single",
        slot: null,
        time: Date.now(),
      }),
    )
  })
  const sockets = new WebSocketServer({ server })
  resources.defer(
    () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets.clients) socket.terminate()
        sockets.close(() => server.close(() => resolve()))
      }),
  )
  sockets.on("connection", (socket, request) => {
    if (request.url === `/${protocol}/host`) {
      controls.push(request.url)
      control = socket
      socket.on("message", (data, binary) => {
        if (!binary && data.toString() === "ping") socket.send("pong")
      })
      socket.send("admitted")
      return
    }
    if (request.url === `/${protocol}/data`) {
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
    if (request.url !== `/${protocol}/guest`) return socket.close(4003, "wrong-protocol")
    socket.on("message", (data, binary) => {
      const [word, knock] = data.toString().split(" ")
      if (
        binary ||
        (word !== "open" && word !== "knock") ||
        !knock ||
        control?.readyState !== WebSocket.OPEN
      )
        return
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
    upgrade: () => (protocol = "r2"),
  }
}
