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
import { describe, expect, it } from "../test.js"
import type { Resources } from "../testing/resources.js"
import { PoolJournal } from "./journal.js"
import { newKeys } from "./keys.js"
import { Pool } from "./pool.js"

const machine = async (
  resources: Resources,
  name: string,
  configured: boolean,
  adoption = true,
) => {
  const http = createServer({ cert, key })
  http.listen(0, "127.0.0.1")
  await once(http, "listening")
  const publicUrl = "https://127.0.0.1:" + (http.address() as AddressInfo).port
  const options = { name, publicUrl, linkSocket: { ca: cert }, tunnel: { adoption } }
  const parts = wire(options)
  const { store } = parts
  store.settings.savePreference("machines", "true", { now: 1 })
  if (configured) store.tunnel.keys(newKeys(), 1, store.settings.runnerId())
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
  const { port1, port2 } = new MessageChannel()
  resources.defer(servePort(runner.sessions, port1))
  const client = await connectRunner(messagePort(port2))
  resources.defer(() => client.close())
  return { id: runner.id, client, store, links, journal: new PoolJournal(store.queries) }
}
type Machine = Awaited<ReturnType<typeof machine>>
const greeted = (a: Machine, b: Machine) =>
  new Promise<void>((resolve, reject) => {
    const signal = AbortSignal.timeout(5000)
    const stop = a.links.subscribe(() => inspect())
    function inspect() {
      if (!a.links.poolSession(b.id)) return
      stop()
      resolve()
    }
    signal.addEventListener(
      "abort",
      () => {
        stop()
        reject(new Error("No verified greeting"))
      },
      { once: true },
    )
    inspect()
  })
const pair = async (a: Machine, b: Machine) => {
  const invite = a.links.invite()
  await b.links.join(invite.url, invite.invite)
  await Promise.all([greeted(a, b), greeted(b, a)])
}

describe("shared phones through the production router", () => {
  it("keeps adoption dormant after both greetings", async ({ resources }) => {
    const a = await machine(resources, "desk", true, false)
    const b = await machine(resources, "laptop", false, false)
    await pair(a, b)
    await expect(b.client.machines.joinPlan(a.id)).rejects.toMatchObject({ code: "CONFLICT" })
    expect(a.journal.current()).toBeUndefined()
    expect(b.journal.current()).toBeUndefined()
    expect(await a.client.machines.admissions()).toEqual([])
  })

  for (const action of ["remove", "forget"] as const)
    it(`requires both owner decisions, withholds an unadmitted seed, then applies ${action}`, async ({
      resources,
    }) => {
      const a = await machine(resources, "desk", true)
      const b = await machine(resources, "laptop", false)
      await pair(a, b)
      const received: string[] = []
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
        events.dispatchEvent(new Event(input.kind))
        if (input.kind === "release" && reply.result === "kept" && input.tx !== first)
          events.dispatchEvent(new Event("cut-release"))
        return reply
      })
      resources.defer(() => {
        spy.mockRestore()
      })
      const heard = (kind: string) =>
        new Promise<void>((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error("Missing " + kind + " after " + received.join(", "))),
            6000,
          )
          timer.unref()
          events.addEventListener(
            kind,
            () => {
              clearTimeout(timer)
              resolve()
            },
            { once: true },
          )
        })
      const preview = heard("preview")
      await expect(b.client.machines.joinPlan(a.id)).rejects.toMatchObject({ code: "CONFLICT" })
      await preview
      const plan = await b.client.machines.joinPlan(a.id)
      expect(plan).toMatchObject({ phones: 0, roster: [{ id: a.id, name: "desk" }] })
      first = plan.tx
      await b.client.machines.joinPool(plan.tx)
      expect(received.some((line) => line.startsWith("prepare"))).toBe(false)
      expect(b.store.tunnel.get()).toBeUndefined()
      const [request] = await a.client.machines.admissions()
      expect(request!.tx).toBe(plan.tx)
      const committed = heard("commit")
      await a.client.machines.approve(request!.tx, request!.digest, true)
      await committed
      expect(a.journal.current()?.roster.members).toHaveLength(2)
      expect(b.journal.current()).toEqual(a.journal.current())
      expect(b.store.tunnel.get()).toBeUndefined()
      expect(received.some((line) => line.startsWith("state"))).toBe(false)
      if (action === "forget") {
        const old = a.journal.current()!.roster.head!.slot
        const [, reply] = await Promise.all([heard("commit"), a.client.tunnel.forget()])
        expect(reply).toEqual({ phones: 0 })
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
