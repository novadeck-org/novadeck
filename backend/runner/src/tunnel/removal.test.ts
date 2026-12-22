import type { PoolMember, PoolRoster } from "@novadeck/protocol"

import { describe, expect, it } from "../test.js"
import { dropHash, snapshotOf, type PoolPlan, type PoolSnapshot } from "./graph.js"
import { PoolRemovalPlans, type RemovalInput, type RemovalOptions } from "./removal.js"

const id = (value: number): string => {
  const bytes = Buffer.alloc(16)
  bytes.writeUInt32BE(value, 12)
  return bytes.toString("base64url")
}
const key = (value: number): string => {
  const bytes = Buffer.alloc(32)
  bytes.writeUInt32LE(value, 0)
  return bytes.toString("base64url")
}
const runner = (value: number): string =>
  `00000000-0000-4000-8000-${value.toString().padStart(12, "0")}`
const member = (value: number): PoolMember => ({
  runnerId: runner(value),
  member: id(value),
  name: `machine-${value}`,
  revision: 52,
  hostKey: key(value + 8),
})
const edgeId = (a: number, b: number): string => id(1000 + a * 100 + b)
const baseOf = (links: readonly (readonly [number, number])[]): PoolSnapshot => {
  const maximum = Math.max(...links.flat())
  const members = Array.from({ length: maximum }, (_, index) => member(index + 1))
  const edges: PoolRoster["edges"] = links.map(([a, b]) => [a - 1, b - 1, edgeId(a, b)])
  return snapshotOf({
    head: { slot: "a".repeat(26), born: 10, founder: runner(1) },
    version: id(50),
    members,
    edges,
    drops: 0,
    dropHash: dropHash([]),
  })
}
const setup = (
  base = baseOf([
    [1, 2],
    [2, 3],
    [3, 4],
  ]),
) => {
  const queue: (() => Promise<void>)[] = []
  const errors: unknown[] = []
  const sent: { from: string; to: string; input: RemovalInput }[] = []
  const starts: { tx: string; plan: PoolPlan }[] = []
  const current = new Map<number, PoolSnapshot>(
    base.roster.members.map((_member, index) => [index + 1, base]),
  )
  const nodes = new Map<number, PoolRemovalPlans>()
  const ids = new Map<number, number>()
  const revisions: Record<string, number | null> = {}
  const revoked = new Set<string>()
  let liveEdges = base.roster.edges.map((edge) => edge[2])
  let phones = 3
  let now = 0
  const discarded: { by: number; tx: string }[] = []
  const staged: { by: number; tx: string; slot: string; version: string }[] = []
  const options = (value: number): RemovalOptions => ({
    here: runner(value),
    current: () => current.get(value)!,
    authorized: (session, role) =>
      !revoked.has(session) &&
      (session === `owner-${value}` || (role === "destination" && session === `direct-${value}`)),
    live: () => ({ liveEdges, revisions }),
    fresh: () => ({
      head: { slot: "b".repeat(26), born: 1, founder: runner(value) },
      version: id(900),
    }),
    candidate: (tx, output) => {
      staged.push({ by: value, tx, slot: output.head.slot, version: output.version })
      return { ...member(value), member: id(100 + value), hostKey: key(100 + value) }
    },
    send: async (to, input) => {
      sent.push({ from: runner(value), to, input: structuredClone(input) })
      const target = base.roster.members.findIndex((entry) => entry.runnerId === to) + 1
      return nodes.get(target)!.receive(runner(value), input)
    },
    enqueue: (work) => queue.push(work),
    start: async (tx, plan) => {
      starts.push({ tx, plan })
      phones = 0
    },
    phones: () => phones,
    now: () => now,
    discard: (tx) => discarded.push({ by: value, tx }),
    id: () => {
      const next = (ids.get(value) ?? value * 10000) + 1
      ids.set(value, next)
      return id(next)
    },
  })
  for (let value = 1; value <= base.roster.members.length; value++)
    nodes.set(value, new PoolRemovalPlans(options(value)))
  const drain = async () => {
    while (queue.length)
      try {
        // eslint-disable-next-line no-await-in-loop -- In the order they were sent.
        await queue.shift()!()
      } catch (error) {
        errors.push(error)
      }
  }
  return {
    base,
    nodes,
    current,
    errors,
    sent,
    starts,
    staged,
    revisions,
    revoked,
    options,
    drain,
    discarded,
    advance: (ms: number) => {
      now += ms
    },
    setLive: (edges: string[]) => {
      liveEdges = edges
    },
  }
}

describe("session-bound removal previews", () => {
  it("previews a bridge cut and every sleeping participant without creating keys or starting work", async () => {
    const app = setup()
    app.setLive([edgeId(1, 2), edgeId(2, 3)])
    const preview = app.nodes.get(1)!.removePlan("direct-1", runner(3))
    expect(preview.cut).toEqual([{ id: runner(4), name: "machine-4" }])
    expect(preview.away).toEqual([{ id: runner(4), name: "machine-4" }])
    expect(app.staged).toEqual([])
    expect(app.sent).toEqual([])
    await expect(app.nodes.get(1)!.removePool("direct-1", runner(3), preview.tx)).rejects.toThrow(
      "every machine online",
    )
    expect(app.starts).toEqual([])
  })

  it("binds confirmation to its session, target, exact graph and availability", async () => {
    const app = setup()
    const node = app.nodes.get(1)!
    const preview = node.removePlan("direct-1", runner(3))
    await expect(node.removePool("owner-1", runner(3), preview.tx)).rejects.toMatchObject({
      code: "CONFLICT",
    })
    await expect(node.removePool("direct-1", runner(2), preview.tx)).rejects.toMatchObject({
      code: "CONFLICT",
    })
    app.setLive([edgeId(1, 2), edgeId(2, 3)])
    await expect(node.removePool("direct-1", runner(3), preview.tx)).rejects.toMatchObject({
      code: "CONFLICT",
    })
    app.setLive(app.base.roster.edges.map((edge) => edge[2]))
    app.current.set(1, snapshotOf({ ...app.base.roster, version: id(51) }))
    await expect(node.removePool("direct-1", runner(3), preview.tx)).rejects.toMatchObject({
      code: "CONFLICT",
    })
    expect(app.starts).toEqual([])
  })

  it("removes a non-bridge through the same confirmed graph without requesting replacement keys", async () => {
    const app = setup(
      baseOf([
        [1, 2],
        [1, 3],
        [2, 3],
      ]),
    )
    const node = app.nodes.get(1)!
    const preview = node.removePlan("owner-1", runner(2))
    expect(preview.cut).toEqual([])
    await node.removePool("owner-1", runner(2), preview.tx)
    expect(app.starts).toHaveLength(1)
    expect(app.starts[0]!.plan.proposal.action).toBe("remove")
    expect(app.staged).toEqual([])
    await node.removePool("owner-1", runner(2), preview.tx)
    expect(app.starts).toHaveLength(1)
  })

  it("requires fresh confirmation after capability changes and rejects untrusted local sessions", async () => {
    const app = setup()
    const node = app.nodes.get(1)!
    expect(() => node.removePlan("via-device", runner(2))).toThrow("cannot change")
    const preview = node.removePlan("owner-1", runner(3))
    app.revisions[runner(2)] = 51
    await expect(node.removePool("owner-1", runner(3), preview.tx)).rejects.toMatchObject({
      code: "CONFLICT",
    })
    app.revisions[runner(2)] = 52
    app.revoked.add("owner-1")
    await expect(node.removePool("owner-1", runner(3), preview.tx)).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
  })
})

describe("confirmed split candidate exchange", () => {
  it("prepares both sides of the displayed split in one confirmation", async () => {
    const app = setup()
    const node = app.nodes.get(1)!
    const plan = node.removePlan("owner-1", runner(3), true)
    expect(plan).toMatchObject({
      phones: 3,
      keep: [{ id: runner(1) }, { id: runner(2) }],
      cut: [{ id: runner(4) }],
    })
    const ready = node.prepareConfirmed("owner-1", plan.tx, runner(3))
    await app.drain()
    await ready
    await node.removePool("owner-1", runner(3), plan.tx)
    expect(app.starts).toHaveLength(1)
    expect(app.starts[0]?.plan.proposal.action).toBe("split")
  })
  it("collects fresh local public keys in separate calls and starts both split outputs once", async () => {
    const app = setup()
    const node = app.nodes.get(1)!
    const preview = node.removePlan("owner-1", runner(3))
    await expect(node.removePool("owner-1", runner(3), preview.tx)).rejects.toThrow(
      "Waiting for machine-2",
    )
    expect(app.starts).toEqual([])
    await app.drain()
    expect(app.errors).toEqual([])
    expect(app.sent.map((item) => item.input.kind)).toEqual(["candidate", "host"])
    const request = app.sent[0]!.input
    if (request.kind !== "candidate") throw new Error("Missing candidate")
    expect(request.participants).toEqual(app.base.roster.members.map((entry) => entry.runnerId))
    await node.removePool("owner-1", runner(3), preview.tx)
    const plan = app.starts[0]!.plan
    expect(plan.proposal.action).toBe("split")
    expect(plan.after).toHaveLength(2)
    const next = plan.after.find((snapshot) => snapshot.roster.head!.slot === "b".repeat(26))!
    expect(next.roster.members.map((entry) => entry.runnerId)).toEqual([runner(1), runner(2)])
    expect(next.roster.members.map((entry) => entry.hostKey)).toEqual([key(101), key(102)])
    expect(app.staged.map((item) => item.by)).toEqual([1, 2])
    expect(() => node.validate(preview.tx, plan)).not.toThrow()
  })

  it("rejects a conflicting candidate, wrong response path, unknown exchange and stale output", async () => {
    const app = setup()
    const node = app.nodes.get(1)!
    const preview = node.removePlan("owner-1", runner(3))
    await expect(node.removePool("owner-1", runner(3), preview.tx)).rejects.toThrow("Waiting")
    await app.drain()
    const host = app.sent.find((item) => item.input.kind === "host")!.input
    if (host.kind !== "host") throw new Error("Missing host")
    await expect(node.receive(runner(2), { ...host, hostKey: key(200) })).resolves.toEqual({
      result: "conflict",
    })
    await expect(node.receive(runner(3), host)).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(node.receive(runner(2), { ...host, tx: id(777) })).resolves.toEqual({
      result: "stale",
    })
    await expect(node.receive(runner(2), { ...host, version: id(777) })).resolves.toEqual({
      result: "conflict",
    })
    await expect(node.receive(runner(2), { ...host, hosting: "ready" })).resolves.toEqual({
      result: "conflict",
    })
  })
})

describe("removal preview and candidate lifetime", () => {
  it("releases settled changes and candidates so more than 65 successive changes remain possible", async () => {
    const app = setup(
      baseOf([
        [1, 2],
        [1, 3],
        [2, 3],
      ]),
    )
    const node = app.nodes.get(1)!
    let first = ""
    for (let index = 0; index < 70; index++) {
      const preview = node.removePlan("owner-1", runner(2))
      if (index === 0) first = preview.tx
      // eslint-disable-next-line no-await-in-loop -- Complete and settle each change before starting the next.
      await node.removePool("owner-1", runner(2), preview.tx)
      node.settled(preview.tx)
      node.settled(preview.tx)
    }
    expect(app.starts).toHaveLength(70)
    expect(app.discarded.filter((entry) => entry.by === 1)).toHaveLength(70)
    await expect(node.removePool("owner-1", runner(2), first)).rejects.toMatchObject({
      code: "CONFLICT",
    })
  })

  it("expires unconfirmed plans and rejects them even if the old availability returns", async () => {
    const app = setup()
    const node = app.nodes.get(1)!
    const expired = node.forgetPlan("owner-1", [runner(2)])
    app.advance(5 * 60_000)
    await expect(node.forgetPool("owner-1", expired.tx)).rejects.toMatchObject({ code: "CONFLICT" })
    const stale = node.removePlan("owner-1", runner(3))
    app.setLive([edgeId(1, 2)])
    node.reconcile()
    app.setLive(app.base.roster.edges.map((edge) => edge[2]))
    await expect(node.removePool("owner-1", runner(3), stale.tx)).rejects.toMatchObject({
      code: "CONFLICT",
    })
    expect(app.discarded).toEqual([
      { by: 1, tx: expired.tx },
      { by: 1, tx: stale.tx },
    ])
    expect(app.staged).toEqual([])
  })

  it("clears an ended session's staged preview and suppresses its queued candidate sends", async () => {
    const app = setup()
    const node = app.nodes.get(1)!
    const preview = node.forgetPlan("owner-1", [])
    await expect(node.forgetPool("owner-1", preview.tx)).rejects.toThrow("Waiting")
    app.revoked.add("owner-1")
    node.reconcile()
    await app.drain()
    expect(app.errors).toEqual([])
    expect(app.sent).toEqual([])
    expect(app.discarded).toEqual([{ by: 1, tx: preview.tx }])
    expect(app.starts).toEqual([])
  })

  it("expires voter exchanges, prunes their candidates and refuses late recreation", async () => {
    const app = setup(baseOf([[1, 2]]))
    const node = app.nodes.get(2)!
    const request: RemovalInput = {
      kind: "candidate",
      tx: id(300),
      coordinator: runner(1),
      to: runner(2),
      head: { slot: "b".repeat(26), born: 20, founder: runner(1) },
      version: id(900),
      participants: [runner(1), runner(2)],
    }
    await expect(node.receive(runner(1), request)).resolves.toEqual({ result: "kept" })
    app.advance(5 * 60_000)
    node.reconcile()
    await app.drain()
    expect(app.sent).toEqual([])
    expect(app.discarded).toEqual([{ by: 2, tx: request.tx }])
    await expect(node.receive(runner(1), request)).resolves.toEqual({ result: "stale" })
    await expect(node.receive(runner(1), { ...request, tx: id(301) })).resolves.toEqual({
      result: "kept",
    })
    app.current.set(2, snapshotOf({ ...app.base.roster, version: id(51) }))
    node.reconcile()
    expect(app.discarded).toEqual([
      { by: 2, tx: request.tx },
      { by: 2, tx: id(301) },
    ])
    expect(app.staged).toHaveLength(2)
  })

  it("settles voter exchanges repeatedly without keeping a full history in memory", async () => {
    const app = setup(baseOf([[1, 2]]))
    const node = app.nodes.get(2)!
    for (let index = 0; index < 70; index++) {
      const request: RemovalInput = {
        kind: "candidate",
        tx: id(300 + index),
        coordinator: runner(1),
        to: runner(2),
        head: { slot: "b".repeat(26), born: 20, founder: runner(1) },
        version: id(900),
        participants: [runner(1), runner(2)],
      }
      // eslint-disable-next-line no-await-in-loop -- Each completed exchange releases its slot before the next arrives.
      await expect(node.receive(runner(1), request)).resolves.toEqual({ result: "kept" })
      node.settled(request.tx)
    }
    await app.drain()
    expect(app.errors).toEqual([])
    expect(app.sent).toEqual([])
    expect(app.discarded).toHaveLength(70)
  })

  it("cancels a legacy owner waiting for candidates when its preview is settled", async () => {
    const app = setup()
    const node = app.nodes.get(1)!
    const preview = node.forgetPlan("owner-1", [])
    const waiting = node.prepareAll("owner-1", preview.tx)
    node.settled(preview.tx)
    await expect(waiting).rejects.toMatchObject({ code: "CONFLICT" })
    await app.drain()
    expect(app.errors).toEqual([])
    expect(app.sent).toEqual([])
  })
})

describe("emergency Forget and restricted candidate trees", () => {
  it("rejects omitted or malformed candidate participants before staging or forwarding on every 52 receiver", async () => {
    const app = setup()
    const legacy = {
      kind: "candidate",
      tx: id(100),
      coordinator: runner(1),
      to: runner(2),
      head: { slot: "b".repeat(26), born: 20, founder: runner(1) },
      version: id(900),
    }
    const node = app.nodes.get(2)!
    await expect(node.receive(runner(1), legacy as RemovalInput)).resolves.toEqual({
      result: "conflict",
    })
    for (const participants of [
      undefined,
      null,
      [],
      [runner(1)],
      [runner(2)],
      [runner(1), runner(2), runner(2)],
      [runner(2), runner(1)],
      [runner(1), "unknown"],
    ]) {
      // eslint-disable-next-line no-await-in-loop -- Each malformed request must independently leave no exchange.
      await expect(
        node.receive(runner(1), { ...legacy, participants } as RemovalInput),
      ).resolves.toEqual({ result: "conflict" })
    }
    await app.drain()
    expect(app.staged).toEqual([])
    expect(app.sent).toEqual([])
    expect(app.starts).toEqual([])
    await expect(
      node.receive(runner(1), { ...legacy, participants: [runner(1), runner(2)] } as RemovalInput),
    ).resolves.toEqual({ result: "kept" })
    expect(app.staged.map((entry) => entry.by)).toEqual([2])
  })

  it("names every excluded and cut-off member, then starts with the willing component only", async () => {
    const app = setup()
    const node = app.nodes.get(1)!
    const preview = node.forgetPlan("owner-1", [runner(2)])
    expect(preview.keep.map((ref) => ref.id)).toEqual([runner(1)])
    expect(preview.excluded.map((ref) => ref.id)).toEqual([runner(2)])
    expect(preview.away.map((ref) => ref.id)).toEqual([runner(3), runner(4)])
    expect(app.staged).toEqual([])
    expect(await node.forgetPool("owner-1", preview.tx)).toEqual({ phones: 3 })
    expect(await node.forgetPool("owner-1", preview.tx)).toEqual({ phones: 3 })
    expect(app.starts).toHaveLength(1)
    expect(app.starts[0]!.plan.participants).toEqual([runner(1)])
    expect(app.starts[0]!.plan.after[0]!.drops).toEqual([])
    expect(app.sent).toEqual([])
    expect(() => node.forgetPlan("direct-1", [])).toThrow("cannot change")
  })

  it("routes around an excluded online bridge using the declared participant set on every hop", async () => {
    const app = setup(
      baseOf([
        [1, 2],
        [1, 3],
        [2, 4],
        [3, 4],
      ]),
    )
    const node = app.nodes.get(1)!
    const preview = node.forgetPlan("owner-1", [runner(2)])
    expect(preview.keep.map((ref) => ref.id)).toEqual([runner(1), runner(3), runner(4)])
    await expect(node.forgetPool("owner-1", preview.tx)).rejects.toThrow("Waiting")
    await app.drain()
    expect(app.errors).toEqual([])
    expect(app.sent.some((item) => item.from === runner(2) || item.to === runner(2))).toBe(false)
    const requests = app.sent.filter((item) => item.input.kind === "candidate")
    for (const request of requests) {
      if (request.input.kind !== "candidate") throw new Error("Missing candidate")
      expect(request.input.participants).toEqual([runner(1), runner(3), runner(4)])
    }
    const returned = app.sent.filter(
      (item) => item.input.kind === "host" && item.input.runnerId === runner(4),
    )
    expect(returned.map((item) => [item.from, item.to])).toEqual([
      [runner(4), runner(3)],
      [runner(3), runner(1)],
    ])
    await expect(node.forgetPool("owner-1", preview.tx)).resolves.toEqual({ phones: 3 })
    expect(app.starts[0]!.plan.participants).toEqual([runner(1), runner(3), runner(4)])
  })

  it("binds a candidate transaction to one participant set and exact coordinator, slot and version", async () => {
    const app = setup(
      baseOf([
        [1, 2],
        [1, 3],
        [2, 4],
        [3, 4],
      ]),
    )
    const node = app.nodes.get(1)!
    const preview = node.forgetPlan("owner-1", [runner(2)])
    await expect(node.forgetPool("owner-1", preview.tx)).rejects.toThrow("Waiting")
    await app.drain()
    const request = app.sent.find(
      (item) => item.to === runner(3) && item.input.kind === "candidate",
    )!.input
    if (request.kind !== "candidate") throw new Error("Missing candidate")
    const middle = app.nodes.get(3)!
    await expect(
      middle.receive(runner(1), {
        ...request,
        participants: [runner(1), runner(2), runner(3), runner(4)],
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" })
    await expect(middle.receive(runner(1), { ...request, version: id(999) })).rejects.toMatchObject(
      { code: "CONFLICT" },
    )
    await expect(middle.receive(runner(2), request)).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(middle.receive(runner(1), request)).resolves.toEqual({ result: "kept" })
    await app.drain()
    expect(app.staged.filter((item) => item.by === 3)).toHaveLength(1)
  })

  it("requires another confirmation when availability changes and ignores delayed reports after close", async () => {
    const app = setup(
      baseOf([
        [1, 2],
        [1, 3],
        [2, 4],
        [3, 4],
      ]),
    )
    const node = app.nodes.get(1)!
    const preview = node.forgetPlan("owner-1", [runner(2)])
    await expect(node.forgetPool("owner-1", preview.tx)).rejects.toThrow("Waiting")
    await app.drain()
    app.setLive([edgeId(1, 2), edgeId(1, 3), edgeId(2, 4)])
    await expect(node.forgetPool("owner-1", preview.tx)).rejects.toMatchObject({ code: "CONFLICT" })
    const host = app.sent.find((item) => item.input.kind === "host")!.input
    node.close()
    await expect(node.receive(runner(3), host)).resolves.toEqual({ result: "stale" })
    expect(app.starts).toEqual([])
  })
})
