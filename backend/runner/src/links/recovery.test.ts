import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { createServer } from "node:https"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { compatibility, contract, type LinkDropInput } from "@novadeck/protocol"
import {
  createSessions,
  serveLinks,
  type Session,
  type SessionContext,
} from "@novadeck/wire/server"
import { implement, ORPCError } from "@orpc/server"

import { DomainError } from "../errors.js"
import { permits } from "../permits.js"
import { describe, expect, it } from "../test.js"
import type { Resources } from "../testing/resources.js"
import { WorkspaceStore } from "../workspaces/store.js"
import { credentialId, Links, removedMs } from "./links.js"
import { cert, key } from "./transport.fixture.js"

const id = Buffer.alloc(16).toString("base64url")
const check = { kind: "check" as const, tx: id, slot: "a".repeat(26), runnerId: randomUUID() }
const recoveryCalls = new Set(["link.hello", "link.tunnel", "link.device", "link.drop"])

const peer = async (resources: Resources, name: string) => {
  const folder = mkdtempSync(join(tmpdir(), "novadeck-link-recovery-"))
  resources.defer(() => rmSync(folder, { recursive: true, force: true }))
  const database = join(folder, "workspace.sqlite")
  let store = new WorkspaceStore(database)
  const self = { id: randomUUID(), name }
  const http = createServer({ cert, key })
  http.listen(0, "127.0.0.1")
  await once(http, "listening")
  const url = `https://127.0.0.1:${(http.address() as AddressInfo).port}`
  const retained = new Set<string>()
  const scoped = new Map<string, Exclude<LinkDropInput, undefined>>()
  const incoming: Session[] = []
  const drops: LinkDropInput[] = []
  const trace: unknown[] = []
  let at = Date.now()
  let names = 0
  const stateListeners = new Set<() => void>()
  let links!: Links
  const attach = () => {
    links = new Links({
      records: store.links,
      self,
      publicUrl: url,
      socket: { ca: cert },
      now: () => at,
      retryDelay: () => 10,
    })
    links.attachPool(
      () => ({}),
      () => {
        for (const listener of stateListeners) listener()
      },
      (runner) => retained.has(runner),
      (runner) => scoped.get(runner),
    )
  }
  attach()
  const api = implement({
    link: {
      pair: contract.link.pair,
      hello: contract.link.hello,
      tunnel: contract.link.tunnel,
      drop: contract.link.drop,
      names: contract.link.names,
      device: contract.link.device,
      roster: contract.link.roster,
    },
  }).$context<SessionContext>()
  const sessions = createSessions({
    revision: compatibility.revision,
    oldestClient: compatibility.oldestClient,
    server: self,
    permits: (session, path) =>
      links.restricted(session) && !recoveryCalls.has(path.join("."))
        ? false
        : permits(session, path, (greeting) => links.greetedOn(greeting)),
    closed: (session) => links.ended(session),
    error: (error) =>
      error instanceof DomainError ? new ORPCError(error.code, { message: error.message }) : error,
    router: {
      link: {
        pair: api.link.pair.handler(({ input, context }) =>
          links.pair(input.runner, context.session, input.verifiedWss),
        ),
        hello: api.link.hello.handler(({ input, context }) => {
          incoming.push(context.session)
          return links.hello(input.runner, context.session, input.verifiedWss)
        }),
        tunnel: api.link.tunnel.handler(({ context }) => {
          const good = links.recoverySessionOn(context.session)
          if (!good)
            trace.push({
              session: context.session.id,
              closed: context.session.closed,
              live: [...links["live"].values()].map((live) => ({
                hello: live.hello,
                state: live.wire.status.value.state,
                incoming: live.connection?.incoming.id,
                closed: live.connection?.incoming.closed,
                greeted: live.connection ? links.greetedOn(live.connection.incoming) : false,
              })),
            })
          return good ? { result: "kept" as const } : { result: "insecure-link" as const }
        }),
        drop: api.link.drop.handler(({ input, context }) => {
          if (links.restricted(context.session) && input === undefined)
            throw new DomainError("FORBIDDEN")
          drops.push(input)
          links.dropped(context.session, input !== undefined)
        }),
        roster: api.link.roster.handler(async function* ({ signal }) {
          yield { type: "synced" as const }
          await new Promise<void>((done) => {
            resources.defer(done)
            if (signal?.aborted) done()
            else signal?.addEventListener("abort", () => done(), { once: true })
          })
        }),
        names: api.link.names.handler(() => {
          names += 1
        }),
        device: api.link.device.handler(({ input, context }) => {
          if (links.restricted(context.session) && input.key === undefined)
            throw new DomainError("FORBIDDEN")
          return { credential: null }
        }),
      },
    },
  })
  links.serve(sessions)
  const listener = serveLinks(sessions, {
    path: "/api/link",
    origins: [],
    sendBudgetBytes: 1 << 20,
    heartbeatMs: 30_000,
    maxPayloadBytes: 1 << 20,
    verify: (token) => links.verify(token),
    arrived: (half, session) => links.arrived(half, session),
  })
  http.on("upgrade", (request, socket, head) => listener.upgrade(request, socket, head))
  resources.defer(async () => {
    links.close()
    await listener.close()
    await new Promise<void>((done) => http.close(() => done()))
    store.close()
  })
  return {
    subscribe: (observer: () => void) => {
      stateListeners.add(observer)
      return () => stateListeners.delete(observer)
    },
    defer: (cleanup: () => void) => resources.defer(cleanup),
    self,
    retained,
    scoped,
    incoming,
    drops,
    trace,
    debug: () =>
      [...links["live"].values()].map((live) => ({
        hello: live.hello,
        state: live.wire.status.value.state,
        incoming: live.connection?.incoming.id,
        closed: live.connection?.incoming.closed,
        greeted: live.connection ? links.greetedOn(live.connection.incoming) : false,
      })),
    get links() {
      return links
    },
    get records() {
      return store.links
    },
    get names() {
      return names
    },
    advance: () => {
      at += removedMs + 1
    },
    restart: () => {
      links.close()
      store.close()
      store = new WorkspaceStore(database)
      attach()
      links.serve(sessions)
    },
  }
}

type Peer = Awaited<ReturnType<typeof peer>>
const until = (host: Peer, ready: () => boolean) =>
  new Promise<void>((done, reject) => {
    const timeout = setTimeout(() => {
      stop()
      reject(
        new Error(
          JSON.stringify({
            peer: host.self.name,
            records: host.records.all().map((record) => ({
              secure: record.securePair,
              removed: record.removedAt,
              recovery: host.links.recoverySession(record.runnerId) !== undefined,
            })),
            incoming: host.incoming.length,
            list: host.links.list(),
          }),
        ),
      )
    }, 10_000)
    const inspect = () => {
      if (!ready()) return
      stop()
      clearTimeout(timeout)
      done()
    }
    const stop = host.subscribe(inspect)
    host.defer(() => {
      stop()
      clearTimeout(timeout)
    })
    inspect()
  })
const linked = async (resources: Resources) => {
  const a = await peer(resources, "A")
  const b = await peer(resources, "B")
  const invite = a.links.invite()
  await b.links.join(invite.url, invite.invite)
  await Promise.all([
    until(a, () => a.links.poolSession(b.self.id) !== undefined),
    until(b, () => b.links.poolSession(a.self.id) !== undefined),
  ])
  return { a, b }
}
const restrict = async (a: Peer, b: Peer) => {
  a.retained.add(b.self.id)
  b.retained.add(a.self.id)
  a.links.refreshPool()
  b.links.refreshPool()
  await Promise.all([
    until(a, () => a.links.recoverySession(b.self.id) !== undefined),
    until(b, () => b.links.recoverySession(a.self.id) !== undefined),
  ])
}

describe("links retained for pool recovery", () => {
  it("closes old ordinary clients and exposes only exact verified recovery sessions after a cut", async ({
    resources,
  }) => {
    const { a, b } = await linked(resources)
    const old = b.links.session(a.self.id)!
    const oldIncoming = a.incoming.at(-1)!
    const edge = credentialId(b.records.find(a.self.id)!.reach)
    await old.client.link.names({ devices: [] })
    const stream = await old.client.link.roster(undefined)
    expect(await stream.next()).toMatchObject({ done: false, value: { type: "synced" } })
    const ended = stream.next().then(
      (result) => result.done,
      () => true,
    )
    expect(a.names).toBe(1)
    await restrict(a, b)
    expect(old.channel.open).toBe(false)
    expect(await ended).toBe(true)
    expect(a.links.restricted(oldIncoming)).toBe(true)
    expect(a.links.recoverySessionOn(oldIncoming)).toBe(false)
    expect(a.links.list()).toEqual([])
    expect(b.links.runner(a.self.id)).toBeUndefined()
    expect(b.links.runners()).toEqual([])
    expect(b.links.session(a.self.id)).toBeUndefined()
    expect(b.links.poolSession(a.self.id)).toBeUndefined()
    expect(credentialId(b.records.find(a.self.id)!.reach)).toBe(edge)
    await expect(old.client.link.names({ devices: [] })).rejects.toBeDefined()
    const recovery = b.links.recoverySession(a.self.id)!
    await expect(recovery.client.link.tunnel(check)).resolves.toEqual({ result: "kept" })
    await expect(recovery.client.link.names({ devices: [] })).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
    await expect(recovery.client.link.drop(undefined)).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(
      recovery.client.link.device({ device: { id, name: "Phone" }, revoke: false }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(a.names).toBe(1)
    expect(() => b.links.remove(a.self.id)).toThrow(/recovery work/)
    const invite = a.links.invite()
    await expect(b.links.join(invite.url, invite.invite)).rejects.toMatchObject({
      code: "CONFLICT",
    })
    expect(credentialId(b.records.find(a.self.id)!.reach)).toBe(edge)
  })

  it("restores retained credentials beyond notice expiry without exposing a machine or legacy drop", async ({
    resources,
  }) => {
    const { a, b } = await linked(resources)
    await restrict(a, b)
    const queued = b.links.recoverySession(a.self.id)!
    const previousA = a.links.recoverySession(b.self.id)!
    const edge = credentialId(b.records.find(a.self.id)!.reach)
    b.records.leave(a.self.id, 1)
    b.advance()
    b.restart()
    await Promise.all([
      until(a, () => {
        const current = a.links.recoverySession(b.self.id)
        return current !== undefined && current !== previousA
      }),
      until(b, () => b.links.recoverySession(a.self.id) !== undefined),
    ])
    expect(credentialId(b.records.find(a.self.id)!.reach)).toBe(edge)
    expect(b.links.recoverySession(a.self.id, queued)).toBeUndefined()
    expect(b.links.list()).toEqual([])
    expect(b.links.untold()).toEqual([])
    expect(a.drops).toEqual([])
    const answer = await b.links.recoverySession(a.self.id)!.client.link.tunnel(check)
    expect({ answer, trace: a.trace }).toEqual({ answer: { result: "kept" }, trace: [] })
  })

  it("finishes only a scoped verified departure after release, and permits an unrelated later credential", async ({
    resources,
  }) => {
    const { a, b } = await linked(resources)
    await restrict(a, b)
    const old = b.links.recoverySession(a.self.id)!
    const edge = credentialId(b.records.find(a.self.id)!.reach)
    const scoped: Exclude<LinkDropInput, undefined> = {
      scope: "edge",
      edge,
      slot: "a".repeat(26),
      member: id,
    }
    b.scoped.set(a.self.id, scoped)
    const previousA = a.links.recoverySession(b.self.id)!
    b.links.retire(a.self.id)
    await until(a, () => {
      const current = a.links.recoverySession(b.self.id)
      return current !== undefined && current !== previousA
    })
    b.links.refreshPool()
    await Promise.all([
      until(a, () => a.records.find(b.self.id) === undefined),
      until(b, () => b.records.find(a.self.id) === undefined),
    ])
    expect(a.drops.length).toBeGreaterThan(0)
    for (const drop of a.drops) expect(drop).toEqual(scoped)
    expect(b.links.recoverySession(a.self.id, old)).toBeUndefined()
    a.retained.clear()
    b.retained.clear()
    b.scoped.clear()
    const invite = a.links.invite()
    await b.links.join(invite.url, invite.invite)
    await Promise.all([
      until(a, () => a.links.poolSession(b.self.id) !== undefined),
      until(b, () => b.links.poolSession(a.self.id) !== undefined),
    ])
    expect(credentialId(b.records.find(a.self.id)!.reach)).not.toBe(edge)
    expect(b.links.list()).toHaveLength(1)
  })
})
