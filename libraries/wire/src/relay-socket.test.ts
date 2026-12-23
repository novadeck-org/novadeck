import type { AddressInfo } from "node:net"

import { describe, expect, it, onTestFinished, vi } from "vitest"
import { WebSocketServer, type WebSocket } from "ws"

import { otherServer } from "./link.js"
import { relaySocket, type RelayOutcome } from "./relay-socket.js"
import { fakeChannel } from "./testing.js"

const runner = "6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f"
const guards = { sendBudgetBytes: 1024 * 1024, heartbeatMs: 60_000 }

const handshake = (extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    i: "0",
    p: { u: "/wire/handshake", b: { json: { protocolVersion: 36, token: "page's", ...extra } } },
  })

const answer = (json: unknown, status = 200) =>
  JSON.stringify({ i: "0", p: { ...(status !== 200 && { s: status }), b: { json } } })

const proof = (id = runner) =>
  answer({ epoch: "e", protocolVersion: 37, server: { id, name: "vps" } })

// A server on a free local port, and the sockets that reached it.
const serve = async () => {
  const server = new WebSocketServer({ host: "127.0.0.1", port: 0 })
  await new Promise((resolve) => server.once("listening", resolve))
  const received: (string | Uint8Array)[] = []
  const sockets: WebSocket[] = []
  server.on("connection", (socket) => {
    sockets.push(socket)
    socket.on("message", (data, binary) =>
      received.push(binary ? new Uint8Array(data as Buffer) : data.toString()),
    )
  })
  onTestFinished(() => void server.close())
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/api/rpc`
  return { url, received, sockets, server }
}

const relay = async (options: { bufferBytes?: number } = {}) => {
  const far = await serve()
  const page = fakeChannel()
  const outcomes: RelayOutcome[] = []
  const handle = relaySocket({
    ...guards,
    ...options,
    page: page.channel,
    url: far.url,
    token: "minted",
    server: runner,
    maxPayloadBytes: 256 * 1024,
    outcome: (outcome) => outcomes.push(outcome),
  })
  onTestFinished(() => handle.close())
  return { ...far, page, outcomes, handle }
}

// A server answers the handshake, so a test does once it has it: an answer sent as the socket
// connects can land with the upgrade, before anyone listens, and is lost.
const handshaken = (received: readonly unknown[]) =>
  vi.waitFor(() => expect(received).toHaveLength(1))

describe("relaySocket", () => {
  it("sets the token in the page's handshake, over any the page sent", async () => {
    const { page, received } = await relay()
    page.receive(handshake())
    await vi.waitFor(() => expect(received).toHaveLength(1))
    const sent = JSON.parse(received[0] as string)
    expect(sent.p.b.json).toEqual({ protocolVersion: 36, token: "minted" })
    expect(sent.p.u).toBe("/wire/handshake")
  })

  it("passes every other frame untouched, text and binary, both ways", async () => {
    const { page, received, sockets } = await relay()
    const call = JSON.stringify({ i: "1", p: { u: "/projects/list", b: { json: null } } })
    const bytes = Uint8Array.from([1, 2, 255, 3])
    page.receive(call)
    page.receive(bytes)
    await vi.waitFor(() => expect(received).toHaveLength(2))
    expect(received[0]).toBe(call)
    expect(received[1]).toEqual(bytes)

    sockets[0]!.send("hello")
    sockets[0]!.send(bytes)
    await vi.waitFor(() => expect(page.sent).toHaveLength(2))
    expect(page.sent[0]).toBe("hello")
    expect(page.sent[1]).toEqual(bytes)
  })

  it("buffers the page's frames until the socket opens, then flushes them in order", async () => {
    const { page, received } = await relay()
    page.receive(handshake())
    page.receive("second")
    page.receive("third")
    await vi.waitFor(() => expect(received).toHaveLength(3))
    expect(received.slice(1)).toEqual(["second", "third"])
  })

  it("ends both ends when the buffer overflows", async () => {
    const { page, outcomes } = await relay({ bufferBytes: 10 })
    page.receive("x".repeat(20))
    await vi.waitFor(() => expect(outcomes).toEqual([{ type: "failed" }]))
    expect(page.channel.open).toBe(false)
  })

  it("reports a proven server, and forwards its answer", async () => {
    const { page, received, sockets, outcomes } = await relay()
    page.receive(handshake())
    await handshaken(received)
    sockets[0]!.send(proof())
    await vi.waitFor(() => expect(outcomes).toEqual([{ type: "proven" }]))
    expect(page.sent).toEqual([proof()])
  })

  it("closes both ends on another server's answer, telling the page nothing of it", async () => {
    const { page, received, sockets, outcomes } = await relay()
    page.receive(handshake())
    await handshaken(received)
    sockets[0]!.send(proof("0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a"))
    await vi.waitFor(() => expect(outcomes).toEqual([{ type: otherServer }]))
    expect(page.sent).toEqual([])
    expect(page.channel.open).toBe(false)
  })

  it.each([
    ["revoked", { type: "refused", reason: "revoked" }],
    [undefined, { type: "refused" }],
  ])("reports a refused credential, reason %s", async (reason, expected) => {
    const { page, received, sockets, outcomes } = await relay()
    page.receive(handshake())
    await handshaken(received)
    const data = reason === undefined ? undefined : { reason }
    const refusal = answer(
      { defined: true, code: "UNAUTHORIZED", status: 401, message: "no", data },
      401,
    )
    sockets[0]!.send(refusal)
    await vi.waitFor(() => expect(outcomes).toEqual([expected]))
    expect(page.sent).toEqual([refusal])
  })

  it("reports a server that finds the page's client too old or too new", async () => {
    const { page, received, sockets, outcomes } = await relay()
    page.receive(handshake())
    await handshaken(received)
    sockets[0]!.send(
      answer({ defined: true, code: "INCOMPATIBLE_PROTOCOL", status: 409, message: "old" }, 409),
    )
    await vi.waitFor(() => expect(outcomes).toEqual([{ type: "incompatible" }]))
  })

  it("closes the socket when the page closes, and the page when the socket closes", async () => {
    const first = await relay()
    first.page.receive("hi")
    await vi.waitFor(() => expect(first.sockets).toHaveLength(1))
    const closed = new Promise((resolve) => first.sockets[0]!.once("close", resolve))
    first.page.drop()
    await closed

    const second = await relay()
    second.page.receive("hi")
    await vi.waitFor(() => expect(second.sockets).toHaveLength(1))
    second.sockets[0]!.close()
    await vi.waitFor(() => expect(second.page.channel.open).toBe(false))
    expect(second.outcomes).toEqual([{ type: "failed" }])
  })

  it("reports a failure when nothing answers at the address", async () => {
    const page = fakeChannel()
    const outcomes: RelayOutcome[] = []
    relaySocket({
      ...guards,
      page: page.channel,
      url: "ws://127.0.0.1:1/api/rpc",
      token: "minted",
      server: runner,
      maxPayloadBytes: 1024,
      outcome: (outcome) => outcomes.push(outcome),
    })
    await vi.waitFor(() => expect(outcomes).toEqual([{ type: "failed" }]))
    expect(page.channel.open).toBe(false)
  })
})
