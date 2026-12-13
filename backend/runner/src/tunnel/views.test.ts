import { poolView, type PoolView } from "@novadeck/protocol"
import type { Session } from "@novadeck/wire/server"

import { describe, expect, it } from "../test.js"
import { PoolViews } from "./views.js"

const session = () =>
  ({ principal: Object.freeze({ owner: true }), closed: false }) as unknown as Session
const initial = (): PoolView => ({
  self: { id: "00000000-0000-4000-8000-000000000001", name: "Here" },
  slot: null,
  version: null,
  members: [],
  requests: [],
  admissions: [],
  change: null,
  lastChange: null,
  recent: [],
})
const finished = (tx: string): NonNullable<PoolView["change"]> => ({
  tx,
  action: "join",
  coordinator: initial().self,
  target: null,
  phase: "finished",
  pending: [],
  cut: [],
  outcome: "committed",
})

const summary = ({
  tx,
  action,
  phase,
  outcome,
}: NonNullable<PoolView["change"]>): PoolView["recent"][number] => ({ tx, action, phase, outcome })

describe("authoritative pool watches", () => {
  it("rejects lost eligibility or a replaced principal before another snapshot", async () => {
    for (const replace of [false, true]) {
      let eligible = true
      const views = new PoolViews(() => eligible, initial)
      const caller = session()
      const watch = views.watch(caller)
      // eslint-disable-next-line no-await-in-loop -- Each watcher has its own authority lifetime.
      await watch.next()
      const next = watch.next()
      if (replace) Object.assign(caller, { principal: { owner: true } })
      else eligible = false
      views.changed()
      // eslint-disable-next-line no-await-in-loop -- Assert each independent loss.
      await expect(next).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    }
  })

  it("invalidates an owner replacement even before the first pull, with the same principal", async () => {
    const views = new PoolViews(() => true, initial)
    const caller = session()
    const first = views.watch(caller)
    const principal = caller.principal
    views.end(caller)
    expect(caller.principal).toBe(principal)
    await expect(first.next()).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    const next = views.watch(caller)
    expect((await next.next()).value).toEqual(initial())
    views.end(caller)
    await expect(next.next()).rejects.toMatchObject({ code: "UNAUTHORIZED" })
  })

  for (const end of ["abort", "close", "session"] as const) {
    it(`ends normally on ${end}`, async () => {
      const views = new PoolViews(() => true, initial)
      const caller = session()
      const abort = new AbortController()
      const watch = views.watch(caller, abort.signal)
      await watch.next()
      const next = watch.next()
      if (end === "abort") abort.abort()
      else if (end === "close") views.close()
      else views.end(caller, "closed")
      await expect(next).resolves.toEqual({ done: true, value: undefined })
    })
  }

  it("keeps a live change and both coalesced finished outcomes visible to a slow consumer", async () => {
    let view = initial()
    const views = new PoolViews(
      () => true,
      () => view,
    )
    const abort = new AbortController()
    const watch = views.watch(session(), abort.signal)
    await watch.next()
    const first = finished("A".repeat(22))
    const second = finished("Q".repeat(22))
    const active = { ...finished("g".repeat(22)), phase: "preparing" as const, outcome: null }
    view = { ...view, change: active, lastChange: first, recent: [summary(active), summary(first)] }
    views.changed()
    // Both finishes arrive before the next pull; the full replacement must retain both.
    view = {
      ...view,
      lastChange: second,
      recent: [summary(active), summary(second), summary(first)],
    }
    views.changed()
    const event = (await watch.next()).value
    expect(poolView.parse(event)).toEqual(view)
    expect(event?.change?.tx).toBe(active.tx)
    const next = watch.next()
    abort.abort()
    await expect(next).resolves.toEqual({ done: true, value: undefined })
  })

  it("still emits a finished transition before the replacement view when no other change is active", async () => {
    let view = initial()
    const views = new PoolViews(
      () => true,
      () => view,
    )
    const watch = views.watch(session())
    await watch.next()
    const outcome = finished("A".repeat(22))
    view = { ...view, lastChange: outcome, recent: [summary(outcome)] }
    views.changed()
    expect((await watch.next()).value).toEqual({ ...view, change: outcome })
    expect((await watch.next()).value).toEqual(view)
    await watch.return(undefined)
  })
})
