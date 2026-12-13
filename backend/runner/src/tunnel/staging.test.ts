import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { LinkTunnelInput, LinkTunnelPayload, PoolMember, PoolRoster } from "@novadeck/protocol"

import { describe, expect, it as base } from "../test.js"
import { WorkspaceStore } from "../workspaces/store.js"
import {
  dropHash,
  joinPool,
  removePool,
  rotatePool,
  snapshotOf,
  type PoolDrop,
  type PoolPlan,
  type PoolSnapshot,
} from "./graph.js"
import { PoolJournal, type PoolWork } from "./journal.js"
import { PoolStaging, type PoolStagingContext, type PoolStagingOptions } from "./staging.js"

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
  name: `machine ${value}`,
  revision: 52,
  hostKey: key(value + 8),
})
const edgeId = (a: number, b: number) => id(500 + a * 100 + b)
const makeDrop = (value: number): PoolDrop => ({
  slot: "a".repeat(26),
  member: id(value),
  runnerId: runner(value),
  hostKey: key(value + 8),
})
const makeSnapshot = (
  values: number[],
  links: [number, number][],
  drops: PoolDrop[] = [],
  configured = true,
): PoolSnapshot => {
  const edges: PoolRoster["edges"] = links.map(([a, b]) => [
    values.indexOf(a),
    values.indexOf(b),
    edgeId(a, b),
  ])
  return snapshotOf(
    {
      head: configured ? { slot: "a".repeat(26), born: 10, founder: runner(1) } : null,
      version: id(50),
      members: values.map(member),
      edges,
      drops: drops.length,
      dropHash: dropHash(drops),
    },
    drops,
  )
}
const input = makeSnapshot(
  [1, 2, 3, 4],
  [
    [1, 2],
    [1, 4],
    [2, 3],
    [3, 4],
  ],
  [makeDrop(8), makeDrop(9)],
)
const plan = removePool({ base: input, coordinator: runner(1), target: runner(4), version: id(51) })
const contextOf = (change: PoolPlan): PoolStagingContext => ({
  coordinator: runner(1),
  tree: change.tree,
  hashes: [...change.proposal.before, ...change.proposal.after],
})
const tx = id(100)
const packet = (snapshot: PoolSnapshot): LinkTunnelPayload<"snapshot"> => ({
  kind: "snapshot",
  tx,
  hash: snapshot.hash,
  roster: snapshot.roster,
})
const dropsOf = (snapshot: PoolSnapshot): LinkTunnelPayload<"drop">[] =>
  snapshot.drops.map((drop) => ({ kind: "drop", tx, hash: snapshot.hash, ...drop }))
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

const it = base.extend<{ store: WorkspaceStore; journal: PoolJournal }>({
  store: async ({ resources }, use) => {
    const folder = mkdtempSync(join(tmpdir(), "novadeck-pool-staging-"))
    resources.defer(() => rmSync(folder, { recursive: true, force: true }))
    const store = new WorkspaceStore(join(folder, "workspace.sqlite"))
    resources.defer(() => store.close())
    await use(store)
  },
  journal: async ({ store }, use) => {
    const journal = new PoolJournal(store.queries)
    journal.install(input)
    await use(journal)
  },
})

const options = (
  journal: PoolJournal,
  change: Partial<PoolStagingOptions> = {},
): PoolStagingOptions => ({
  here: runner(2),
  journal,
  current: () => input,
  allowed: () => true,
  context: (asked) => (asked === tx ? contextOf(plan) : undefined),
  send: async () => ({ result: "kept" }),
  ...change,
})

describe("public snapshot staging", () => {
  it("binds route identities independently of property, tree and hash insertion order", async ({
    journal,
  }) => {
    const reordered = {
      ...contextOf(plan),
      tree: plan.tree
        .toReversed()
        .map(({ runnerId, parent, edge }) => ({ edge, parent, runnerId })),
      hashes: contextOf(plan).hashes.toReversed(),
    }
    let order = false
    const staging = new PoolStaging(
      options(journal, {
        here: runner(1),
        context: () => {
          order = !order
          return order ? reordered : contextOf(plan)
        },
      }),
    )
    await expect(staging.stage(tx, plan)).resolves.toBeUndefined()
    for (const held of [...plan.before, ...plan.after])
      expect(journal.snapshot(tx, held.hash)).toEqual(held)
  })

  it("delivers across a cyclic committed graph through one fixed tree without reverse calls", async ({
    journal,
    resources,
  }) => {
    const journals = new Map([[runner(1), journal]])
    for (const value of [2, 3, 4]) {
      const folder = mkdtempSync(join(tmpdir(), "novadeck-pool-staging-peer-"))
      resources.defer(() => rmSync(folder, { recursive: true, force: true }))
      const store = new WorkspaceStore(join(folder, "workspace.sqlite"))
      resources.defer(() => store.close())
      const peer = new PoolJournal(store.queries)
      peer.install(input)
      journals.set(runner(value), peer)
    }
    const nodes = new Map<string, PoolStaging>()
    const paths: string[] = []
    for (const [here, local] of journals)
      nodes.set(
        here,
        new PoolStaging(
          options(local, {
            here,
            send: async (to, message) => {
              if (message.kind !== "snapshot" && message.kind !== "drop")
                throw new Error("Unexpected state send")
              paths.push(`${here.slice(-1)}:${to.slice(-1)}`)
              return nodes.get(to)!.receive(here, message)
            },
          }),
        ),
      )
    await nodes.get(runner(1))!.stage(tx, plan)
    await settle()
    expect(new Set(paths)).toEqual(new Set(["1:2", "1:4", "2:3"]))
    expect(paths).toHaveLength(21)
    for (const local of journals.values()) {
      for (const expected of [...plan.before, ...plan.after])
        expect(local.snapshot(tx, expected.hash)).toEqual(expected)
      expect(local.current()).toEqual(input)
    }
  })

  it("bounds incomplete transactions and frees only those whose authority was withdrawn", async ({
    journal,
  }) => {
    const withdrawn = new Set<string>()
    const staging = new PoolStaging(
      options(journal, {
        context: (asked) => (withdrawn.has(asked) ? undefined : contextOf(plan)),
      }),
    )
    for (const value of [100, 101, 102, 103]) {
      // eslint-disable-next-line no-await-in-loop -- Fill the bounded partial-snapshot buffer in arrival order.
      expect(await staging.receive(runner(1), { ...packet(input), tx: id(value) })).toEqual({
        result: "pending",
      })
    }
    expect(await staging.receive(runner(1), { ...packet(input), tx: id(104) })).toEqual({
      result: "full",
    })
    withdrawn.add(id(100))
    expect(await staging.receive(runner(1), { ...packet(input), tx: id(104) })).toEqual({
      result: "pending",
    })
    expect(journal.snapshot(id(100), input.hash)).toBeUndefined()
  })

  it("persists every input and output before sending only to the fixed tree's direct children", async ({
    journal,
  }) => {
    const sent: { peer: string; input: LinkTunnelInput }[] = []
    const staging = new PoolStaging(
      options(journal, {
        here: runner(1),
        send: async (peer, value) => {
          for (const snapshot of [...plan.before, ...plan.after])
            expect(journal.snapshot(tx, snapshot.hash)).toEqual(snapshot)
          sent.push({ peer, input: value })
          return { result: value.kind === "snapshot" ? "pending" : "kept" }
        },
      }),
    )
    await staging.stage(tx, plan)
    expect(new Set(sent.map(({ peer }) => peer))).toEqual(new Set([runner(2), runner(4)]))
    expect(sent.filter(({ input: message }) => message.kind === "snapshot")).toHaveLength(4)
    expect(sent.filter(({ input: message }) => message.kind === "drop")).toHaveLength(10)
    expect(journal.current()).toEqual(input)
  })

  it("collects out-of-order drops and exact duplicates without staging an incomplete roster", async ({
    journal,
  }) => {
    const sent: string[] = []
    const staging = new PoolStaging(
      options(journal, {
        send: async (peer) => {
          sent.push(peer)
          return { result: "kept" }
        },
      }),
    )
    const [first, second] = dropsOf(input)
    expect(await staging.receive(runner(1), second!)).toEqual({ result: "pending" })
    expect(await staging.receive(runner(1), packet(input))).toEqual({ result: "pending" })
    expect(await staging.receive(runner(1), second!)).toEqual({ result: "pending" })
    expect(journal.snapshot(tx, input.hash)).toBeUndefined()
    expect(sent).toEqual([])
    expect(await staging.receive(runner(1), first!)).toEqual({ result: "kept" })
    expect(journal.snapshot(tx, input.hash)).toEqual(input)
    await settle()
    expect(sent).toEqual([runner(3), runner(3), runner(3)])
    expect(journal.current()).toEqual(input)
  })

  it("rejects a mismatched digest, count, slot, repeated member or drop hash before journal writes", async ({
    journal,
  }) => {
    const staging = new PoolStaging(options(journal))
    expect(
      await staging.receive(runner(1), {
        ...packet(input),
        roster: { ...input.roster, version: id(60) },
      }),
    ).toEqual({ result: "conflict" })
    expect(journal.snapshot(tx, input.hash)).toBeUndefined()
    await staging.receive(runner(1), packet(input))
    const [first, second] = dropsOf(input)
    await staging.receive(runner(1), first!)
    expect(await staging.receive(runner(1), { ...first!, runnerId: runner(7) })).toEqual({
      result: "conflict",
    })
    expect(await staging.receive(runner(1), { ...second!, slot: "b".repeat(26) })).toEqual({
      result: "conflict",
    })
    expect(journal.snapshot(tx, input.hash)).toBeUndefined()
    const another = new PoolStaging(options(journal))
    await another.receive(runner(1), packet(input))
    await another.receive(runner(1), first!)
    expect(await another.receive(runner(1), { ...second!, hostKey: key(30) })).toEqual({
      result: "conflict",
    })
    expect(journal.snapshot(tx, input.hash)).toBeUndefined()
  })

  it("requires transaction authorization, the frozen parent and an approved hash", async ({
    journal,
  }) => {
    const staging = new PoolStaging(options(journal, { allowed: (peer) => peer !== runner(4) }))
    expect(await staging.receive(runner(1), { ...packet(input), tx: id(101) })).toEqual({
      result: "stale",
    })
    expect(await staging.receive(runner(4), packet(input))).toEqual({ result: "stale" })
    expect(await staging.receive(runner(3), packet(input))).toEqual({ result: "conflict" })
    expect(await staging.receive(runner(1), { ...packet(input), hash: key(20) })).toEqual({
      result: "conflict",
    })
    expect(journal.snapshot(tx, input.hash)).toBeUndefined()
    expect(journal.current()).toEqual(input)
  })

  it("retries a lost downstream reply on an identical replay without waiting on that child", async ({
    journal,
  }) => {
    const seen: LinkTunnelInput[] = []
    let fails = true
    const staging = new PoolStaging(
      options(journal, {
        send: async (peer, value) => {
          expect(peer).toBe(runner(3))
          seen.push(value)
          if (fails) throw new Error("lost reply")
          return { result: "kept" }
        },
      }),
    )
    await staging.receive(runner(1), packet(input))
    for (const drop of dropsOf(input)) {
      // eslint-disable-next-line no-await-in-loop -- The final record completes this immutable snapshot.
      await staging.receive(runner(1), drop)
    }
    await settle()
    expect(seen).toHaveLength(1)
    fails = false
    expect(await staging.receive(runner(1), packet(input))).toEqual({ result: "kept" })
    await settle()
    expect(seen).toHaveLength(4)
    expect(journal.snapshot(tx, input.hash)).toEqual(input)
  })

  it("rechecks the live credential and current roster between asynchronous sends", async ({
    journal,
  }) => {
    const sent: LinkTunnelInput[] = []
    let allowed = true
    const staging = new PoolStaging(
      options(journal, {
        here: runner(1),
        allowed: () => allowed,
        send: async (_peer, value) => {
          sent.push(value)
          allowed = false
          return { result: "kept" }
        },
      }),
    )
    await expect(staging.stage(tx, plan)).rejects.toMatchObject({ code: "CONFLICT" })
    expect(sent).toHaveLength(1)
    const changed: LinkTunnelInput[] = []
    let current = input
    const replaced = new PoolStaging(
      options(journal, {
        here: runner(1),
        current: () => current,
        send: async (_peer, value) => {
          changed.push(value)
          current = plan.after[0]!
          return { result: "kept" }
        },
      }),
    )
    await expect(replaced.stage(tx, plan)).rejects.toMatchObject({ code: "CONFLICT" })
    expect(changed).toHaveLength(1)
  })

  it("does not widen the tree from staged rosters or send to an extra unapproved member", async ({
    journal,
  }) => {
    const bad: PoolStagingContext = {
      ...contextOf(plan),
      tree: [...plan.tree, { runnerId: runner(7), parent: runner(2), edge: id(777) }],
    }
    let sent = 0
    const staging = new PoolStaging(
      options(journal, {
        context: () => bad,
        send: async () => {
          sent++
          return { result: "kept" }
        },
      }),
    )
    expect(await staging.receive(runner(1), packet(input))).toEqual({ result: "stale" })
    expect(sent).toBe(0)
    const loop = contextOf(plan)
    const cyclic = {
      ...loop,
      tree: loop.tree.map((route) =>
        route.runnerId === runner(2) ? { ...route, parent: runner(3), edge: edgeId(2, 3) } : route,
      ),
    }
    const other = new PoolStaging(options(journal, { context: () => cyclic }))
    expect(await other.receive(runner(3), packet(input))).toEqual({ result: "stale" })
    expect(journal.snapshot(tx, input.hash)).toBeUndefined()
  })

  it("stages a confirmed Forget only inside its selected component", async ({ journal }) => {
    const keep = [member(1), member(2)].map((candidate) => ({
      ...candidate,
      member: id(1000 + Number(candidate.runnerId.slice(-1))),
      hostKey: key(80 + Number(candidate.runnerId.slice(-1))),
    }))
    const change = rotatePool({
      base: input,
      coordinator: runner(1),
      action: "forget",
      keep: [runner(1), runner(2)],
      candidates: keep,
      head: { slot: "b".repeat(26), born: 20, founder: runner(1) },
      version: id(52),
    })
    const peers: string[] = []
    const staging = new PoolStaging(
      options(journal, {
        here: runner(1),
        context: () => contextOf(change),
        send: async (peer) => {
          peers.push(peer)
          return { result: "kept" }
        },
      }),
    )
    await staging.stage(tx, change)
    expect(new Set(peers)).toEqual(new Set([runner(2)]))
    expect(journal.current()).toEqual(input)
  })

  it("permits only the exact H1 sponsor edge and the joining singleton's restricted context", async ({
    journal,
  }) => {
    const joining = makeSnapshot([5], [], [], false)
    const candidate = { ...member(5), member: id(105), hostKey: key(105) }
    const edge = { a: runner(1), b: runner(5), edge: id(155) }
    const change = joinPool({
      destination: input,
      joining,
      candidate,
      version: id(52),
      edge,
      issuer: runner(1),
      redeemer: runner(5),
    })
    const context: PoolStagingContext = {
      ...contextOf(change),
      join: { edge: edge.edge, sponsor: edge.a, joining: edge.b },
    }
    const peers: string[] = []
    const staging = new PoolStaging(
      options(journal, {
        here: runner(1),
        context: () => context,
        send: async (peer) => {
          peers.push(peer)
          return { result: "kept" }
        },
      }),
    )
    await staging.stage(tx, change)
    expect(new Set(peers)).toEqual(new Set([runner(2), runner(4), runner(5)]))
    const denied = new PoolStaging(
      options(journal, { here: runner(1), context: () => contextOf(change) }),
    )
    await expect(denied.stage(tx, change)).rejects.toMatchObject({ code: "CONFLICT" })
    const restricted: PoolStagingContext = {
      ...context,
      tree: context.tree.filter((route) => [runner(1), runner(5)].includes(route.runnerId)),
    }
    const incoming = new PoolStaging(
      options(journal, { here: runner(5), current: () => joining, context: () => restricted }),
    )
    expect(await incoming.receive(runner(1), packet(joining))).toEqual({ result: "kept" })
    const foreign = new PoolStaging(
      options(journal, { here: runner(5), current: () => joining, context: () => context }),
    )
    expect(await foreign.receive(runner(1), packet(joining))).toEqual({ result: "stale" })
  })

  it("keeps decided work immutable and never installs a late or differently bound transaction", async ({
    journal,
  }) => {
    const staging = new PoolStaging(options(journal, { here: runner(1) }))
    await staging.stage(tx, plan)
    const work: PoolWork = {
      tx,
      coordinator: runner(1),
      digest: "A".repeat(43),
      revision: 52,
      input: input.roster.version,
      phase: "preparing",
      proposal: plan.proposal,
      tree: plan.tree,
      pending: [],
      metadata: {},
    }
    journal.begin(work)
    const rerouted = new PoolStaging(
      options(journal, {
        here: runner(3),
        context: () => ({
          ...contextOf(plan),
          tree: plan.tree.map((route) =>
            route.runnerId === runner(3)
              ? { ...route, parent: runner(4), edge: edgeId(3, 4) }
              : route,
          ),
        }),
      }),
    )
    expect(await rerouted.receive(runner(4), packet(input))).toEqual({ result: "stale" })
    journal.save({ ...work, phase: "committed" })
    const different = new PoolStaging(
      options(journal, { context: () => ({ ...contextOf(plan), coordinator: runner(4) }) }),
    )
    expect(await different.receive(runner(1), packet(input))).toEqual({ result: "stale" })
    const receiver = new PoolStaging(options(journal))
    expect(await receiver.receive(runner(1), packet(input))).toEqual({ result: "kept" })
    expect(await receiver.receive(runner(1), { ...packet(input), tx: id(101) })).toEqual({
      result: "stale",
    })
    expect(journal.work(tx)?.phase).toBe("committed")
    expect(journal.current()).toEqual(input)
    expect(journal.snapshot(tx, input.hash)).toEqual(input)
  })
})
