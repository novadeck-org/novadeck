import { eventIterator, oc, type } from "@orpc/contract"
import { createRouterClient, implement, lazy, ORPCError, type AnyRouter } from "@orpc/server"
import { describe, expect, it, vi } from "vitest"

import { wireContract } from "./handshake.js"
import {
  createSessions,
  revokeGraceMs,
  type Permission,
  type ProvenSession,
  type Session,
  type SessionContext,
  type SessionsOptions,
  type Verdict,
} from "./sessions.js"

const contract = {
  ...wireContract,
  echo: oc.input(type<string>()).output(type<string>()),
  // Answers once `release` is called, holding its call meanwhile.
  held: oc.input(type<void>()).output(type<string>()),
  fail: oc.input(type<void>()).output(type<void>()),
  ticks: oc.input(type<void>()).output(eventIterator(type<number>())),
  // A stream made as it's asked for, not when it's first read.
  made: oc.input(type<void>()).output(eventIterator(type<number>())),
  // A stream that never yields, as one of changes that don't come; it ignores its signal.
  idle: oc.input(type<void>()).output(eventIterator(type<number>())),
}

// The revision the server speaks, and the oldest client it serves.
const revision = 7
const oldestClient = 5

class AppError extends Error {}

// A server of the test contract, and a client for each session, called in its context as a
// transport would.
const serve = (options: Partial<SessionsOptions> = {}) => {
  const held: (() => void)[] = []
  const started: string[] = []
  // How many of the streams `made` and `idle` gave back were told they're done, and how many
  // reads `idle`'s were asked for.
  const ended = { count: 0, idle: 0, waiting: 0 }
  const { wire: _, ...app } = contract
  const api = implement(app).$context<SessionContext>()
  const sessions = createSessions({
    revision,
    oldestClient,
    router: api.router({
      echo: api.echo.handler(({ input }) => input),
      held: api.held.handler(
        () => new Promise<string>((resolve) => held.push(() => resolve("released"))),
      ),
      fail: api.fail.handler(() => {
        throw new AppError("Refused.")
      }),
      ticks: api.ticks.handler(async function* ({ context }) {
        started.push(context.session.id)
        for (let tick = 0; ; tick += 1) {
          if (tick === 2) throw new AppError("Stopped.")
          yield tick
          // eslint-disable-next-line no-await-in-loop -- One tick at a time, as a reader asks.
          await new Promise((resolve) => setTimeout(resolve, 0))
        }
      }),
      made: api.made.handler(() => {
        const stream: AsyncIterableIterator<number> = {
          [Symbol.asyncIterator]: () => stream,
          next: () => Promise.resolve({ done: false, value: 1 }),
          return: () => {
            ended.count += 1
            return Promise.resolve({ done: true, value: undefined })
          },
        }
        return stream as unknown as AsyncIteratorObject<number, unknown, void>
      }),
      idle: api.idle.handler(() => {
        const stream: AsyncIterableIterator<number> = {
          [Symbol.asyncIterator]: () => stream,
          next: () => {
            ended.waiting += 1
            return new Promise(() => {})
          },
          return: () => {
            ended.idle += 1
            return Promise.resolve({ done: true, value: undefined })
          },
        }
        return stream as unknown as AsyncIteratorObject<number, unknown, void>
      }),
    }),
    error: (error) =>
      error instanceof AppError
        ? new ORPCError("APP", { status: 409, message: error.message })
        : error,
    ...options,
  })
  const open = (
    transport: {
      maxCalls?: number
      token?: string
      verify?: (token: string | undefined) => Verdict
    } = {},
  ) => {
    const terminate = vi.fn<() => void>()
    const authenticated = vi.fn<() => void>()
    const session = sessions.open({
      verify: transport.verify ?? ((token) => token === (transport.token ?? "secret")),
      terminate,
      authenticated,
      maxCalls: transport.maxCalls ?? 8,
    })
    const client = createRouterClient(sessions.router, { context: { session } }) as unknown as {
      wire: {
        handshake: (input: {
          protocolVersion: number
          token?: string
          clientId?: string
          [key: string]: unknown
        }) => Promise<{
          epoch: string
          protocolVersion: number
          device?: { id: string; name: string }
          server?: { id: string; name: string }
        }>
      }
      echo: (input: string) => Promise<string>
      held: () => Promise<string>
      fail: () => Promise<void>
      ticks: () => Promise<AsyncIterator<number>>
      made: () => Promise<AsyncIterator<number>>
      idle: () => Promise<AsyncIterator<number>>
    }
    const handshake = (clientId?: string) =>
      client.wire.handshake({
        protocolVersion: revision,
        token: "secret",
        ...(clientId !== undefined && { clientId }),
      })
    return { session, client, terminate, authenticated, handshake }
  }
  return { sessions, open, held, started, ended }
}

describe("createSessions", () => {
  it("tells each failure a client is answered with, by its procedure, before it is mapped", async () => {
    const failed = vi.fn<(path: readonly string[], error: unknown) => void>()
    const { open } = serve({ failed })
    const { client, handshake } = open()
    await expect(client.echo("hi")).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    await expect(
      client.wire.handshake({ protocolVersion: 1, token: "secret" }),
    ).rejects.toMatchObject({
      code: "INCOMPATIBLE_PROTOCOL",
    })
    await handshake()
    await expect(client.fail()).rejects.toMatchObject({ code: "APP" })
    const ticks = await client.ticks()
    await ticks.next()
    await ticks.next()
    await expect(ticks.next()).rejects.toMatchObject({ code: "APP" })
    expect(
      failed.mock.calls.map(([path, error]) => [path.join("."), (error as Error).constructor.name]),
    ).toEqual([
      ["echo", "ORPCError"],
      ["wire.handshake", "ORPCError"],
      ["fail", "AppError"],
      ["ticks", "AppError"],
    ])
  })

  it("tells of a handshake refused for its input or by the app", async () => {
    const failed = vi.fn<(path: readonly string[], error: unknown) => void>()
    const { open } = serve({
      failed,
      admit: () => {
        throw new ORPCError("NOT_YET", { status: 409 })
      },
    })
    const { client, handshake } = open()
    await expect(
      client.wire.handshake({ protocolVersion: 1.5, token: "secret" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" })
    await expect(handshake()).rejects.toMatchObject({ code: "NOT_YET" })
    expect(
      failed.mock.calls.map(([path, error]) => [
        path.join("."),
        (error as ORPCError<string, unknown>).code,
      ]),
    ).toEqual([
      ["wire.handshake", "BAD_REQUEST"],
      ["wire.handshake", "NOT_YET"],
    ])
  })

  it("answers as ever when what it tells of a failure throws", async () => {
    const { open } = serve({
      failed: () => {
        throw new Error("broken log")
      },
    })
    const { client, handshake } = open()
    await handshake()
    await expect(client.fail()).rejects.toMatchObject({ code: "APP" })
  })

  it("serves a session only once its handshake proves it", async () => {
    const { sessions, open } = serve()
    const { session, client, authenticated, handshake } = open()
    await expect(client.echo("hi")).rejects.toMatchObject({ code: "UNAUTHORIZED", status: 401 })
    await expect(
      client.wire.handshake({ protocolVersion: revision, token: "wrong" }),
    ).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    })
    await expect(client.echo("hi")).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    expect(authenticated).not.toHaveBeenCalled()
    await expect(handshake()).resolves.toEqual({ epoch: sessions.epoch, protocolVersion: revision })
    expect(session.authenticated).toBe(true)
    expect(authenticated).toHaveBeenCalledOnce()
    await expect(client.echo("hi")).resolves.toBe("hi")
  })

  it("records the admitted caller's revision independently of the server's reply", async () => {
    const { session, client } = serve().open()
    expect(session.callerRevision).toBeUndefined()
    await expect(
      client.wire.handshake({ protocolVersion: revision + 2, token: "wrong" }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    expect(session.callerRevision).toBeUndefined()
    await expect(
      client.wire.handshake({ protocolVersion: oldestClient - 1, token: "secret" }),
    ).rejects.toMatchObject({ code: "INCOMPATIBLE_PROTOCOL" })
    expect(session.callerRevision).toBeUndefined()
    await expect(
      client.wire.handshake({ protocolVersion: revision + 0.5, token: "secret" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" })
    expect(session.callerRevision).toBeUndefined()
    const answer = await client.wire.handshake({ protocolVersion: revision + 2, token: "secret" })
    expect(answer.protocolVersion).toBe(revision)
    expect(session.callerRevision).toBe(revision + 2)
  })

  it("refuses a client older than it serves, telling it its window", async () => {
    const { open } = serve()
    const { client } = open()
    await expect(
      client.wire.handshake({ protocolVersion: oldestClient - 1, token: "secret" }),
    ).rejects.toMatchObject({
      code: "INCOMPATIBLE_PROTOCOL",
      status: 409,
      data: { revision, oldestClient },
    })
    await expect(client.echo("hi")).rejects.toMatchObject({ code: "UNAUTHORIZED" })
  })

  it("serves a client inside its window, and a newer one, which judges for itself", async () => {
    const { open } = serve()
    for (const protocolVersion of [oldestClient, revision, revision + 3]) {
      const { client } = open()
      // eslint-disable-next-line no-await-in-loop -- One client after another.
      await expect(client.wire.handshake({ protocolVersion, token: "secret" })).resolves.toEqual(
        expect.objectContaining({ protocolVersion: revision }),
      )
      // eslint-disable-next-line no-await-in-loop -- One client after another.
      await expect(client.echo("hi")).resolves.toBe("hi")
    }
  })

  it("drops what a newer client's handshake says that it doesn't know", async () => {
    const { open } = serve()
    const { client } = open()
    await expect(
      client.wire.handshake({ protocolVersion: revision, token: "secret", build: "9.9.9" }),
    ).resolves.toEqual(expect.objectContaining({ protocolVersion: revision }))
  })

  it("tells a client with a wrong token nothing about the protocol", async () => {
    const { open } = serve()
    const { client } = open()
    await expect(
      client.wire.handshake({ protocolVersion: oldestClient - 1, token: "wrong" }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" })
  })

  it("lets the app refuse a session that proved itself, with its own code", async () => {
    const admitted: Session[] = []
    const { open } = serve({
      admit: (session) => {
        admitted.push(session)
        throw new ORPCError("NOT_YET", { status: 409 })
      },
    })
    const { session, client, handshake } = open()
    await expect(
      client.wire.handshake({ protocolVersion: revision, token: "wrong" }),
    ).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    })
    expect(admitted).toEqual([])
    await expect(handshake()).rejects.toMatchObject({ code: "NOT_YET", status: 409 })
    expect(admitted).toEqual([session])
    expect(session.authenticated).toBe(false)
    expect(session.callerRevision).toBeUndefined()
    await expect(client.echo("hi")).rejects.toMatchObject({ code: "UNAUTHORIZED" })
  })

  it("tells each client who it is, where it's given, and nothing of it before a proof", async () => {
    const server = { id: "6f1c2b9e-3d4a-4b5c-8d6e-7f8091a2b3c4", name: "workbox" }
    const named = serve({ server }).open()
    await expect(
      named.client.wire.handshake({ protocolVersion: oldestClient - 1, token: "wrong" }),
    ).rejects.not.toHaveProperty("data.server")
    await expect(named.handshake()).resolves.toEqual({
      epoch: expect.any(String),
      protocolVersion: revision,
      server,
    })
    await expect(serve().open().handshake()).resolves.not.toHaveProperty("server")
  })

  it("names its epoch, a fresh one by default", () => {
    expect(serve({ epoch: "e1" }).sessions.epoch).toBe("e1")
    expect(serve().sessions.epoch).not.toBe(serve().sessions.epoch)
  })

  it("hands a client's state over from its older session, ending that one", async () => {
    let admitting = true
    const closed = vi.fn<(session: Session) => void>()
    const { open } = serve({
      closed,
      admit: () => {
        if (!admitting) throw new ORPCError("FULL", { status: 429 })
      },
    })
    const clientId = crypto.randomUUID()
    const old = open()
    await old.handshake(clientId)
    const ticks = await old.client.ticks()
    await ticks.next()
    const other = open()
    await other.handshake(crypto.randomUUID())
    const fresh = open()
    const replacement = { protocolVersion: revision + 2, token: "secret", clientId }
    admitting = false
    await expect(fresh.client.wire.handshake(replacement)).rejects.toMatchObject({ code: "FULL" })
    expect(fresh.session.callerRevision).toBeUndefined()
    expect(old.session.closed).toBe(false)
    expect(old.session.callerRevision).toBe(revision)
    admitting = true
    await fresh.client.wire.handshake(replacement)
    expect(fresh.session.callerRevision).toBe(revision + 2)
    expect(old.session.callerRevision).toBe(revision)
    expect(closed.mock.calls).toEqual([[old.session]])
    expect(old.session.closed).toBe(true)
    expect(old.terminate).toHaveBeenCalledOnce()
    expect(other.session.closed).toBe(false)
    expect(fresh.session.clientId).toBe(clientId)
    await expect(old.client.echo("hi")).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    expect(await ticks.next()).toEqual({ done: true, value: undefined })
    await expect(fresh.client.echo("hi")).resolves.toBe("hi")
  })

  it("closes a session once, telling the app", async () => {
    const closed = vi.fn<(session: Session) => void>()
    const { sessions, open } = serve({ closed })
    const { session, client, handshake } = open()
    await handshake()
    sessions.close(session)
    sessions.close(session)
    expect(closed.mock.calls).toEqual([[session]])
    await expect(client.echo("hi")).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    await expect(handshake()).rejects.toMatchObject({ code: "UNAUTHORIZED" })
  })

  it("refuses a lazy router, which would hide the handshake", () => {
    expect(() =>
      createSessions({
        revision,
        oldestClient,
        // The types refuse one already; a caller that casts is refused here.
        router: lazy(async () => ({ default: {} })) as unknown as AnyRouter,
      }),
    ).toThrow("can't be lazy")
  })

  it("refuses an app router that serves the wire's procedures itself", () => {
    expect(() => createSessions({ revision, oldestClient, router: { wire: {} } })).toThrow(
      "can't serve the wire's procedures",
    )
  })

  it("limits the calls one session may have running", async () => {
    const { open, held } = serve()
    const { client, handshake } = open({ maxCalls: 2 })
    await handshake()
    const first = client.held()
    const second = client.held()
    await vi.waitFor(() => expect(held).toHaveLength(2))
    await expect(client.echo("hi")).rejects.toMatchObject({ code: "RESOURCE_LIMIT", status: 429 })
    held.shift()!()
    await expect(first).resolves.toBe("released")
    await expect(client.echo("hi")).resolves.toBe("hi")
    held.shift()!()
    await expect(second).resolves.toBe("released")
  })

  it("counts a stream as a call only until it's handed back, not while it runs", async () => {
    const { open } = serve()
    const { client, handshake } = open({ maxCalls: 1 })
    await handshake()
    const ticks = await client.ticks()
    expect(await ticks.next()).toEqual({ done: false, value: 0 })
    await expect(client.echo("hi")).resolves.toBe("hi")
    const more = await client.ticks()
    expect(await more.next()).toEqual({ done: false, value: 0 })
    await ticks.return?.()
    await more.return?.()
  })

  it("maps the app's failures, of calls and of streams", async () => {
    const { open } = serve()
    const { client, handshake } = open()
    await handshake()
    await expect(client.fail()).rejects.toMatchObject({
      code: "APP",
      status: 409,
      message: "Refused.",
    })
    const ticks = await client.ticks()
    expect(await ticks.next()).toEqual({ done: false, value: 0 })
    expect(await ticks.next()).toEqual({ done: false, value: 1 })
    await expect(ticks.next()).rejects.toMatchObject({ code: "APP", message: "Stopped." })
  })

  it("ends a stream once its session closes, and never starts one that closed first", async () => {
    const { sessions, open, started } = serve()
    const { session, client, handshake } = open()
    await handshake()
    const running = await client.ticks()
    expect(await running.next()).toEqual({ done: false, value: 0 })
    const late = await client.ticks()
    sessions.close(session)
    expect(await running.next()).toEqual({ done: true, value: undefined })
    expect(await late.next()).toEqual({ done: true, value: undefined })
    expect(started).toEqual([session.id])
  })

  it("tells a stream made for a session that closed first that it's done", async () => {
    const { sessions, open, ended } = serve()
    const { session, client, handshake } = open()
    await handshake()
    const made = await client.made()
    sessions.close(session)
    expect(await made.next()).toEqual({ done: true, value: undefined })
    expect(ended.count).toBe(1)
  })

  it("ends a stream waiting for an item once its session closes, telling the stream", async () => {
    const { sessions, open, ended } = serve()
    const { session, client, handshake } = open()
    await handshake()
    const idle = await client.idle()
    const next = idle.next()
    await vi.waitFor(() => expect(ended.waiting).toBe(1))
    sessions.close(session)
    expect(await next).toEqual({ done: true, value: undefined })
    expect(ended.idle).toBe(1)
  })

  it("lets a session that handshakes as another client be taken over only as that one", async () => {
    const closed = vi.fn<(session: Session) => void>()
    const { open } = serve({ closed })
    const [first, second] = [crypto.randomUUID(), crypto.randomUUID()]
    const twice = open()
    await twice.handshake(first)
    await twice.handshake(second)
    expect(twice.session.clientId).toBe(second)
    // The client it was no longer names it: its new connection ends nothing.
    const former = open()
    await former.handshake(first)
    expect(twice.session.closed).toBe(false)
    expect(twice.terminate).not.toHaveBeenCalled()
    const current = open()
    await current.handshake(second)
    expect(closed.mock.calls).toEqual([[twice.session]])
    expect(twice.terminate).toHaveBeenCalledOnce()
    expect(former.session.closed).toBe(false)
  })

  it("cuts off a session refused again and again before it proves itself", async () => {
    const closed = vi.fn<(session: Session) => void>()
    const { open } = serve({ closed })
    const { session, client, terminate } = open()
    const wrong = () => client.wire.handshake({ protocolVersion: revision, token: "wrong" })
    await expect(wrong()).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    await expect(client.echo("hi")).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    await expect(wrong()).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    expect(terminate).not.toHaveBeenCalled()
    await expect(client.echo("hi")).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    expect(terminate).toHaveBeenCalledOnce()
    expect(closed.mock.calls).toEqual([[session]])
    // Closed, it's refused as ever, and not ended again.
    await expect(wrong()).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    expect(terminate).toHaveBeenCalledOnce()
  })

  it("knows each device by the credential it proved, and tells the client which it is", async () => {
    const { open } = serve()
    const verify = (token: string | undefined): Verdict =>
      token === "phone" ? { device: { id: "d1", name: "Phone" } } : token === "secret"
    const phone = open({ verify })
    await expect(
      phone.client.wire.handshake({ protocolVersion: revision, token: "phone" }),
    ).resolves.toEqual({
      epoch: expect.any(String),
      protocolVersion: revision,
      device: { id: "d1", name: "Phone" },
    })
    expect(phone.session.device).toEqual({ id: "d1", name: "Phone" })
    // The owner's token proves no device, and the answer names none.
    const owner = open({ verify })
    await expect(owner.handshake()).resolves.toEqual({
      epoch: expect.any(String),
      protocolVersion: revision,
    })
    expect(owner.session.device).toBeUndefined()
    // A session that proves itself again is whoever its latest token proves.
    await phone.handshake()
    expect(phone.session.device).toBeUndefined()
  })

  it("names whom each session proved itself as, and none before it has", async () => {
    const { open } = serve()
    const verify = (token: string | undefined): Verdict =>
      token === "phone" ? { device: { id: "d1", name: "Phone" } } : token === "secret"
    const phone = open({ verify })
    expect(phone.session.principal).toBeUndefined()
    expect(phone.session.callerRevision).toBeUndefined()
    await phone.client.wire.handshake({ protocolVersion: revision + 2, token: "phone" })
    expect(phone.session.principal).toEqual({ device: { id: "d1", name: "Phone" } })
    expect(phone.session.callerRevision).toBe(revision + 2)
    const owner = open({ verify })
    await owner.handshake()
    expect(owner.session.principal).toEqual({ owner: true })
    // A transport may say the owner in full, as `true` does.
    const spelled = open({ verify: () => ({ owner: true }) })
    await spelled.handshake()
    expect(spelled.session.principal).toEqual({ owner: true })
    expect(spelled.session.device).toBeUndefined()
    // A session that proves itself again is whoever its latest token proves.
    await phone.handshake()
    expect(phone.session.principal).toEqual({ owner: true })
    expect(phone.session.callerRevision).toBe(revision)
  })

  it("keeps whom a session was when the app refuses its handshake again", async () => {
    let admitting = true
    const { open } = serve({
      admit: () => {
        if (!admitting) throw new ORPCError("FULL", { status: 429 })
      },
    })
    const verify = (token: string | undefined): Verdict =>
      token === "phone" ? { device: { id: "d1", name: "Phone" } } : token === "secret"
    const { client, session, handshake } = open({ verify })
    await handshake()
    admitting = false
    await expect(
      client.wire.handshake({ protocolVersion: revision + 2, token: "phone" }),
    ).rejects.toMatchObject({ code: "FULL" })
    expect(session.principal).toEqual({ owner: true })
    expect(session.callerRevision).toBe(revision)
  })

  it("keeps whom a session was, and serves it as before, when a second handshake is refused", async () => {
    const { open } = serve()
    const verify = (token: string | undefined): Verdict =>
      token === "phone" ? { device: { id: "d1", name: "Phone" } } : false
    const { client, session } = open({ verify })
    await client.wire.handshake({ protocolVersion: revision, token: "phone" })
    // A token it doesn't know, then a revision it doesn't serve: neither proves anyone else.
    await expect(
      client.wire.handshake({ protocolVersion: revision + 2, token: "stranger" }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    await expect(
      client.wire.handshake({ protocolVersion: oldestClient - 1, token: "phone" }),
    ).rejects.toMatchObject({ code: "INCOMPATIBLE_PROTOCOL" })
    expect(session.principal).toEqual({ device: { id: "d1", name: "Phone" } })
    expect(session.callerRevision).toBe(revision)
    expect(session.authenticated).toBe(true)
    await expect(client.echo("hi")).resolves.toBe("hi")
  })

  it("serves every call of a proven session when the app gives no `permits`", async () => {
    const { open } = serve()
    const verify = (token: string | undefined): Verdict =>
      token === "phone" ? { device: { id: "d1", name: "Phone" } } : token === "secret"
    const owner = open({ verify })
    await owner.handshake()
    const phone = open({ verify })
    await phone.client.wire.handshake({ protocolVersion: revision, token: "phone" })
    await expect(owner.client.echo("hi")).resolves.toBe("hi")
    await expect(phone.client.echo("hi")).resolves.toBe("hi")
    await expect(phone.client.ticks()).resolves.toBeDefined()
  })

  it("asks the app's `permits` of each call, refusing one it forbids while the connection goes on", async () => {
    const failed = vi.fn<(path: readonly string[], error: unknown) => void>()
    const asked: [Session["principal"], string][] = []
    // A device may not echo, told why, nor stream ticks, told nothing.
    const permits = (session: ProvenSession, path: readonly string[]): Permission => {
      asked.push([session.principal, path.join(".")])
      if (!("device" in session.principal)) return true
      if (path[0] === "echo") return { forbidden: "Only the owner may echo." }
      return path[0] !== "ticks"
    }
    const { open, started } = serve({ permits, failed })
    const verify = (token: string | undefined): Verdict =>
      token === "phone" ? { device: { id: "d1", name: "Phone" } } : token === "secret"
    const phone = open({ verify, maxCalls: 1 })
    await phone.client.wire.handshake({ protocolVersion: revision, token: "phone" })
    // The handshake is the wire's: never asked of.
    expect(asked).toEqual([])

    await expect(phone.client.echo("hi")).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
      message: "Only the owner may echo.",
    })
    await expect(phone.client.ticks()).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 })
    // What was refused never ran, holds no call, and leaves the session as it was.
    expect(started).toEqual([])
    expect(phone.session.closed).toBe(false)
    expect(phone.terminate).not.toHaveBeenCalled()
    const made = await phone.client.made()
    await expect(made.next()).resolves.toEqual({ done: false, value: 1 })
    expect(
      failed.mock.calls.map(([path, error]) => [
        path.join("."),
        (error as ORPCError<string, unknown>).code,
      ]),
    ).toEqual([
      ["echo", "FORBIDDEN"],
      ["ticks", "FORBIDDEN"],
    ])

    const owner = open({ verify })
    await owner.handshake()
    await expect(owner.client.echo("hi")).resolves.toBe("hi")
    expect(asked).toEqual([
      [{ device: { id: "d1", name: "Phone" } }, "echo"],
      [{ device: { id: "d1", name: "Phone" } }, "ticks"],
      [{ device: { id: "d1", name: "Phone" } }, "made"],
      [{ owner: true }, "echo"],
    ])
  })

  it("refuses a forbidden call as FORBIDDEN even while the session is at its call limit", async () => {
    const { open, held } = serve({ permits: (_, path) => path[0] !== "echo" })
    const { client, handshake } = open({ maxCalls: 1 })
    await handshake()
    const holding = client.held()
    await expect(client.echo("hi")).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(client.made()).rejects.toMatchObject({ code: "RESOURCE_LIMIT" })
    held.forEach((release) => release())
    await expect(holding).resolves.toBe("released")
  })

  it("asks `permits` only of a session that proved itself", async () => {
    const permits = vi.fn<(session: ProvenSession, path: readonly string[]) => Permission>(
      () => true,
    )
    const { open } = serve({ permits })
    const { client } = open()
    await expect(client.echo("hi")).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    expect(permits).not.toHaveBeenCalled()
  })

  it("answers a call whose `permits` fails as a failure of the app, told and mapped", async () => {
    const failed = vi.fn<(path: readonly string[], error: unknown) => void>()
    const { open } = serve({
      failed,
      permits: () => {
        throw new AppError("No rules.")
      },
    })
    const { client, handshake } = open()
    await handshake()
    await expect(client.echo("hi")).rejects.toMatchObject({ code: "APP", message: "No rules." })
    expect(failed).toHaveBeenCalledWith(["echo"], expect.any(AppError))
  })

  it("tells a refused client why, when the transport says", async () => {
    const { open } = serve()
    const { client, session } = open({ verify: () => ({ refused: "revoked" }) })
    const refused = client.wire.handshake({ protocolVersion: revision, token: "old" })
    await expect(refused).rejects.toMatchObject({
      code: "UNAUTHORIZED",
      data: { reason: "revoked" },
    })
    expect(session.authenticated).toBe(false)
    // One refused with no reason is told none.
    const plain = open({ verify: () => false })
    await expect(
      plain.client.wire.handshake({ protocolVersion: revision, token: "old" }),
    ).rejects.toSatisfy((error: ORPCError<string, unknown>) => error.data === undefined)
  })

  it("ends every session of a revoked device at once, and only those", async () => {
    const closed = vi.fn<(session: Session) => void>()
    const { sessions, open } = serve({ closed })
    const verify = (token: string | undefined): Verdict =>
      token === "secret" || { device: { id: token ?? "", name: "Device" } }
    const proved = async (token: string) => {
      const opened = open({ verify })
      await opened.client.wire.handshake({ protocolVersion: revision, token })
      return opened
    }
    const laptop = await proved("d1")
    const phone = await proved("d2")
    const again = await proved("d1")
    const owner = await proved("secret")
    const stream = await laptop.client.idle()
    const read = stream.next()
    expect(sessions.connected("d1")).toBe(true)

    sessions.revoke("d1")
    expect(closed.mock.calls.map(([session]) => session)).toEqual([laptop.session, again.session])
    expect(sessions.connected("d1")).toBe(false)
    // Their transports end a moment later, once a device that revoked itself is answered.
    expect(laptop.terminate).not.toHaveBeenCalled()
    await new Promise((resolve) => setTimeout(resolve, revokeGraceMs + 20))
    expect(laptop.terminate).toHaveBeenCalledOnce()
    expect(again.terminate).toHaveBeenCalledOnce()
    await expect(read).resolves.toEqual({ done: true, value: undefined })
    await expect(laptop.client.echo("hi")).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    // The other device and the owner go on.
    expect(phone.terminate).not.toHaveBeenCalled()
    await expect(phone.client.echo("hi")).resolves.toBe("hi")
    await expect(owner.client.echo("hi")).resolves.toBe("hi")
    expect(sessions.connected("d2")).toBe(true)
  })

  it("ends every session of a linked server when its link ends, and only those", async () => {
    const closed = vi.fn<(session: Session) => void>()
    const { sessions, open } = serve({ closed })
    const link = (runnerId: string): Verdict => ({ link: { runnerId, name: "vps" } })
    const verify = (token: string | undefined): Verdict =>
      token === "d1" ? { device: { id: "d1", name: "Phone" } } : link(token ?? "")
    const proved = async (token: string) => {
      const opened = open({ verify })
      await opened.client.wire.handshake({ protocolVersion: revision, token })
      return opened
    }
    const vps = await proved("r1")
    const gpu = await proved("r2")
    // A device whose id is the link's runner id is no link.
    const phone = await proved("d1")
    expect(vps.session.principal).toEqual({ link: { runnerId: "r1", name: "vps" } })
    expect(vps.session.device).toBeUndefined()

    sessions.revokeLink("r1")
    expect(closed.mock.calls.map(([session]) => session)).toEqual([vps.session])
    await expect(vps.client.echo("hi")).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    await new Promise((resolve) => setTimeout(resolve, revokeGraceMs + 20))
    expect(vps.terminate).toHaveBeenCalledOnce()
    expect(gpu.terminate).not.toHaveBeenCalled()
    await expect(gpu.client.echo("hi")).resolves.toBe("hi")
    sessions.revokeLink("d1")
    await expect(phone.client.echo("hi")).resolves.toBe("hi")
  })
})
