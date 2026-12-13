import { oc, type } from "@orpc/contract"
import { implement, ORPCError } from "@orpc/server"
import { RPCHandler } from "@orpc/server/message-port"
import { describe, expect, it, onTestFinished, vi } from "vitest"

import type { Channel, MessagePortLike } from "./channel.js"
import { connect, keep, type ConnectOptions } from "./connection.js"
import { WireError, wireErrors } from "./errors.js"
import { wireContract } from "./handshake.js"
import { fakeChannel, memoryPorts } from "./testing.js"
import { messagePort, type Answer, type Transport } from "./transport.js"

const contract = {
  ...wireContract,
  echo: oc.input(type<string>()).output(type<string>()),
  // A procedure that came in revision 4: a server at 3 doesn't have it.
  later: oc.meta({ since: 4 }).input(type<string>()).output(type<string>()),
}

// The revision the client speaks, and the oldest server it works with.
const revision = 3
const oldestServer = 2

type Server = {
  epoch: string
  // What the next handshakes answer, in turn; once spent, they answer with the epoch.
  refusals: (() => never)[]
  // Holds every handshake back, as a server that never answers, until `answer` is called.
  silent: boolean
  answer?: () => void
  // The revision it answers with.
  protocolVersion: number
  // Who it says it is, if it says.
  server?: { id: string; name: string }
  device?: { id: string; name: string }
  seen: { clientId?: string | undefined; token?: string | undefined; protocolVersion: number }[]
  ports: MessagePortLike[]
  // How many of its ports have closed.
  closed: number
}

// A server for the test contract, reached over a fresh in-memory port each connection.
const serve = (): Server & { transport: ConnectOptions<typeof contract>["transport"] } => {
  const server: Server = {
    epoch: "e1",
    refusals: [],
    silent: false,
    protocolVersion: revision,
    seen: [],
    ports: [],
    closed: 0,
  }
  const api = implement(contract)
  const router = api.router({
    wire: {
      handshake: api.wire.handshake.handler(({ input }) => {
        server.seen.push(input)
        const answer = {
          epoch: server.epoch,
          protocolVersion: server.protocolVersion,
          ...(server.server !== undefined && { server: server.server }),
          ...(server.device !== undefined && { device: server.device }),
        }
        if (server.silent)
          return new Promise<typeof answer>((resolve) => {
            server.answer = () => resolve(answer)
          })
        server.refusals.shift()?.()
        return answer
      }),
    },
    echo: api.echo.handler(({ input }) => input),
    later: api.later.handler(({ input }) => `later ${input}`),
  })
  const transport = messagePort(() => {
    const [end, client] = memoryPorts()
    server.ports.push(end)
    end.addEventListener("close", () => (server.closed += 1))
    new RPCHandler(router).upgrade(end, { context: {} })
    return Promise.resolve(client)
  })
  return Object.assign(server, { transport })
}

// Drops the connection from the server's side, as a restart or a network failure does.
const drop = (server: Server) => server.ports.at(-1)!.close()

const open = async (
  server: Server & { transport: ConnectOptions<typeof contract>["transport"] },
  options: Partial<ConnectOptions<typeof contract>> = {},
) => {
  const wire = await connect({
    contract,
    transport: server.transport,
    revision,
    oldestServer,
    retryDelay: () => 0,
    ...options,
  })
  onTestFinished(() => wire.close())
  return wire
}

const until = async (wire: Awaited<ReturnType<typeof open>>, state: string) => {
  while (wire.status.value.state !== state)
    // eslint-disable-next-line no-await-in-loop -- Each change in turn.
    await wire.status.next()
}

const refusal = (code: keyof typeof wireErrors | "WORKSPACE_TOO_NEW") => () => {
  throw new ORPCError(code)
}

describe("connect", () => {
  it("resolves after the handshake, connected in the epoch it names", async () => {
    const server = serve()
    const wire = await open(server)
    expect(wire.status.value).toEqual({ state: "connected", epoch: "e1" })
    expect(await wire.session().client.echo("ping")).toBe("ping")
    expect(wire.session().epoch).toBe("e1")
  })

  it("sends the transport's token, and one client id for every connection", async () => {
    const server = serve()
    const wire = await open(server, { transport: { ...server.transport, token: "secret" } })
    drop(server)
    await until(wire, "reconnecting")
    await until(wire, "connected")
    expect(server.seen).toHaveLength(2)
    expect(server.seen[0]).toEqual({
      clientId: expect.any(String),
      token: "secret",
      protocolVersion: revision,
    })
    expect(server.seen[1]).toEqual(server.seen[0])
  })

  it("reconnects after a drop, in the server's new epoch", async () => {
    const server = serve()
    const wire = await open(server)
    const states = wire.status.watch()
    expect((await states.next()).value).toEqual({ state: "connected", epoch: "e1" })
    server.epoch = "e2"
    drop(server)
    expect((await states.next()).value).toMatchObject({
      state: "reconnecting",
      error: { code: "DISCONNECTED" },
    })
    await until(wire, "connected")
    expect(wire.status.value).toEqual({ state: "connected", epoch: "e2" })
    expect(await wire.session().client.echo("again")).toBe("again")
  })

  it("refuses calls while it reconnects, rather than queueing them", async () => {
    const server = serve()
    const wire = await open(server, { retryDelay: () => 60_000 })
    drop(server)
    await until(wire, "reconnecting")
    expect(() => wire.session()).toThrow(expect.objectContaining({ code: "DISCONNECTED" }))
  })

  it("backs off between failed attempts, and keeps trying", async () => {
    const server = serve()
    const delays: number[] = []
    const wire = await open(server, {
      retryDelay: (attempt) => {
        delays.push(attempt)
        return 0
      },
    })
    server.refusals.push(refusal("RESOURCE_LIMIT"), refusal("RESOURCE_LIMIT"))
    drop(server)
    await until(wire, "reconnecting")
    await until(wire, "connected")
    expect(delays).toEqual([0, 1, 2])
  })

  it("goes on backing off after a session lost soon after its handshake, until one lasts", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    onTestFinished(() => void vi.useRealTimers())
    const server = serve()
    const delays: number[] = []
    const wire = await open(server, {
      retryDelay: (attempt) => {
        delays.push(attempt)
        return 0
      },
    })
    const lose = async () => {
      drop(server)
      await until(wire, "reconnecting")
      await until(wire, "connected")
    }
    await lose()
    await lose()
    expect(delays).toEqual([0, 1])
    vi.setSystemTime(Date.now() + 10_000)
    await lose()
    expect(delays).toEqual([0, 1, 0])
  })

  it("waits for a live session through a reconnection", async () => {
    const server = serve()
    const wire = await open(server)
    drop(server)
    await until(wire, "reconnecting")
    server.epoch = "e2"
    expect((await wire.ready())?.epoch).toBe("e2")
  })

  it("closes for good on a fatal code of the wire's own", async () => {
    const server = serve()
    const wire = await open(server)
    server.refusals.push(refusal("UNAUTHORIZED"))
    drop(server)
    await until(wire, "closed")
    expect(wire.status.value).toMatchObject({ state: "closed", error: { code: "UNAUTHORIZED" } })
    await expect(wire.ready()).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    expect(() => wire.session()).toThrow(expect.objectContaining({ code: "UNAUTHORIZED" }))
  })

  it("closes for good on a code the app names fatal", async () => {
    const server = serve()
    const wire = await open(server, { fatal: (code) => code === "WORKSPACE_TOO_NEW" })
    server.refusals.push(refusal("WORKSPACE_TOO_NEW"))
    drop(server)
    await until(wire, "closed")
    expect(wire.status.value).toMatchObject({ error: { code: "WORKSPACE_TOO_NEW" } })
  })

  it("closes for good once a single port is spent", async () => {
    const [end, client] = memoryPorts()
    const api = implement(contract)
    const router = api.router({
      wire: {
        handshake: api.wire.handshake.handler(() => ({ epoch: "e1", protocolVersion: revision })),
      },
      echo: api.echo.handler(({ input }) => input),
      later: api.later.handler(({ input }) => input),
    })
    new RPCHandler(router).upgrade(end, { context: {} })
    const wire = await open({ ...serve(), transport: messagePort(client) })
    end.close()
    await until(wire, "closed")
    expect(wire.status.value).toMatchObject({ error: { code: "CLOSED" } })
  })

  it("fails the first connection with the handshake's refusal", async () => {
    const server = serve()
    server.refusals.push(refusal("WORKSPACE_TOO_NEW"))
    await expect(open(server)).rejects.toMatchObject({ code: "WORKSPACE_TOO_NEW" })
  })

  it("says the client is behind when the server refuses it with its window", async () => {
    const server = serve()
    server.refusals.push(() => {
      throw new ORPCError("INCOMPATIBLE_PROTOCOL", { data: { revision: 9, oldestClient: 5 } })
    })
    await expect(open(server)).rejects.toMatchObject({
      code: "INCOMPATIBLE_PROTOCOL",
      data: { behind: "client", server: 9, client: revision },
    })
  })

  it("says the server is behind when it refuses without a window, as one from before them", async () => {
    const server = serve()
    server.refusals.push(refusal("INCOMPATIBLE_PROTOCOL"))
    await expect(open(server)).rejects.toMatchObject({
      code: "INCOMPATIBLE_PROTOCOL",
      data: { behind: "server", client: revision },
    })
  })

  it("refuses a server older than it works with, saying the server is behind", async () => {
    const server = serve()
    server.protocolVersion = oldestServer - 1
    await expect(open(server)).rejects.toMatchObject({
      code: "INCOMPATIBLE_PROTOCOL",
      data: { behind: "server", server: oldestServer - 1, client: revision },
    })
  })

  it("works with a server inside its window, or newer, knowing its revision", async () => {
    for (const answered of [oldestServer, revision + 2]) {
      const server = serve()
      server.protocolVersion = answered
      // eslint-disable-next-line no-await-in-loop -- One server after another.
      const wire = await open(server)
      expect(wire.session().revision).toBe(answered)
      // eslint-disable-next-line no-await-in-loop -- One server after another.
      expect(await wire.session().client.echo("ping")).toBe("ping")
    }
  })

  it("knows who the server is, as each handshake says, and nothing where it doesn't say", async () => {
    const server = serve()
    server.server = { id: "6f1c2b9e-3d4a-4b5c-8d6e-7f8091a2b3c4", name: "workbox" }
    const wire = await open(server)
    expect(wire.session().server).toEqual(server.server)
    // Another server in its place, as a port reused, is told apart where an epoch alone can't.
    server.server = { id: "0b7d4e1a-9c2f-4e3b-a5d6-c7e8f9012345", name: "laptop" }
    drop(server)
    await until(wire, "reconnecting")
    await until(wire, "connected")
    expect(wire.session().server).toEqual(server.server)
    delete server.server
    drop(server)
    await until(wire, "reconnecting")
    await until(wire, "connected")
    expect(wire.session()).not.toHaveProperty("server")
  })

  it("refuses at once a call the server is too old to have, without asking it", async () => {
    const old = serve()
    const wire = await open(old)
    await expect(wire.session().client.later("x")).rejects.toMatchObject({ code: "UNSUPPORTED" })
    const fresh = serve()
    fresh.protocolVersion = 4
    expect(await (await open(fresh)).session().client.later("x")).toBe("later x")
  })

  it("gives up on a handshake that never answers", async () => {
    const server = serve()
    server.silent = true
    await expect(open(server, { timeoutMs: 20 })).rejects.toMatchObject({ code: "DISCONNECTED" })
    // The channel it gave up on is closed, not left open.
    expect(server.closed).toBe(1)
  })

  it("starts the handshake's time once the transport is ready, sending what it readied", async () => {
    const server = serve()
    let token: string | undefined
    const prepare = vi.fn<() => Promise<void>>(async () => {
      // Longer than the handshake may take: a ticket asked of a slow runner.
      await new Promise((resolve) => setTimeout(resolve, 60))
      token = `ticket ${prepare.mock.calls.length}`
    })
    const transport = {
      get token() {
        return token
      },
      prepare,
      connect: server.transport.connect,
    }
    const wire = await open(server, { transport, timeoutMs: 30 })
    expect(server.seen[0]).toMatchObject({ token: "ticket 1" })
    // Each connection readies its own.
    drop(server)
    await until(wire, "reconnecting")
    await until(wire, "connected")
    expect(server.seen[1]).toMatchObject({ token: "ticket 2" })
  })

  it("fails an attempt the transport couldn't ready, opening no channel", async () => {
    const server = serve()
    const transport = {
      prepare: () => Promise.reject(new WireError("DISCONNECTED", "No ticket came in time.")),
      connect: server.transport.connect,
    }
    await expect(open(server, { transport })).rejects.toMatchObject({ code: "DISCONNECTED" })
    expect(server.ports).toHaveLength(0)
  })

  it("stops the first connection when its signal aborts", async () => {
    const server = serve()
    server.silent = true
    const abort = new AbortController()
    const opening = open(server, { signal: abort.signal })
    const reason = new Error("Gave up.")
    await vi.waitFor(() => expect(server.seen).toHaveLength(1))
    abort.abort(reason)
    await expect(opening).rejects.toBe(reason)
  })

  it("stays cancelled when the handshake answers as it aborts", async () => {
    const server = serve()
    server.silent = true
    const abort = new AbortController()
    const opening = open(server, { signal: abort.signal })
    await vi.waitFor(() => expect(server.answer).toBeDefined())
    const reason = new Error("Gave up.")
    abort.abort(reason)
    server.answer?.()
    await expect(opening).rejects.toBe(reason)
    expect(server.closed).toBe(1)
  })

  it("closes on request, ending its session and every watch", async () => {
    const server = serve()
    const wire = await open(server)
    const states = wire.status.watch()
    await states.next()
    const session = wire.session()
    wire.close()
    expect(wire.status.value).toEqual({ state: "closed" })
    expect(session.channel.open).toBe(false)
    expect((await states.next()).value).toEqual({ state: "closed" })
    expect(await states.next()).toEqual({ done: true, value: undefined })
    expect(await wire.ready()).toBeUndefined()
  })

  it("stops reconnecting once closed", async () => {
    const server = serve()
    const wire = await open(server, { retryDelay: () => 10 })
    drop(server)
    await until(wire, "reconnecting")
    wire.close()
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(server.seen).toHaveLength(1)
    expect(wire.status.value).toEqual({ state: "closed" })
  })

  it("replaces a channel that can no longer send", async () => {
    const fake = fakeChannel()
    let connections = 0
    let first: Channel | undefined
    const server = serve()
    const wire = await open(server, {
      transport: {
        connect: async (signal) => {
          connections += 1
          if (connections > 1) return fake.channel
          first = await server.transport.connect(signal)
          return first
        },
      },
    })
    // The first channel's port breaks: every send throws.
    const send = vi.spyOn(first!, "send").mockImplementation(() => {
      throw new Error("Broken pipe.")
    })
    await expect(wire.session().client.echo("ping")).rejects.toBeInstanceOf(Error)
    expect(send).toHaveBeenCalled()
    expect(first!.open).toBe(false)
    await until(wire, "reconnecting")
    await vi.waitFor(() => expect(connections).toBe(2))
  })

  it("tells a transport of each handshake the server answered, and lets it refuse the session", async () => {
    const server = serve()
    server.server = { id: "0b6e6c55-3c55-4f0e-8d0b-6c1a6d3e5a02", name: "vps" }
    const answers: unknown[] = []
    let refusing = false
    const transport = {
      connect: (signal: AbortSignal) => server.transport.connect(signal),
      opened: (_channel: Channel, answer: unknown) => {
        answers.push(answer)
        if (refusing) throw new WireError("UNAUTHORIZED", "Another server answered.")
      },
    }
    const wire = await open(server, { transport })
    expect(answers).toEqual([{ epoch: "e1", revision, server: server.server }])
    refusing = true
    drop(server)
    await until(wire, "closed")
    expect(wire.status.value).toMatchObject({ error: { code: "UNAUTHORIZED" } })
    // The refused session's channel is closed, as a refused handshake's is.
    expect(server.closed).toBe(2)
  })
})

describe("keep", () => {
  const kept = (
    server: ReturnType<typeof serve>,
    options: Partial<ConnectOptions<typeof contract>> = {},
  ) => {
    const wire = keep({
      contract,
      transport: server.transport,
      revision,
      oldestServer,
      retryDelay: () => 0,
      ...options,
    })
    onTestFinished(() => wire.close())
    return wire
  }

  it("returns at once, reconnecting until its first handshake, which it tries at once", async () => {
    const server = serve()
    server.silent = true
    const delays: number[] = []
    const wire = kept(server, { retryDelay: (attempt) => (delays.push(attempt), 0) })
    expect(wire.status.value).toMatchObject({
      state: "reconnecting",
      error: { code: "DISCONNECTED" },
    })
    expect(() => wire.session()).toThrow(expect.objectContaining({ code: "DISCONNECTED" }))
    await vi.waitFor(() => expect(server.answer).toBeDefined())
    server.answer!()
    expect((await wire.ready())?.epoch).toBe("e1")
    expect(delays).toEqual([])
  })

  it("keeps trying while the server can't be reached at first, as one that starts later", async () => {
    const server = serve()
    let reachable = false
    const wire = kept(server, {
      transport: {
        connect: (signal) =>
          reachable
            ? server.transport.connect(signal)
            : Promise.reject(new WireError("DISCONNECTED", "Could not reach the server.")),
      },
      retryDelay: () => 5,
    })
    await until(wire, "reconnecting")
    reachable = true
    expect((await wire.ready())?.epoch).toBe("e1")
  })

  it("backs off on the wire's own fatal codes, telling its delay each refusal, and links once let", async () => {
    const server = serve()
    server.refusals.push(refusal("UNAUTHORIZED"), refusal("INCOMPATIBLE_PROTOCOL"), () => {
      throw new ORPCError("CLOSED")
    })
    const told: string[] = []
    const wire = kept(server, {
      retryDelay: (attempt, error) => {
        told.push(`${attempt} ${error.code}`)
        return 0
      },
    })
    expect((await wire.ready())?.epoch).toBe("e1")
    expect(told).toEqual(["0 UNAUTHORIZED", "1 INCOMPATIBLE_PROTOCOL", "2 CLOSED"])
    // A later refusal backs off as well, rather than ending the connection.
    server.refusals.push(refusal("UNAUTHORIZED"))
    drop(server)
    await until(wire, "reconnecting")
    await until(wire, "connected")
    expect(told.slice(3)).toEqual(["3 DISCONNECTED", "4 UNAUTHORIZED"])
  })

  it("shows the refusal that ended its last attempt while it backs off", async () => {
    const server = serve()
    server.refusals.push(...Array.from({ length: 50 }, () => refusal("UNAUTHORIZED")))
    const wire = kept(server, { retryDelay: () => 60_000 })
    await vi.waitFor(() =>
      expect(wire.status.value).toMatchObject({
        state: "reconnecting",
        error: { code: "UNAUTHORIZED" },
      }),
    )
    expect(server.seen).toHaveLength(1)
  })

  it("closes for good only on a code the app names fatal, or when closed", async () => {
    const server = serve()
    server.refusals.push(refusal("WORKSPACE_TOO_NEW"))
    const wire = kept(server, { fatal: (code) => code === "WORKSPACE_TOO_NEW" })
    await until(wire, "closed")
    expect(wire.status.value).toMatchObject({ error: { code: "WORKSPACE_TOO_NEW" } })
    const other = kept(serve())
    await other.ready()
    other.close()
    expect(other.status.value).toEqual({ state: "closed" })
    await expect(other.ready()).resolves.toBeUndefined()
  })
})

const held = () => {
  let resolve = () => {}
  let reject = (_error: unknown) => {}
  const promise = new Promise<void>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}
const identity = { id: "00000000-0000-4000-8000-000000000001", name: "workbox" }

const keepOpening = (
  server: ReturnType<typeof serve>,
  options: Partial<ConnectOptions<typeof contract>>,
) => {
  const wire = keep({
    contract,
    transport: server.transport,
    revision,
    oldestServer,
    retryDelay: () => 0,
    ...options,
  })
  onTestFinished(() => wire.close())
  return wire
}

describe("transport acceptance", () => {
  it("waits for the exact channel's admitted identities before publishing a first session", async () => {
    const server = serve()
    server.server = identity
    server.device = { id: "phone-key", name: "phone" }
    const acceptance = held()
    const entered = held()
    let connected: Channel | undefined
    let answer: Answer | undefined
    const wire = keepOpening(server, {
      transport: {
        connect: async (signal) => {
          connected = await server.transport.connect(signal)
          return connected
        },
        opened: (channel, admitted) => {
          expect(channel).toBe(connected)
          answer = admitted
          entered.resolve()
          return acceptance.promise
        },
      },
    })
    const ready = wire.ready()
    let published = false
    void ready.then(() => {
      published = true
    })
    await entered.promise
    expect(answer).toEqual({ epoch: "e1", revision, server: identity, deviceId: "phone-key" })
    expect(published).toBe(false)
    expect(wire.status.value.state).toBe("reconnecting")
    expect(() => wire.session()).toThrow(expect.objectContaining({ code: "DISCONNECTED" }))
    acceptance.resolve()
    expect((await ready)?.channel).toBe(connected)
    expect(await wire.session().client.echo("accepted")).toBe("accepted")
  })

  it("refreshes the admitted device and server name on each reconnect, accepting synchronous hooks", async () => {
    const server = serve()
    server.server = identity
    server.device = { id: "phone-a", name: "phone" }
    const answers: Answer[] = []
    const wire = await open(server, {
      transport: {
        ...server.transport,
        opened: (_channel, answer) => {
          answers.push(answer)
        },
      },
    })
    server.device = { id: "phone-b", name: "phone again" }
    server.server = { ...identity, name: "renamed workbox" }
    server.epoch = "e2"
    drop(server)
    await until(wire, "reconnecting")
    await until(wire, "connected")
    expect(answers).toEqual([
      { epoch: "e1", revision, server: identity, deviceId: "phone-a" },
      { epoch: "e2", revision, server: server.server, deviceId: "phone-b" },
    ])
    expect(wire.session().server).toEqual(server.server)
  })

  it.each(["device", "server"] as const)(
    "lets the transport reject a missing admitted %s without publishing",
    async (missing) => {
      const server = serve()
      server.server = identity
      server.device = { id: "phone", name: "phone" }
      delete server[missing]
      const opened = vi.fn<NonNullable<Transport["opened"]>>((_channel, answer) => {
        expect(missing === "device" ? answer.deviceId : answer.server).toBeUndefined()
        throw new WireError("UNAUTHORIZED", "The tunnel identity is missing.")
      })
      await expect(
        open(server, { transport: { ...server.transport, opened } }),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" })
      expect(opened).toHaveBeenCalledTimes(1)
      expect(server.closed).toBe(1)
    },
  )

  it.each([
    [new WireError("UNAUTHORIZED", "Rejected pin."), "UNAUTHORIZED"],
    [new ORPCError("RESOURCE_LIMIT"), "RESOURCE_LIMIT"],
    [new Error("Pin persistence failed."), "DISCONNECTED"],
  ] as const)(
    "closes after asynchronous rejection %s and preserves its error code",
    async (error, code) => {
      const server = serve()
      const failure = await open(server, {
        transport: {
          ...server.transport,
          opened: async () => {
            throw error
          },
        },
      }).catch((caught: unknown) => caught)
      expect(failure).toMatchObject({ code })
      expect(error instanceof WireError ? failure : (failure as WireError).cause).toBe(error)
      expect(server.closed).toBe(1)
    },
  )

  it.each(["refused", "incompatible"] as const)(
    "never calls acceptance for a %s handshake",
    async (failure) => {
      const server = serve()
      if (failure === "refused") server.refusals.push(refusal("UNAUTHORIZED"))
      else server.protocolVersion = oldestServer - 1
      const opened = vi.fn<NonNullable<Transport["opened"]>>()
      await expect(
        open(server, { transport: { ...server.transport, opened } }),
      ).rejects.toMatchObject({
        code: failure === "refused" ? "UNAUTHORIZED" : "INCOMPATIBLE_PROTOCOL",
      })
      expect(opened).not.toHaveBeenCalled()
      expect(server.closed).toBe(1)
    },
  )

  it("keeps the original deadline through acceptance, including time spent opening the channel", async () => {
    vi.useFakeTimers()
    onTestFinished(() => void vi.useRealTimers())
    const server = serve()
    const acceptance = held()
    const entered = held()
    let published = false
    const opening = open(server, {
      timeoutMs: 100,
      transport: {
        connect: async (signal) => {
          await new Promise((resolve) => setTimeout(resolve, 40))
          return server.transport.connect(signal)
        },
        opened: () => {
          entered.resolve()
          return acceptance.promise
        },
      },
    })
    const result = opening.catch((error: unknown) => error)
    void opening.then(
      () => {
        published = true
      },
      () => {},
    )
    await vi.advanceTimersByTimeAsync(40)
    await entered.promise
    await vi.advanceTimersByTimeAsync(59)
    expect(server.closed).toBe(0)
    expect(published).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(await result).toMatchObject({ code: "DISCONNECTED", cause: { name: "TimeoutError" } })
    expect(server.closed).toBe(1)
    acceptance.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(published).toBe(false)
  })

  it("clears the attempt deadline once synchronous acceptance succeeds", async () => {
    vi.useFakeTimers()
    onTestFinished(() => void vi.useRealTimers())
    const server = serve()
    const wire = await open(server, {
      timeoutMs: 100,
      transport: { ...server.transport, opened: () => {} },
    })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(wire.status.value).toEqual({ state: "connected", epoch: "e1" })
    expect(server.closed).toBe(0)
    expect(await wire.session().client.echo("still connected")).toBe("still connected")
  })

  it("cancels a pending acceptance promptly and ignores its later resolution", async () => {
    const server = serve()
    const acceptance = held()
    const entered = held()
    const cancel = new AbortController()
    const reason = new Error("Cancelled pairing.")
    const opening = open(server, {
      signal: cancel.signal,
      transport: {
        ...server.transport,
        opened: () => {
          entered.resolve()
          return acceptance.promise
        },
      },
    })
    const result = opening.catch((error: unknown) => error)
    await entered.promise
    cancel.abort(reason)
    expect(server.closed).toBe(1)
    expect(await result).toBe(reason)
    acceptance.resolve()
  })

  it("closes a kept connection during acceptance and consumes a late hook rejection", async () => {
    const server = serve()
    const acceptance = held()
    const entered = held()
    const wire = keepOpening(server, {
      transport: {
        ...server.transport,
        opened: () => {
          entered.resolve()
          return acceptance.promise
        },
      },
    })
    const ready = wire.ready()
    await entered.promise
    wire.close()
    expect(server.closed).toBe(1)
    expect(await ready).toBeUndefined()
    acceptance.reject(new Error("Late persistence failure."))
    await Promise.resolve()
    expect(wire.status.value).toEqual({ state: "closed" })
  })

  it.each(["resolve", "reject"] as const)(
    "replaces a closed channel without waiting for old acceptance to %s",
    async (finish) => {
      const server = serve()
      const acceptance = held()
      const entered = held()
      const channels: Channel[] = []
      const wire = keepOpening(server, {
        transport: {
          ...server.transport,
          opened: (channel) => {
            channels.push(channel)
            if (channels.length !== 1) return
            entered.resolve()
            return acceptance.promise
          },
        },
      })
      const ready = wire.ready()
      await entered.promise
      server.epoch = "e2"
      drop(server)
      const session = await ready
      expect(session?.epoch).toBe("e2")
      expect(channels).toHaveLength(2)
      expect(channels[0]!.open).toBe(false)
      expect(session?.channel).toBe(channels[1])
      if (finish === "resolve") acceptance.resolve()
      else acceptance.reject(new Error("The old write failed."))
      await Promise.resolve()
      await Promise.resolve()
      expect(wire.session()).toBe(session)
      expect(wire.status.value).toEqual({ state: "connected", epoch: "e2" })
    },
  )

  it("closes a channel returned after connection cancellation even if connect ignored the signal", async () => {
    const server = serve()
    const connecting = held()
    const started = held()
    const fake = fakeChannel()
    const cancel = new AbortController()
    const opened = vi.fn<NonNullable<Transport["opened"]>>()
    const opening = open(server, {
      signal: cancel.signal,
      transport: {
        connect: async () => {
          started.resolve()
          await connecting.promise
          return fake.channel
        },
        opened,
      },
    })
    const result = opening.catch((error: unknown) => error)
    await started.promise
    const reason = new Error("Cancelled opening.")
    cancel.abort(reason)
    expect(await result).toBe(reason)
    connecting.resolve()
    await fake.channel.closed
    expect(fake.channel.open).toBe(false)
    expect(opened).not.toHaveBeenCalled()
  })

  it("does not start a channel after an uncooperative prepare completes beyond cancellation", async () => {
    const server = serve()
    const preparing = held()
    const entered = held()
    const cancel = new AbortController()
    const connecting = vi.fn<Transport["connect"]>(server.transport.connect)
    const opening = open(server, {
      signal: cancel.signal,
      transport: {
        prepare: () => {
          entered.resolve()
          return preparing.promise
        },
        connect: connecting,
      },
    })
    const result = opening.catch((error: unknown) => error)
    await entered.promise
    const reason = new Error("Cancelled preparing.")
    cancel.abort(reason)
    expect(await result).toBe(reason)
    preparing.resolve()
    await Promise.resolve()
    expect(connecting).not.toHaveBeenCalled()
  })
})

describe("transport credential refresh", () => {
  it("notifies the exact rejected channel while it is open and retains the original refusal", async () => {
    const server = serve()
    server.refusals.push(refusal("UNAUTHORIZED"))
    let channel: Channel | undefined
    const unauthorized = vi.fn<NonNullable<Transport["unauthorized"]>>((rejected) => {
      expect(rejected).toBe(channel)
      expect(rejected.open).toBe(true)
      expect(server.closed).toBe(0)
    })
    await expect(
      open(server, {
        transport: {
          connect: async (signal) => {
            channel = await server.transport.connect(signal)
            return channel
          },
          unauthorized,
        },
      }),
    ).rejects.toMatchObject({ code: "DISCONNECTED", cause: { code: "UNAUTHORIZED" } })
    expect(unauthorized).toHaveBeenCalledTimes(1)
    expect(channel!.open).toBe(false)
    expect(server.closed).toBe(1)
  })

  it("prepares fresh proof before retrying a refused established connection", async () => {
    const server = serve()
    let refresh = false
    let token = "initial"
    const failures: WireError[] = []
    const unauthorized = vi.fn<NonNullable<Transport["unauthorized"]>>((channel) => {
      expect(channel.open).toBe(true)
      refresh = true
    })
    const prepare = vi.fn<NonNullable<Transport["prepare"]>>(async () => {
      if (refresh) token = "fresh"
    })
    const opened = vi.fn<NonNullable<Transport["opened"]>>()
    const wire = await open(server, {
      retryDelay: (_attempt, error) => {
        failures.push(error)
        return 0
      },
      transport: {
        ...server.transport,
        get token() {
          return token
        },
        prepare,
        unauthorized,
        opened,
      },
    })
    server.refusals.push(refusal("UNAUTHORIZED"))
    drop(server)
    await until(wire, "reconnecting")
    await until(wire, "connected")
    expect(server.seen.map((input) => input.token)).toEqual(["initial", "initial", "fresh"])
    expect(unauthorized).toHaveBeenCalledTimes(1)
    expect(prepare).toHaveBeenCalledTimes(3)
    expect(opened).toHaveBeenCalledTimes(2)
    expect(failures[1]).toMatchObject({ code: "DISCONNECTED", cause: { code: "UNAUTHORIZED" } })
    expect(await wire.session().client.echo("recovered")).toBe("recovered")
  })

  it("keeps the original refusal when the optional notification throws or closes the channel", async () => {
    const server = serve()
    server.refusals.push(refusal("UNAUTHORIZED"))
    await expect(
      open(server, {
        transport: {
          ...server.transport,
          unauthorized: (channel) => {
            channel.close()
            throw new Error("Notification failed.")
          },
        },
      }),
    ).rejects.toMatchObject({ code: "DISCONNECTED", cause: { code: "UNAUTHORIZED" } })
    expect(server.closed).toBe(1)
  })

  it.each(["acceptance", "incompatible", "disconnected"] as const)(
    "never reports %s as a credential refresh",
    async (failure) => {
      const server = serve()
      const unauthorized = vi.fn<NonNullable<Transport["unauthorized"]>>()
      if (failure === "incompatible") server.protocolVersion = oldestServer - 1
      const transport: Transport = {
        connect:
          failure === "disconnected"
            ? async () => {
                throw new WireError("DISCONNECTED")
              }
            : server.transport.connect,
        opened: () => {
          if (failure === "acceptance") throw new WireError("UNAUTHORIZED")
        },
        unauthorized,
      }
      await expect(open(server, { transport })).rejects.toMatchObject({
        code:
          failure === "acceptance"
            ? "UNAUTHORIZED"
            : failure === "incompatible"
              ? "INCOMPATIBLE_PROTOCOL"
              : "DISCONNECTED",
      })
      expect(unauthorized).not.toHaveBeenCalled()
    },
  )
})
