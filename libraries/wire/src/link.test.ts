import { once } from "node:events"
import { createServer, type IncomingMessage } from "node:http"
import type { AddressInfo, LookupFunction } from "node:net"
import type { Duplex } from "node:stream"

import { eventIterator, oc, type } from "@orpc/contract"
import { implement, ORPCError } from "@orpc/server"
import { describe, expect, it, onTestFinished, vi } from "vitest"
import { WebSocket, WebSocketServer } from "ws"

import { socketChannel } from "./channel.js"
import { connect, keep, type Wire } from "./connection.js"
import { split } from "./duplex.js"
import { refusalOf } from "./errors.js"
import { follow } from "./follow.js"
import { wireContract } from "./handshake.js"
import { dial, inbound, otherServer, serveLinks, type DialOptions } from "./link.js"
import { serveChannel } from "./serve.js"
import { createSessions, type SessionContext, type Verdict } from "./sessions.js"
import { sleep } from "./sleep.js"
import { guardSocket } from "./socket.js"
import { createWireClient } from "./wire-client.js"

type Hello = { readonly name: string; readonly caller: string | undefined }
type Tick = { readonly from: string; readonly n: number; readonly pad?: string }

// One contract both servers serve, with one procedure only revision 3 has.
const contract = {
  ...wireContract,
  link: {
    hello: oc.input(type<void>()).output(type<Hello>()),
    ticks: oc
      .input(type<{ readonly to: number; readonly everyMs?: number; readonly padBytes?: number }>())
      .output(eventIterator(type<Tick>())),
    // Answers by calling the caller back on the same socket, inside the call: one hop.
    back: oc.input(type<void>()).output(type<{ readonly mine: string; readonly theirs: Hello }>()),
    fresh: oc.meta({ since: 3 }).input(type<void>()).output(type<string>()),
  },
}
type Link = typeof contract

const ids = {
  A: "0b6e6c55-3c55-4f0e-8d0b-6c1a6d3e5a01",
  B: "0b6e6c55-3c55-4f0e-8d0b-6c1a6d3e5a02",
}
const credential = "ndl_link-credential-of-a-for-tests-only-xxxxxxxx"
// A heartbeat no slow machine misses; the heartbeat's own test shortens it.
const guards = { sendBudgetBytes: 1024 * 1024, heartbeatMs: 30_000, maxPayloadBytes: 1024 * 1024 }

// One server: its sessions, what the other may call, and once linked, its wire to the other.
const runner = (name: "A" | "B", revision: number) => {
  const own: { wire?: Wire<Link> } = {}
  const { wire: _, ...app } = contract
  const api = implement(app).$context<SessionContext>()
  const sessions = createSessions({
    revision,
    oldestClient: 1,
    server: { id: ids[name], name },
    router: api.router({
      link: {
        hello: api.link.hello.handler(({ context }) => {
          const { principal } = context.session
          return {
            name,
            caller: principal && "link" in principal ? principal.link.name : undefined,
          }
        }),
        ticks: api.link.ticks.handler(async function* ({ input, signal }) {
          const pad = input.padBytes ? "x".repeat(input.padBytes) : undefined
          for (let n = 0; n < input.to; n += 1) {
            // eslint-disable-next-line no-await-in-loop -- Paced.
            if (input.everyMs) await sleep(input.everyMs, signal ?? new AbortController().signal)
            yield { from: name, n, ...(pad !== undefined && { pad }) }
          }
        }),
        back: api.link.back.handler(async () => {
          if (own.wire === undefined) throw new ORPCError("UNAVAILABLE")
          const theirs = await own.wire.session().client.link.hello()
          return { mine: name, theirs }
        }),
        fresh: api.link.fresh.handler(() => `fresh from ${name}`),
      },
    }),
  })
  return { name, revision, sessions, own }
}

// The other server, as a link principal.
const linkOf = (name: "A" | "B"): Verdict => ({ link: { runnerId: ids[name], name } })

type Linked = {
  readonly revisionA?: number
  readonly revisionB?: number
  readonly sendBudgetBytes?: number
  readonly heartbeatMs?: number
  // What B makes of A's credential.
  readonly verify?: (token: string | undefined) => Verdict
  // Whom A expects to answer.
  readonly server?: string
  // Where A dials, and how its host name resolves.
  readonly host?: string
  readonly lookup?: LookupFunction
}

// B can be reached and listens; A dials it. Each serves the other on its half of the one socket
// and calls the other's on the other half, through `keep`.
const linked = async (options: Linked = {}) => {
  const A = runner("A", options.revisionA ?? 3)
  const B = runner("B", options.revisionB ?? 2)
  const socketsA: WebSocket[] = []
  // The halves A served B on.
  const served: unknown[] = []
  const requests: IncomingMessage[] = []
  // The TCP sockets B's HTTP server upgraded: B's end of each link socket.
  const upgraded: Duplex[] = []
  const toA = inbound()
  const verify = options.verify ?? ((token) => token === credential && linkOf("A"))
  const listener = serveLinks(B.sessions, {
    path: "/link",
    origins: [],
    verify: (token) => verify(token),
    ...guards,
    ...(options.sendBudgetBytes !== undefined && { sendBudgetBytes: options.sendBudgetBytes }),
    ...(options.heartbeatMs !== undefined && { heartbeatMs: options.heartbeatMs }),
    arrived: (half) => toA.arrive(half),
  })
  const http = createServer()
  http.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    requests.push(request)
    upgraded.push(socket)
    listener.upgrade(request, socket, head)
  })
  http.listen(0, "127.0.0.1")
  await once(http, "listening")
  const port = (http.address() as AddressInfo).port
  const url = `ws://${options.host ?? "127.0.0.1"}:${port}/link`
  const dialling: DialOptions = {
    token: credential,
    ...guards,
    ...(options.heartbeatMs !== undefined && { heartbeatMs: options.heartbeatMs }),
    ...(options.server !== undefined ? { server: options.server } : { server: ids.B }),
    ...(options.lookup !== undefined && { socket: { lookup: options.lookup } }),
    // The listener's calls come back on a socket A opened itself: they are the link's.
    serve: (half) => {
      served.push(half)
      serveChannel(A.sessions, half, { verify: () => linkOf("B"), maxCalls: 32 })
    },
    opened: (socket) => socketsA.push(socket),
  }
  A.own.wire = keep({
    contract,
    transport: dial(url, dialling),
    revision: A.revision,
    oldestServer: 1,
    retryDelay: () => 50,
  })
  // B calls back on the socket A dialled, once A proved itself; it never dials.
  B.own.wire = keep({
    contract,
    transport: toA,
    revision: B.revision,
    oldestServer: 1,
    retryDelay: () => 0,
    timeoutMs: 60_000,
  })
  onTestFinished(async () => {
    A.own.wire?.close()
    B.own.wire?.close()
    await listener.close()
    http.close()
  })
  return { A, B, url, port, socketsA, upgraded, requests, served }
}

// Waits for a live session of a kept wire.
const live = async (wire: Wire<Link> | undefined) => {
  for (;;) {
    // eslint-disable-next-line no-await-in-loop -- Waits out reconnections.
    const session = await wire!.ready()
    if (session?.channel.open) return session
  }
}

const drain = async (stream: AsyncIterable<Tick>) => {
  const seen: Tick[] = []
  for await (const tick of stream) seen.push(tick)
  return seen
}

describe("a link", () => {
  it("serves and calls both ways at once on one socket: calls, streams and a call back inside a call", async () => {
    const { A, B } = await linked()
    const a = (await live(A.own.wire)).client
    const b = (await live(B.own.wire)).client
    // Everything at once, interleaved on the one socket, where both ends' ids start at "0".
    const [fromB, fromA, helloB, helloA, backB, backA, many] = await Promise.all([
      a.link.ticks({ to: 20, everyMs: 2 }).then(drain),
      b.link.ticks({ to: 20, everyMs: 3 }).then(drain),
      a.link.hello(),
      b.link.hello(),
      a.link.back(),
      b.link.back(),
      Promise.all(
        Array.from({ length: 25 }, (_, i) => (i % 2 ? a : b).link.hello().then((h) => h.name)),
      ),
    ])
    expect(fromB.map((t) => `${t.from}${t.n}`)).toEqual(
      Array.from({ length: 20 }, (_, n) => `B${n}`),
    )
    expect(fromA.map((t) => `${t.from}${t.n}`)).toEqual(
      Array.from({ length: 20 }, (_, n) => `A${n}`),
    )
    // Each end's sessions know the other as the link its own side proved.
    expect(helloB).toEqual({ name: "B", caller: "A" })
    expect(helloA).toEqual({ name: "A", caller: "B" })
    expect(backB).toEqual({ mine: "B", theirs: { name: "A", caller: "B" } })
    expect(backA).toEqual({ mine: "A", theirs: { name: "B", caller: "A" } })
    expect(many).toEqual(Array.from({ length: 25 }, (_, i) => (i % 2 ? "B" : "A")))
  })

  it("tells each end the other's revision and identity, and gates its calls by it", async () => {
    const { A, B } = await linked({ revisionA: 3, revisionB: 2 })
    const toB = await live(A.own.wire)
    const toA = await live(B.own.wire)
    expect([toB.revision, toB.server?.name, toA.revision, toA.server?.name]).toEqual([
      2,
      "B",
      3,
      "A",
    ])
    // B is too old for `fresh`: A's client says so without asking. A has it, so B may call it.
    await expect(toB.client.link.fresh()).rejects.toMatchObject({ code: "UNSUPPORTED" })
    await expect(toA.client.link.fresh()).resolves.toBe("fresh from A")
  })

  it("lets the dialler refuse another server than the one it dials, and keeps trying, backing off", async () => {
    const { A, socketsA, served } = await linked({
      server: "0b6e6c55-3c55-4f0e-8d0b-6c1a6d3e5aff",
    })
    await vi.waitFor(() => expect(socketsA.length).toBeGreaterThan(1))
    const { status } = A.own.wire!
    expect(status.value).toMatchObject({ state: "reconnecting" })
    expect(refusalOf((status.value as { error: unknown }).error)).toBe(otherServer)
    // A never served the server that answered: its calls had nowhere to go.
    expect(served).toEqual([])
  })

  it("backs off while the listener refuses the dialler's credential, and links once it takes it", async () => {
    let taken = false
    const { A, B, socketsA } = await linked({
      verify: (token) => taken && token === credential && linkOf("A"),
    })
    await vi.waitFor(() => expect(socketsA.length).toBeGreaterThan(2))
    expect(A.own.wire!.status.value).toMatchObject({
      state: "reconnecting",
      error: { code: "UNAUTHORIZED" },
    })
    taken = true
    await expect((await live(A.own.wire)).client.link.hello()).resolves.toMatchObject({ name: "B" })
    await expect((await live(B.own.wire)).client.link.hello()).resolves.toMatchObject({ name: "A" })
  })

  it("ends both ways when the listener revokes the link, and is refused when it dials again", async () => {
    let revoked = false
    const { A, B } = await linked({
      verify: (token) => !revoked && token === credential && linkOf("A"),
    })
    await live(A.own.wire)
    const toA = await live(B.own.wire)
    revoked = true
    B.sessions.revokeLink(ids.A)
    await vi.waitFor(() =>
      expect(A.own.wire!.status.value).toMatchObject({
        state: "reconnecting",
        error: { code: "UNAUTHORIZED" },
      }),
    )
    expect(toA.channel.open).toBe(false)
  })

  it("comes back up both ways after the socket drops, and the streams each end follows resume", async () => {
    const { A, B, socketsA } = await linked()
    await live(A.own.wire)
    await live(B.own.wire)
    const followOf = (wire: Wire<Link>) =>
      follow<Link, Tick>(wire, {
        open: (client, { signal }) => client.link.ticks({ to: 1_000, everyMs: 5 }, { signal }),
        resume: { restart: true },
      })
    const fromB = followOf(A.own.wire!)
    const fromA = followOf(B.own.wire!)
    onTestFinished(async () => {
      await fromB.return()
      await fromA.return()
    })
    expect((await fromB.next()).value).toMatchObject({ from: "B", n: 0 })
    expect((await fromA.next()).value).toMatchObject({ from: "A", n: 0 })
    // The socket ends: both ways go down together.
    socketsA[0]!.terminate()
    // Each stream starts over on the next session (restart): n goes back to 0.
    const restarted = async (stream: ReturnType<typeof followOf>) => {
      for (;;) {
        // eslint-disable-next-line no-await-in-loop -- Read until it starts over.
        const { value } = await stream.next()
        if (value?.n === 0) return value
      }
    }
    await expect(restarted(fromB)).resolves.toMatchObject({ from: "B", n: 0 })
    await expect(restarted(fromA)).resolves.toMatchObject({ from: "A", n: 0 })
    expect(socketsA).toHaveLength(2)
    await expect((await live(B.own.wire)).client.link.back()).resolves.toEqual({
      mine: "A",
      theirs: { name: "B", caller: "A" },
    })
  })

  it("drops the socket both ways when one end's sends pass its budget, then dials again", async () => {
    // A heartbeat far longer than the test, so only the budget can end the socket.
    const { A, B, socketsA } = await linked({ sendBudgetBytes: 256 * 1024, heartbeatMs: 60_000 })
    const toB = await live(A.own.wire)
    await live(B.own.wire)
    // A stops reading its socket, so what B sends piles up in B's buffer.
    const tcp = socketsA[0]!
    tcp.pause()
    const reading = toB.client.link
      .ticks({ to: 10_000, padBytes: 64 * 1024 })
      .then(async (stream) => {
        for await (const _ of stream) {
          // Nothing arrives while paused.
        }
      })
    await vi.waitFor(() => expect(B.own.wire!.status.value.state).toBe("reconnecting"), {
      timeout: 5_000,
    })
    tcp.resume()
    await expect(reading).rejects.toMatchObject({ code: "DISCONNECTED" })
    await expect((await live(A.own.wire)).client.link.hello()).resolves.toMatchObject({ name: "B" })
    await expect((await live(B.own.wire)).client.link.hello()).resolves.toMatchObject({ name: "A" })
  })

  it("notices a listener that stops answering, by the dialler's own heartbeat", async () => {
    const { A, B, socketsA, upgraded } = await linked({ heartbeatMs: 200 })
    await live(A.own.wire)
    await live(B.own.wire)
    const lost = once(socketsA[0]!, "close")
    const started = Date.now()
    // B hangs: it reads nothing, so it neither answers pings nor calls. Only A pings it.
    upgraded[0]!.pause()
    await lost
    // Two heartbeats of 200 ms: one ping unanswered, then the drop.
    expect(Date.now() - started).toBeLessThan(1_000)
    expect(A.own.wire!.status.value.state).toBe("reconnecting")
  })

  it("links to a listener named by a host name that isn't loopback's, and refuses a page's origin", async () => {
    // `peer.novadeck.test` resolves to this machine for the dialler alone, so the Host header and
    // the URL carry a name, as across a network.
    const lookup: LookupFunction = (_host, options, callback) => {
      if (options.all) callback(null, [{ address: "127.0.0.1", family: 4 }])
      else callback(null, "127.0.0.1", 4)
    }
    const { A, B, requests, port } = await linked({ host: "peer.novadeck.test", lookup })
    await expect((await live(A.own.wire)).client.link.hello()).resolves.toMatchObject({ name: "B" })
    await expect((await live(B.own.wire)).client.link.hello()).resolves.toMatchObject({ name: "A" })
    expect(requests[0]?.headers.host).toBe(`peer.novadeck.test:${port}`)
    expect(requests[0]?.headers.origin).toBeUndefined()
    // A browser page never opens a link.
    const page = new WebSocket(`ws://127.0.0.1:${port}/link`, {
      headers: { origin: "https://example.test" },
    })
    onTestFinished(() => page.terminate())
    const [error] = (await once(page, "error")) as [Error]
    expect(error.message).toContain("403")
  })

  it("ends a socket whose dialler proves itself again as another link", async () => {
    const other = "ndl_link-credential-of-c-for-tests-only-xxxxxxxx"
    const { url, A } = await linked({
      verify: (token) =>
        token === credential
          ? linkOf("A")
          : token === other && { link: { runnerId: "c", name: "C" } },
    })
    // A's own link proves itself, and is handed over as A's.
    await live(A.own.wire)
    const socket = new WebSocket(url)
    onTestFinished(() => socket.terminate())
    await once(socket, "open")
    const client = createWireClient<Link>(
      split(guardSocket(socket, { sendBudgetBytes: 1 << 20, heartbeatMs: 60_000 })).client,
    )
    await client.wire.handshake({ protocolVersion: 3, token: credential })
    const ended = once(socket, "close")
    await client.wire.handshake({ protocolVersion: 3, token: other }).catch(() => {})
    await ended
    expect(socket.readyState).toBe(WebSocket.CLOSED)
  })

  it("ends a socket that speaks untagged, as a UI's client on the link's path would", async () => {
    const { url } = await linked({ verify: () => false })
    const socket = new WebSocket(url)
    onTestFinished(() => socket.terminate())
    await once(socket, "open")
    const client = createWireClient<Link>(socketChannel(socket))
    await expect(
      client.wire.handshake({ protocolVersion: 3, token: credential }),
    ).rejects.toMatchObject({ code: "DISCONNECTED" })
  })

  it("would misread both ends' messages without the tags (control)", async () => {
    // Each end's client and server read every message of one untagged socket: both first calls
    // are id "0", so a request reaches the other's client as the answer to its own call.
    const A = runner("A", 3)
    const B = runner("B", 3)
    const wss = new WebSocketServer({ port: 0, host: "127.0.0.1", perMessageDeflate: false })
    await once(wss, "listening")
    const accepted = once(wss, "connection") as Promise<[WebSocket]>
    const dialled = new WebSocket(`ws://127.0.0.1:${(wss.address() as AddressInfo).port}`)
    await once(dialled, "open")
    const [taken] = await accepted
    onTestFinished(() => {
      dialled.terminate()
      wss.close()
    })
    const endOf = (socket: WebSocket, of: ReturnType<typeof runner>, peer: "A" | "B") => {
      const channel = guardSocket(socket, { sendBudgetBytes: 1 << 20, heartbeatMs: 60_000 })
      serveChannel(of.sessions, channel, { verify: () => linkOf(peer), maxCalls: 32 })
      return createWireClient<Link>(channel)
    }
    const a = endOf(dialled, A, "B")
    const b = endOf(taken, B, "A")
    const outcomes = await Promise.allSettled([
      a.wire.handshake({ protocolVersion: 3, token: credential }),
      b.wire.handshake({ protocolVersion: 3, token: credential }),
    ])
    const right = outcomes.filter(
      (outcome) => outcome.status === "fulfilled" && typeof outcome.value.epoch === "string",
    )
    expect(right.length).toBeLessThan(2)
  })

  it("is the wire's own `connect` too, which a first refusal ends", async () => {
    const { url } = await linked({ verify: () => false })
    await expect(
      connect({
        contract,
        transport: dial(url, {
          token: credential,
          ...guards,
          serve: () => {},
        }),
        revision: 3,
        oldestServer: 1,
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" })
  })
})
