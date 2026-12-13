import { once } from "node:events"
import { createServer } from "node:https"
import type { AddressInfo } from "node:net"
import { MessageChannel } from "node:worker_threads"

import { connectRunner } from "@novadeck/runner-client"
import { messagePort } from "@novadeck/wire/client"
import { serveLinks, servePort } from "@novadeck/wire/server"
import { vi } from "vitest"

import { Links } from "../links/links.js"
import { cert, key } from "../links/transport.fixture.js"
import { serveWired, wire } from "../runner.js"
import { describe, expect, it as base } from "../test.js"
import { poolRelay } from "../testing/relay.js"
import type { Resources } from "../testing/resources.js"
import { PoolAdmissions } from "./admission.js"
import { proposalDigest } from "./graph.js"
import { PoolJournal } from "./journal.js"
import { newKeys } from "./keys.js"
import { Pool } from "./pool.js"
import { poolChangeId, PoolState } from "./state.js"

// Preserve the pending stage at timeout, before fixture cleanup can finish a late exchange.
// Vitest alone supplies the budget; no stage starts its own timer.
type Waiting = (kind: string, received: () => string) => () => void
const it = base.extend<{ waiting: Waiting }>({
  waiting: async ({ signal, onTestFailed }, use) => {
    const pending = new Set<() => string>()
    let aborted: readonly string[] | undefined
    signal.addEventListener(
      "abort",
      () => {
        aborted = [...pending].map((detail) => detail())
      },
      { once: true },
    )
    onTestFailed(() => {
      const details = aborted ?? [...pending].map((detail) => detail())
      if (details.length) throw new Error(details.join("\n"))
    })
    await use((kind, received) => {
      const detail = () => `Missing ${kind} after ${received() || "(nothing received)"}`
      pending.add(detail)
      return () => {
        pending.delete(detail)
      }
    })
  },
})

const machine = async (
  resources: Resources,
  name: string,
  configured: boolean,
  adoption = true,
  newer = false,
) => {
  const http = createServer({ cert, key })
  http.listen(0, "127.0.0.1")
  await once(http, "listening")
  const publicUrl = "https://127.0.0.1:" + (http.address() as AddressInfo).port
  const relay = await poolRelay(resources)
  const options = {
    name,
    publicUrl,
    linkSocket: { ca: cert },
    tunnel: { adoption, relay: relay.url },
  }
  const parts = wire(options)
  const { store } = parts
  store.settings.savePreference("machines", "true", { now: 1 })
  if (configured) store.tunnel.keys(newKeys(), 1, store.settings.runnerId())
  if (newer) {
    const journal = new PoolJournal(store.queries)
    const id = store.settings.runnerId()
    const state = new PoolState(store, journal, { id, name }, "https://example.test")
    const before = state.current()
    const tx = poolChangeId()
    const proposal = {
      action: "forget" as const,
      target: null,
      before: [before.hash],
      after: [before.hash],
      participants: [id],
    }
    journal.begin({
      tx,
      coordinator: id,
      revision: 54,
      digest: proposalDigest(tx, id, proposal),
      phase: "prepared",
      input: before.roster.version,
      tree: [{ runnerId: id, parent: null, edge: null }],
      proposal,
      pending: [id],
      metadata: {},
    })
  }
  const runner = serveWired(options, parts)
  const links = runner.links
  if (!(links instanceof Links) || !runner.id) throw new Error("Missing runner links")
  const listener = serveLinks(runner.sessions, {
    sendBudgetBytes: 1 << 20,
    heartbeatMs: 30000,
    maxPayloadBytes: 1 << 20,
    path: "/api/link",
    origins: [],
    verify: (token) => links.verify(token),
    arrived: (half, session) => links.arrived(half, session),
  })
  http.on("upgrade", (request, socket, head) => listener.upgrade(request, socket, head))
  resources.defer(async () => {
    await runner.close()
    await listener.close()
    await new Promise<void>((resolve) => http.close(() => resolve()))
  })
  const connect = async () => {
    const { port1, port2 } = new MessageChannel()
    resources.defer(servePort(runner.sessions, port1))
    const client = await connectRunner(messagePort(port2))
    resources.defer(() => client.close())
    return client
  }
  const client = await connect()
  return { id: runner.id, client, connect, store, links, journal: new PoolJournal(store.queries) }
}
type Machine = Awaited<ReturnType<typeof machine>>
const greeted = (a: Machine, b: Machine, waiting: Waiting) =>
  new Promise<void>((resolve) => {
    const done = waiting(`greeting from ${b.id} on ${a.id}`, () => JSON.stringify(a.links.list()))
    const stop = a.links.subscribe(() => inspect())
    const inspect = () => {
      if (!a.links.poolSession(b.id)) return
      stop()
      done()
      resolve()
    }
    inspect()
  })
const pair = async (a: Machine, b: Machine, waiting: Waiting) => {
  const invite = a.links.invite()
  await b.links.join(invite.url, invite.invite)
  await Promise.all([greeted(a, b, waiting), greeted(b, a, waiting)])
}

// Exercise the revision 53 two-decision flow independently of the link scheduler.
const explicit = (resources: Resources) => {
  const spy = vi.spyOn(PoolAdmissions.prototype, "connect").mockResolvedValue(undefined)
  resources.defer(() => {
    spy.mockRestore()
  })
}

describe("shared phones through the production router", () => {
  it("joins over a verified invite without a second approval", async ({ resources }) => {
    const a = await machine(resources, "desk", true)
    const b = await machine(resources, "laptop", false)
    const invite = await a.client.machines.invite()
    const watch = b.client.machines.watchPool()
    await watch.next()
    await b.client.machines.join(invite.url, invite.invite)
    for await (const view of watch) {
      if (view.members.length !== 2) continue
      expect(view.confirmations).toEqual([])
      expect(view.members.map((m) => m.runner.id)).toEqual([a.id, b.id].toSorted())
      expect(view.slot).toBe(a.journal.current()?.roster.head?.slot)
      return
    }
    throw new Error("Missing membership")
  })
  it("rotates the founder's slot, retires unspent machine invites and requires a new owner secret", async ({
    resources,
  }) => {
    const a = await machine(resources, "desk", true, false)
    const b = await machine(resources, "laptop", false, false)
    const invite = a.links.invite()
    const old = (await a.client.tunnel.status()).slot
    a.store.tunnel.set({
      secret: "old-secret",
      secretRelay: "https://relay.example",
      relay: "https://relay.example",
    })
    expect(await a.client.tunnel.forget()).toEqual({ phones: 0 })
    const status = await a.client.tunnel.status()
    expect(status.slot).not.toBe(old)
    expect(status.recovery).toBe("change-secret")
    expect(a.store.tunnel.get()?.secret).toBeNull()
    await expect(b.links.join(invite.url, invite.invite)).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
    expect(a.journal.current()?.roster.members).toHaveLength(1)
  })

  it("keeps a later revision's durable vote fenced on rollback and names the required update", async ({
    resources,
  }) => {
    const a = await machine(resources, "desk", true, false, true)
    expect(await a.client.tunnel.status()).toMatchObject({
      connected: false,
      reason: "update-novadeck",
      problem: "Update Novadeck to finish joining.",
    })
    await expect(a.client.tunnel.forget()).rejects.toMatchObject({ code: "CONFLICT" })
    expect(a.journal.locked()?.revision).toBe(54)
  })

  it("reads a stable singleton and opens an empty watch without creating pool state", async ({
    resources,
  }) => {
    const a = await machine(resources, "desk", true, false)
    const b = await machine(resources, "server", false, false)
    const view = await a.client.machines.pool()
    expect(view).toMatchObject({
      self: { id: a.id, name: "desk" },
      slot: (await a.client.tunnel.status()).slot,
      version: expect.any(String),
      members: [{ runner: { id: a.id, name: "desk" }, direct: false }],
      requests: [],
      admissions: [],
      change: null,
      lastChange: null,
      recent: [],
    })
    expect(await a.client.machines.pool()).toEqual(view)
    const watch = b.client.machines.watchPool()
    expect((await watch.next()).value).toEqual({
      self: { id: b.id, name: "server" },
      slot: null,
      version: null,
      members: [],
      requests: [],
      admissions: [],
      change: null,
      lastChange: null,
      recent: [],
    })
    expect(b.store.tunnel.get()).toBeUndefined()
    expect(a.journal.current()).toBeUndefined()
    expect(b.journal.current()).toBeUndefined()
    await watch.return?.()
  })

  it("sanitizes the roster for both view calls without changing the committed name", async ({
    resources,
  }) => {
    const a = await machine(resources, "desk", true, false)
    const name = "desk\u0001🌿"
    const state = new PoolState(a.store, a.journal, { id: a.id, name }, "https://example.test")
    const committed = state.current()
    const view = await a.client.machines.pool()
    expect(view.members[0]?.runner.name).toBe("desk\uFFFD🌿")
    const watch = a.client.machines.watchPool()
    expect((await watch.next()).value).toEqual(view)
    await watch.return?.()
    expect(a.journal.current()).toEqual(committed)
    expect(a.journal.current()?.roster.members[0]?.name).toBe(name)
  })

  it("treats a founder without a birth stamp like the first pool write", async ({ resources }) => {
    const a = await machine(resources, "desk", true, false)
    void a.store.queries.run`UPDATE tunnel SET born=NULL WHERE id=1`
    expect(a.store.tunnel.get()?.founder).toBe(a.id)
    expect(await a.client.machines.pool()).toMatchObject({ slot: null, version: null, members: [] })
    expect(a.journal.current()).toBeUndefined()
    const state = new PoolState(
      a.store,
      a.journal,
      { id: a.id, name: "desk" },
      "https://example.test",
    )
    expect(state.current().roster.head).toBeNull()
  })

  it("updates a watch on admission alone without treating the watch as a preview", async ({
    resources,
    waiting,
  }) => {
    explicit(resources)
    const a = await machine(resources, "desk", true)
    const b = await machine(resources, "server", false)
    await pair(a, b, waiting)
    const watch = a.client.machines.watchPool()
    expect((await watch.next()).value).toMatchObject({ admissions: [] })
    const update = watch.next()
    await expect(b.client.machines.joinPlan(a.id)).rejects.toMatchObject({ code: "CONFLICT" })
    let view = (await update).value
    // Starting the first proposal can commit the founder's singleton version
    // before its preview is ready. This is a separate, complete snapshot.
    if (view?.admissions.length === 0) {
      expect(view.version).toBe(a.journal.current()?.roster.version)
      view = (await watch.next()).value
    }
    if (!view) throw new Error("Missing pool view")
    const [request] = view.admissions
    expect(request).toMatchObject({
      phase: "review",
      joining: { id: b.id },
      sponsor: { id: a.id },
      version: view.version,
      slot: view.slot,
    })
    expect(Object.keys(request!).toSorted()).toEqual([
      "digest",
      "joining",
      "phase",
      "slot",
      "sponsor",
      "tx",
      "version",
    ])
    await expect(
      a.client.machines.approve(request!.tx, request!.digest, true),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    const [preview] = await a.client.machines.admissions()
    const outgoing = b.client.machines.watchPool()
    const phase = async (wanted: string) => {
      for (;;) {
        // eslint-disable-next-line no-await-in-loop -- The same watch can deliver a pre-preview snapshot first.
        const { value: event, done } = await outgoing.next()
        if (done) throw new Error("Missing outgoing request")
        const row = event.requests.find((r) => r.tx === request!.tx)
        if (row?.phase === wanted) return row
      }
    }
    await phase("review")
    const plan = await b.client.machines.joinPlan(a.id)
    expect(plan.tx).toBe(request!.tx)
    const withdrawal = phase("withdrawn")
    const declined = watch.next()
    await a.client.machines.approve(preview!.tx, preview!.digest, false)
    expect((await declined).value).toMatchObject({
      admissions: [{ tx: request!.tx, phase: "withdrawn" }],
    })
    expect(await withdrawal).toMatchObject({ tx: plan.tx, phase: "withdrawn" })
    await expect(b.client.machines.joinPool(plan.tx)).rejects.toMatchObject({ code: "CONFLICT" })
    expect((await b.client.machines.pool()).requests).toMatchObject([
      { tx: plan.tx, phase: "withdrawn" },
    ])
    await outgoing.return?.()
    await watch.return?.()
  })

  it("wakes another owner's watch when the approving session closes", async ({
    resources,
    waiting,
  }) => {
    explicit(resources)
    const a = await machine(resources, "desk", true)
    const b = await machine(resources, "server", false)
    await pair(a, b, waiting)
    const observer = await a.connect()
    const watch = observer.machines.watchPool()
    await watch.next()
    await expect(b.client.machines.joinPlan(a.id)).rejects.toMatchObject({ code: "CONFLICT" })
    const phase = async (wanted: string) => {
      for (;;) {
        // eslint-disable-next-line no-await-in-loop -- The founder may publish its initial roster first.
        const event = await watch.next()
        if (event.done) throw new Error("Missing admission")
        const admission = event.value.admissions[0]
        if (admission?.phase === wanted) return admission.tx
      }
    }
    const tx = await phase("review")
    const [request] = await a.client.machines.admissions()
    await a.client.machines.approve(tx, request!.digest, true)
    expect(await phase("waiting")).toBe(tx)
    const ended = phase("withdrawn")
    await a.client.close()
    expect(await ended).toBe(tx)
    expect(await observer.machines.admissions()).toEqual([])
    await watch.return?.()
  })

  it("keeps adoption dormant after both greetings", async ({ resources, waiting }) => {
    const a = await machine(resources, "desk", true, false)
    const b = await machine(resources, "laptop", false, false)
    await pair(a, b, waiting)
    await expect(b.client.machines.joinPlan(a.id)).rejects.toMatchObject({ code: "CONFLICT" })
    expect(a.journal.current()).toBeUndefined()
    expect(b.journal.current()).toBeUndefined()
    expect(await a.client.machines.admissions()).toEqual([])
    await a.client.tunnel.forget()
    const roster = a.journal.current()!.roster
    expect(roster.members).toHaveLength(1)
    await expect(
      b.links.poolSession(a.id)!.client.link.tunnel({ kind: "offer", tx: poolChangeId(), roster }),
    ).resolves.toEqual({ result: "outdated" })
  })

  for (const action of ["remove", "forget", "split", "edge", "surrender"] as const)
    it(`requires both owner decisions, withholds an unadmitted seed, then applies ${action}`, async ({
      resources,
      waiting,
    }) => {
      const a = await machine(resources, "desk", true)
      explicit(resources)
      const b = await machine(resources, "laptop", action === "surrender")
      await pair(a, b, waiting)
      const received: string[] = []
      let third: Machine | undefined
      const events = new EventTarget()
      let first: string | undefined
      const original = Pool.prototype.receive
      const spy = vi.spyOn(Pool.prototype, "receive").mockImplementation(async function (
        this: Pool,
        session,
        input,
      ) {
        const reply = await original.call(this, session, input)
        received.push(input.kind + " " + reply.result)
        if (
          input.kind === "commit" &&
          third &&
          [a, b, third].every((node) => node.journal.current()?.roster.edges.length === 3)
        )
          events.dispatchEvent(new Event("triangle"))
        events.dispatchEvent(new Event(input.kind))
        if (input.kind === "commit" && reply.result === "committed")
          events.dispatchEvent(new Event(input.tx + "-" + input.to))
        if (input.kind === "release" && reply.result === "kept" && input.tx !== first)
          events.dispatchEvent(new Event("cut-release"))
        return reply
      })
      resources.defer(() => {
        spy.mockRestore()
      })
      // Register before the triggering call. The test timeout bounds the whole
      // exchange, including the last commit across all three live runners.
      const heard = (kind: string) =>
        new Promise<void>((resolve) => {
          const done = waiting(kind, () => received.join(", "))
          events.addEventListener(
            kind,
            () => {
              done()
              resolve()
            },
            { once: true },
          )
        })
      const preview = heard("preview")
      const requestPreview =
        action === "forget" ? a.client.machines.joinPlan(b.id) : b.client.machines.joinPlan(a.id)
      await expect(requestPreview).rejects.toMatchObject({ code: "CONFLICT" })
      await preview
      const plan = await b.client.machines.joinPlan(a.id)
      expect(plan).toMatchObject({ phones: 0, roster: [{ id: a.id, name: "desk" }] })
      first = plan.tx
      await b.client.machines.joinPool(plan.tx)
      expect(received.some((line) => line.startsWith("prepare"))).toBe(false)
      if (action === "surrender") {
        expect(b.store.tunnel.get()).toBeDefined()
        expect(received.some((line) => /^(surrender|offer|drop) /.test(line))).toBe(false)
      } else expect(b.store.tunnel.get()).toBeUndefined()
      const [request] = await a.client.machines.admissions()
      expect(request!.tx).toBe(plan.tx)
      const committed = heard("commit")
      await a.client.machines.approve(request!.tx, request!.digest, true)
      await committed
      expect(a.journal.current()?.roster.members).toHaveLength(2)
      expect(b.journal.current()).toEqual(a.journal.current())
      expect(b.store.tunnel.get()).toBeUndefined()
      await expect(b.client.tunnel.set({ enabled: true })).rejects.toMatchObject({
        code: "CONFLICT",
      })
      expect(b.store.tunnel.get()).toBeUndefined()
      expect(received.some((line) => line.startsWith("state"))).toBe(false)
      if (action === "surrender") {
        expect(received).toContain("surrender kept")
        expect(received).toContain("offer kept")
        expect(b.journal.current()?.roster.head?.slot).toBe(plan.slot)
        return
      }
      if (action === "split" || action === "edge") {
        const c = await machine(resources, "server", false)
        await pair(b, c, waiting)
        const nextPreview = heard("preview")
        await expect(c.client.machines.joinPlan(b.id)).rejects.toMatchObject({ code: "CONFLICT" })
        await nextPreview
        const next = await c.client.machines.joinPlan(b.id)
        expect(next.roster).toHaveLength(2)
        await c.client.machines.joinPool(next.tx)
        const [incoming] = await b.client.machines.admissions()
        expect(incoming!.tx).toBe(next.tx)
        const joined = Promise.all([heard(next.tx + "-" + a.id), heard(next.tx + "-" + c.id)])
        await b.client.machines.approve(next.tx, incoming!.digest, true)
        await joined
        const before = a.journal.current()!
        expect(before.roster.members).toHaveLength(3)
        expect(c.journal.current()).toEqual(before)
        expect(await a.client.machines.rename(c.id, "Home PC")).toMatchObject({ word: "home-pc" })
        expect(
          (await a.client.machines.pool()).members.find((row) => row.runner.id === c.id),
        ).toMatchObject({ through: b.id, runner: { name: "home-pc" } })
        expect(a.journal.current()).toEqual(before)
        if (action === "edge") {
          third = c
          const triangle = heard("triangle")
          await pair(a, c, waiting)
          await triangle
          third = undefined
          expect(a.journal.current()?.roster.head).toEqual(before.roster.head)
          expect(a.journal.current()?.roster.members).toEqual(before.roster.members)
          expect(await a.client.machines.removePlan(b.id)).toMatchObject({ cut: [], away: [] })
          return
        }
        await expect(a.client.machines.remove(b.id)).rejects.toMatchObject({ code: "CONFLICT" })
        const cut = await a.client.machines.removePlan(b.id)
        expect(cut.cut).toEqual([{ id: c.id, name: "server" }])
        const done = Promise.all([heard(cut.tx + "-" + b.id), heard(cut.tx + "-" + c.id)])
        await a.client.machines.removePool(b.id, cut.tx)
        await done
        expect(a.journal.current()?.roster.head?.slot).not.toBe(before.roster.head?.slot)
        expect(a.journal.current()?.roster.members).toHaveLength(1)
        expect(b.journal.current()?.roster.head).toEqual(before.roster.head)
        expect(b.journal.current()?.roster.members).toHaveLength(2)
        expect(c.journal.current()).toEqual(b.journal.current())
        expect(b.journal.current()?.drops[0]?.runnerId).toBe(a.id)
        expect(a.links.runner(b.id)).toBeUndefined()
        expect(b.links.runner(c.id)).toBeDefined()
        return
      }
      if (action === "forget") {
        const old = a.journal.current()!.roster.head!.slot
        const [, reply] = await Promise.all([heard("commit"), a.client.tunnel.forget()])
        expect(reply).toEqual({ phones: 0, shared: true })
        expect(a.journal.current()).toEqual(b.journal.current())
        expect(a.journal.current()!.roster.head?.slot).not.toBe(old)
        expect(a.journal.current()!.drops).toEqual([])
        expect(b.store.tunnel.get()).toBeUndefined()
        return
      }
      const release = heard("cut-release")
      const removed = heard("commit")
      await Promise.all([a.client.machines.remove(b.id), removed])
      expect(a.journal.current()?.roster.members.map((m) => m.runnerId)).toEqual([a.id])
      expect(a.journal.current()?.drops).toHaveLength(1)
      expect(b.journal.current()).toBeUndefined()
      expect(a.links.runner(b.id)).toBeUndefined()
      expect(b.links.runner(a.id)).toBeUndefined()
      expect(b.store.tunnel.get()).toBeUndefined()
      await release
      expect(
        b.store.queries
          .get`SELECT count(*) AS n FROM tunnel_routes WHERE json_extract(payload,'$.cut')=1 AND json_extract(payload,'$.released')=1`
          ?.n,
      ).toBe(1)
    })
})
