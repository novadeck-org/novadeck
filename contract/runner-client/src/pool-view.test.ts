import type { PoolView } from "@novadeck/protocol"
import { ORPCError } from "@orpc/server"
import { describe, expect, it, onTestFinished } from "vitest"

import { api, fakeRunner } from "./runner.test-support.js"

const self = { id: "00000000-0000-4000-8000-000000000001", name: "laptop" }
const peer = { id: "00000000-0000-4000-8000-000000000002", name: "server" }
const empty: PoolView = {
  self,
  slot: null,
  version: null,
  members: [],
  requests: [],
  admissions: [],
  change: null,
  lastChange: null,
  recent: [],
}
const requested: PoolView = {
  ...empty,
  requests: [{ peer, tx: null, phase: "requested" }],
  recent: [{ tx: "A".repeat(22), action: "join", phase: "delivering", outcome: "committed" }],
}
const never = new Promise<never>(() => {})

describe("revision 53 pool view calls", () => {
  it("reads and streams complete replacement snapshots with void inputs", async () => {
    const inputs: unknown[] = []
    const { runner } = await fakeRunner({
      machines: {
        pool: api.machines.pool.handler(({ input }) => {
          inputs.push(input)
          return requested
        }),
        watchPool: api.machines.watchPool.handler(async function* ({ input }) {
          inputs.push(input)
          yield requested
          yield empty
        }),
      },
    })
    expect(runner.supports("machines.pool")).toBe(true)
    expect(runner.supports("machines.watchPool")).toBe(true)
    expect(await runner.machines.pool()).toEqual(requested)
    const watch = runner.machines.watchPool()
    onTestFinished(() => void watch.return?.())
    expect(await watch.next()).toEqual({ value: requested, done: false })
    expect(await watch.next()).toEqual({ value: empty, done: false })
    expect(inputs).toEqual([undefined, undefined])
  })

  it("rejects both procedures locally on an older runner and preserves ordinary links", async () => {
    let views = 0
    const { runner } = await fakeRunner(
      {
        machines: {
          pool: api.machines.pool.handler(() => {
            views++
            return empty
          }),
          watchPool: api.machines.watchPool.handler(async function* () {
            views++
            yield empty
          }),
          list: api.machines.list.handler(() => []),
        },
      },
      { revision: 52 },
    )
    expect(runner.supports("machines.pool")).toBe(false)
    expect(runner.supports("machines.watchPool")).toBe(false)
    await expect(runner.machines.pool()).rejects.toMatchObject({ code: "UNSUPPORTED" })
    const watch = runner.machines.watchPool()
    await expect(watch.next()).rejects.toMatchObject({ code: "UNSUPPORTED" })
    expect(await watch.next()).toEqual({ done: true, value: undefined })
    expect(views).toBe(0)
    expect(await runner.machines.list()).toEqual([])
  })

  it("restarts with a fresh full snapshot on a replacement connection", async () => {
    let opened = 0
    const { runner, drop } = await fakeRunner({
      machines: {
        watchPool: api.machines.watchPool.handler(async function* () {
          opened++
          yield opened === 1 ? requested : empty
          await never
        }),
      },
    })
    const watch = runner.machines.watchPool()
    onTestFinished(() => void watch.return?.())
    expect(await watch.next()).toEqual({ value: requested, done: false })
    const pending = watch.next()
    drop()
    expect(await pending).toEqual({ value: empty, done: false })
    expect(opened).toBe(2)
  })

  it("rejects a pending read without sending a watch after reconnecting to revision 52", async () => {
    let opened = 0
    const options = { revision: 53 }
    const { runner, drop } = await fakeRunner(
      {
        machines: {
          watchPool: api.machines.watchPool.handler(async function* () {
            opened++
            yield empty
            await never
          }),
        },
      },
      options,
    )
    const watch = runner.machines.watchPool()
    onTestFinished(() => void watch.return?.())
    await watch.next()
    const pending = watch.next()
    options.revision = 52
    drop()
    await expect(pending).rejects.toMatchObject({ code: "UNSUPPORTED" })
    expect(opened).toBe(1)
    expect(runner.supports("machines.watchPool")).toBe(false)
  })

  it("cancels a pending read promptly when its iterator is returned", async () => {
    const { runner } = await fakeRunner({
      machines: {
        watchPool: api.machines.watchPool.handler(async function* () {
          yield empty
          await never
        }),
      },
    })
    const watch = runner.machines.watchPool()
    await watch.next()
    const pending = watch.next()
    expect(await watch.return!()).toEqual({ value: undefined, done: true })
    expect(await pending).toEqual({ value: undefined, done: true })
  })

  it("ends on an initial authorization refusal instead of retrying it", async () => {
    let opened = 0
    const { runner } = await fakeRunner({
      machines: {
        watchPool: api.machines.watchPool.handler(async function* () {
          opened++
          // Keep this a streaming handler while refusing before its first item.
          if (opened > 0) throw new ORPCError("FORBIDDEN")
          yield empty
        }),
      },
    })
    const watch = runner.machines.watchPool()
    await expect(watch.next()).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(await watch.next()).toEqual({ done: true, value: undefined })
    expect(opened).toBe(1)
  })

  it("ends when an admitted watch loses its principal authority", async () => {
    let revoked = () => {}
    const revoke = new Promise<void>((resolve) => {
      revoked = resolve
    })
    let opened = 0
    const { runner } = await fakeRunner({
      machines: {
        watchPool: api.machines.watchPool.handler(async function* () {
          opened++
          yield empty
          await revoke
          throw new ORPCError("UNAUTHORIZED")
        }),
      },
    })
    const watch = runner.machines.watchPool()
    await watch.next()
    const pending = watch.next()
    revoked()
    await expect(pending).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    expect(await watch.next()).toEqual({ done: true, value: undefined })
    expect(opened).toBe(1)
  })
})
