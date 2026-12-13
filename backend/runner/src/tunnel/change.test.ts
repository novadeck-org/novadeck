import { createECDH } from "node:crypto"

import {
  linkTunnelAnswer,
  type LinkTunnelAnswer,
  type LinkTunnelPayload,
  type PoolDeviceRevoke,
} from "@novadeck/protocol"
import { vi } from "vitest"

import { describe, expect, it } from "../test.js"
import type { Resources } from "../testing/resources.js"
import { WorkspaceStore } from "../workspaces/store.js"
import { PoolChanges, type PoolChangesOptions } from "./change.js"
import { joinPool, proposalDigest, snapshotOf, type PoolPlan } from "./graph.js"
import { PoolHandoffs, handoffRecipient, revokeSummary, type HandoffContext } from "./handoff.js"
import { PoolJournal, type PoolWork } from "./journal.js"

const a = "00000000-0000-4000-8000-000000000001"
const b = "00000000-0000-4000-8000-000000000002"
const slot = "a".repeat(26)
const id = (value: number): string => Buffer.alloc(16, value).toString("base64url")
const tx = id(4)
const before = snapshotOf({
  head: { slot, born: 1, founder: a },
  version: id(1),
  members: [a, b].map((runnerId, index) => ({
    runnerId,
    member: id(index + 2),
    name: "Machine",
    revision: 52,
    hostKey: null,
  })),
  edges: [[0, 1, id(5)]],
  drops: 0,
  dropHash: revokeSummary([]).hash,
})
const after = snapshotOf({ ...before.roster, version: id(6) })
const plan: PoolPlan = {
  before: [before],
  after: [after],
  participants: [a, b],
  drops: [],
  proposal: {
    action: "edge",
    target: null,
    before: [before.hash],
    after: [after.hash],
    participants: [a, b],
  },
  tree: [
    { runnerId: a, parent: null, edge: null },
    { runnerId: b, parent: a, edge: id(5) },
  ],
}
const prepare = (to: string, change = tx, coordinator = a): LinkTunnelPayload<"prepare"> => ({
  kind: "prepare",
  tx: change,
  coordinator,
  to,
  digest: proposalDigest(change, coordinator, plan.proposal),
  proposal: plan.proposal,
})
const decision = (
  kind: "commit" | "abort" | "status",
  to: string,
  change = tx,
): LinkTunnelPayload<"commit" | "abort" | "status"> => ({
  kind,
  tx: change,
  coordinator: a,
  to,
  digest: proposalDigest(change, a, plan.proposal),
})
const context = (work: PoolWork, voter: string, selected: PoolPlan = plan): HandoffContext => {
  const input = selected.before.find((snapshot) =>
    snapshot.roster.members.some((member) => member.runnerId === voter),
  )!.roster
  return {
    tx: work.tx,
    digest: work.digest,
    slot: input.head?.slot ?? null,
    voter,
    recipient: handoffRecipient(
      input,
      selected.after.map((snapshot) => snapshot.roster),
      selected.participants,
    ),
    members: input.members
      .map((member) => member.runnerId)
      .filter((runnerId) => selected.participants.includes(runnerId)),
    survivors: selected.after
      .filter((snapshot) => snapshot.roster.head?.slot === input.head?.slot)
      .flatMap((snapshot) => snapshot.roster.members.map((member) => member.runnerId)),
  }
}

type Network = ReturnType<typeof network>
const network = (resources: Resources, selected: PoolPlan = plan) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "queueMicrotask"] })
  resources.defer(() => {
    vi.useRealTimers()
  })
  const nodes = new Map<
    string,
    {
      store: WorkspaceStore
      journal: PoolJournal
      handoffs: PoolHandoffs
      engine: PoolChanges
      applied: number
      resumed: number
      fences: boolean[]
      sent: string[]
    }
  >()
  const state = {
    offline: false,
    badVote: false,
    lostCommit: false,
    failApply: false,
    live: true,
    now: 0,
    handoffOffline: false,
    handed: [] as { from: string; to: string; phase: string }[],
    prepares: [] as LinkTunnelPayload<"prepare">[],
    paths: [] as string[],
  }
  const options = (runner: string): PoolChangesOptions => ({
    runner,
    now: () => state.now,
    validate: (_peer, input) => {
      state.prepares.push(input)
      return selected
    },
    validPath: (_plan, change) => {
      state.paths.push(change)
      return state.live
    },
    context: (work, voter) => context(work, voter, selected),
    pending: () => [],
    fence: (_work, uncertain) => nodes.get(runner)!.fences.push(uncertain),
    resume: () => {
      nodes.get(runner)!.resumed++
    },
    apply: () => {
      const node = nodes.get(runner)!
      node.journal.install(
        selected.after.find((snapshot) =>
          snapshot.roster.members.some((member) => member.runnerId === runner),
        ),
      )
      if (state.failApply) throw new Error("An atomic apply failed.")
      node.applied++
    },
    send: (to, input): Promise<LinkTunnelAnswer> => {
      nodes.get(runner)!.sent.push(input.kind)
      if (state.offline || (state.lostCommit && input.kind === "commit"))
        return Promise.resolve({ result: "pending" })
      const answer = nodes.get(to)!.engine.receive(runner, input)
      if (state.badVote && to === b && answer.result === "prepared") {
        const { handoff: _handoff, ...incomplete } = answer
        return Promise.resolve(incomplete)
      }
      return Promise.resolve(answer)
    },
  })
  for (const runner of [a, b]) {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    const journal = new PoolJournal(store.queries)
    journal.install(
      selected.before.find((snapshot) =>
        snapshot.roster.members.some((member) => member.runnerId === runner),
      ),
    )
    for (const snapshot of [...selected.before, ...selected.after]) journal.stage(tx, snapshot)
    const handoffs = new PoolHandoffs(store.queries, {
      runner,
      atomic: (work) => journal.atomic(work),
      context: (page) => {
        const held = journal.work(page.tx)
        return held === undefined ? undefined : context(held, page.by, selected)
      },
      apply: () => {},
      send: (to, page) => {
        state.handed.push({ from: runner, to, phase: page.phase })
        return Promise.resolve(
          state.handoffOffline
            ? { result: "pending" }
            : nodes.get(to)!.handoffs.receive(runner, page),
        )
      },
    })
    const engine = new PoolChanges(journal, handoffs, options(runner))
    resources.defer(() => engine.close())
    nodes.set(runner, {
      store,
      journal,
      handoffs,
      engine,
      applied: 0,
      resumed: 0,
      fences: [],
      sent: [],
    })
  }
  const restart = (runner: string, overrides: Partial<PoolChangesOptions> = {}): PoolChanges => {
    const node = nodes.get(runner)!
    node.engine.close()
    node.engine = new PoolChanges(node.journal, node.handoffs, { ...options(runner), ...overrides })
    resources.defer(() => node.engine.close())
    return node.engine
  }
  return { nodes, state, restart, options }
}

const prepareBoth = async (net: Network, selected: PoolPlan = plan): Promise<void> => {
  net.nodes.get(a)!.engine.coordinate(tx, selected)
  await net.nodes.get(a)!.engine.advance(tx)
  await net.nodes.get(b)!.engine.advance(tx)
}

const admission = (configured: boolean): PoolPlan => {
  const destination = snapshotOf({
    ...before.roster,
    version: id(20),
    members: [{ ...before.roster.members[0]!, hostKey: Buffer.alloc(32, 9).toString("base64url") }],
    edges: [],
  })
  const joining = snapshotOf({
    ...before.roster,
    version: id(21),
    head: configured ? { slot: "b".repeat(26), born: 2, founder: b } : null,
    members: [
      {
        ...before.roster.members[1]!,
        hostKey: configured ? Buffer.alloc(32, 10).toString("base64url") : null,
      },
    ],
    edges: [],
  })
  return joinPool({
    destination,
    joining,
    edge: { a, b, edge: id(5) },
    issuer: a,
    redeemer: b,
    candidate: {
      ...before.roster.members[1]!,
      member: id(22),
      hostKey: Buffer.alloc(32, 11).toString("base64url"),
    },
    version: id(23),
  })
}

describe("durable pool votes and decisions", () => {
  it.for([false, true])(
    "persists only configured joining work at revision 53 (configured=%s)",
    async (configured, { resources }) => {
      const selected = admission(configured)
      const net = network(resources, selected)
      await prepareBoth(net, selected)
      const expected = configured ? 53 : 52
      for (const runner of [a, b]) {
        const node = net.nodes.get(runner)!
        expect(node.journal.work(tx)?.revision).toBe(expected)
        expect(
          node.store.queries.get`SELECT required_revision FROM tunnel_work WHERE tx=${tx}`
            ?.required_revision,
        ).toBe(expected)
      }
      expect(
        net.state.prepares.every((input) => input.surrender === (configured ? true : undefined)),
      ).toBe(true)
      expect(net.state.paths.every((change) => change === tx)).toBe(true)
      await net.nodes.get(a)!.engine.advance(tx)
      await net.nodes.get(a)!.engine.advance(tx)
      expect(net.nodes.get(b)!.journal.current()?.hash).toBe(selected.after[0]!.hash)
      expect(net.nodes.get(b)!.journal.work(tx)?.phase).toBe("committed")
      expect(net.nodes.get(b)!.journal.work(tx)?.revision).toBe(expected)
    },
  )

  it("recovers an undecided 53 coordinator as the same durable abort", async ({ resources }) => {
    const selected = admission(true)
    const net = network(resources, selected)
    net.state.offline = true
    const coordinator = net.nodes.get(a)!
    coordinator.engine.coordinate(tx, selected)
    const recorded = coordinator.journal.work(tx)!
    net.restart(a).recover()
    expect(coordinator.journal.work(tx)).toMatchObject({
      revision: 53,
      digest: recorded.digest,
      phase: "aborted",
    })
    expect(coordinator.applied).toBe(0)
    expect(coordinator.journal.current()?.hash).toBe(
      selected.before.find((snapshot) => snapshot.roster.members[0]!.runnerId === a)!.hash,
    )
    await coordinator.engine.advance(tx)
    expect(coordinator.handoffs.summary(context(recorded, a, selected), "final")).toEqual(
      revokeSummary([]),
    )
  })

  it("keeps a prepared 53 losing voter fenced through restart and silence", async ({
    resources,
  }) => {
    const selected = admission(true)
    const net = network(resources, selected)
    net.state.offline = true
    net.nodes.get(a)!.engine.coordinate(tx, selected)
    const voter = net.nodes.get(b)!
    voter.engine.receive(a, {
      ...prepare(b),
      proposal: selected.proposal,
      digest: proposalDigest(tx, a, selected.proposal),
      surrender: true,
    })
    await voter.engine.advance(tx)
    const recorded = voter.journal.work(tx)!
    expect(recorded).toMatchObject({ revision: 53, phase: "prepared" })
    net.restart(b).recover()
    await voter.engine.advance(tx)
    expect(voter.journal.work(tx)).toMatchObject({
      revision: 53,
      digest: recorded.digest,
      phase: "prepared",
    })
    expect(voter.journal.locked()?.tx).toBe(tx)
    expect(voter.fences.at(-1)).toBe(true)
    expect(voter.journal.current()?.roster.head?.slot).toBe("b".repeat(26))
    expect(voter.applied).toBe(0)
  })

  it("replays a committed 53 decision after restart without reinstating the losing input", async ({
    resources,
  }) => {
    const selected = admission(true)
    const net = network(resources, selected)
    net.state.lostCommit = true
    await prepareBoth(net, selected)
    const coordinator = net.nodes.get(a)!
    const voter = net.nodes.get(b)!
    await coordinator.engine.advance(tx)
    const recorded = coordinator.journal.work(tx)!
    expect(recorded).toMatchObject({ revision: 53, phase: "committed" })
    expect(voter.journal.current()?.roster.head?.slot).toBe("b".repeat(26))
    net.restart(a).recover()
    net.state.lostCommit = false
    await coordinator.engine.advance(tx)
    expect(voter.journal.work(tx)).toMatchObject({
      revision: 53,
      digest: recorded.digest,
      phase: "committed",
    })
    expect(voter.journal.current()?.hash).toBe(selected.after[0]!.hash)
    net.restart(b).recover()
    await voter.engine.advance(tx)
    expect(voter.journal.current()?.roster.head?.slot).toBe(slot)
    expect(voter.handoffs.complete(context(voter.journal.work(tx)!, b, selected))).toBe(true)
    expect(coordinator.applied).toBe(1)
    expect(voter.applied).toBe(1)
  })

  it("drains an empty abort even when its handoff recipient never prepared", async ({
    resources,
  }) => {
    const net = network(resources)
    net.state.offline = true
    const coordinated = {
      ...plan,
      tree: [
        { runnerId: a, parent: b, edge: id(5) },
        { runnerId: b, parent: null, edge: null },
      ],
    }
    net.restart(b, { validate: () => coordinated })
    const coordinator = net.nodes.get(b)!
    coordinator.engine.coordinate(tx, coordinated)
    await coordinator.engine.advance(tx)
    expect(coordinator.handoffs.evidence(context(coordinator.journal.work(tx)!, b))).toBeUndefined()
    net.state.now = 60_000
    await coordinator.engine.advance(tx)
    net.state.offline = false
    await coordinator.engine.advance(tx)
    expect(net.state.handed).toContainEqual({ from: b, to: a, phase: "final" })
    expect(coordinator.handoffs.receipt(tx, slot, b, "final")).toBeUndefined()
    expect(net.nodes.get(a)!.journal.work(tx)).toBeUndefined()
    expect(net.nodes.get(a)!.journal.rejected(tx)).toEqual({
      tx,
      coordinator: b,
      digest: proposalDigest(tx, b, plan.proposal),
      revision: 52,
    })
    expect(coordinator.journal.work(tx)?.pending).toEqual([])
    expect(coordinator.journal.outstanding()).toEqual([])
    expect(coordinator.engine["started"].size).toBe(0)
  })

  it.for(["vote", "final"] as const)(
    "keeps an abort's %s revokes until ordinary delivery is durably acknowledged",
    async (phase, { resources }) => {
      const net = network(resources)
      net.state.offline = true
      const coordinated = {
        ...plan,
        tree: [
          { runnerId: a, parent: b, edge: id(5) },
          { runnerId: b, parent: null, edge: null },
        ],
      }
      const coordinator = net.nodes.get(b)!
      const curve = createECDH("prime256v1")
      curve.setPrivateKey(Buffer.alloc(32, 1))
      const revoke: PoolDeviceRevoke = {
        device: { id: id(50), name: "Phone" },
        revoke: true,
        key: {
          kind: "revoke",
          slot,
          origin: "https://phone.example",
          epoch: id(7),
          publicKey: curve.getPublicKey().toString("base64url"),
          pairedBy: b,
        },
      }
      const queued = {
        peer: a,
        slot,
        id: revoke.device.id,
        kind: "revoke" as const,
        payload: JSON.stringify(revoke),
      }
      let checked = 0
      net.restart(b, {
        validate: () => coordinated,
        pending: () =>
          coordinator.store.devices
            .pendingKeys()
            .map((row) => JSON.parse(row.payload) as PoolDeviceRevoke),
        abortDrained: () => {
          checked++
          return coordinator.store.devices.pendingKeys().length === 0
        },
      })
      const record = () =>
        coordinator.journal.atomic(() => {
          coordinator.handoffs.record(revoke)
          coordinator.store.devices.queueKey(queued)
        })
      if (phase === "vote") record()
      coordinator.engine.coordinate(tx, coordinated)
      await coordinator.engine.advance(tx)
      if (phase === "final") record()
      net.state.now = 60_000
      await coordinator.engine.advance(tx)
      net.state.offline = false
      await coordinator.engine.advance(tx)
      expect(
        coordinator.handoffs.summary(context(coordinator.journal.work(tx)!, b), phase)?.count,
      ).toBe(1)
      expect(coordinator.handoffs.receipt(tx, slot, b, "final")).toBeUndefined()
      expect(coordinator.journal.work(tx)?.pending).toEqual([b])
      expect(coordinator.store.devices.pendingKeys()).toEqual([queued])
      expect(checked).toBeGreaterThan(0)
      // Ordinary input-slot delivery remains authorized without a change vote on its recipient.
      const recipient = net.nodes.get(a)!
      recipient.journal.atomic(() => {
        recipient.store.devices.add({
          id: revoke.device.id,
          name: revoke.device.name,
          publicKey: curve.getPublicKey(),
          createdAt: 1,
          origin: revoke.key.origin,
          binding: { slot, epoch: revoke.key.epoch, pairedBy: b },
        })
        recipient.store.devices.revoke(revoke.device.id, 2)
        recipient.handoffs.record(revoke)
      })
      expect(coordinator.store.devices.deliveredKey(queued)).toBe(true)
      await coordinator.engine.advance(tx)
      expect(recipient.store.devices.find(revoke.device.id)?.revokedAt).toBe(2)
      expect(recipient.handoffs.journal(slot)).toEqual([revoke])
      expect(coordinator.journal.work(tx)?.pending).toEqual([])
      expect(net.state.handed.filter((page) => page.phase === "final").length).toBeGreaterThan(1)
    },
  )

  it("does not use ordinary delivery fallback after the input roster changes", async ({
    resources,
  }) => {
    const net = network(resources)
    net.state.offline = true
    net.restart(b, { abortDrained: () => true })
    const coordinator = net.nodes.get(b)!
    coordinator.engine.coordinate(tx, plan)
    await coordinator.engine.advance(tx)
    net.state.now = 60_000
    await coordinator.engine.advance(tx)
    coordinator.journal.install(after)
    net.state.offline = false
    await coordinator.engine.advance(tx)
    expect(coordinator.journal.work(tx)?.pending).toEqual([b])
    coordinator.journal.install(
      snapshotOf({ ...before.roster, head: { ...before.roster.head!, slot: "b".repeat(26) } }),
    )
    await coordinator.engine.advance(tx)
    expect(coordinator.journal.work(tx)?.pending).toEqual([b])
  })

  it("never substitutes ordinary delivery for a committed final handoff", async ({ resources }) => {
    const net = network(resources)
    const coordinated = {
      ...plan,
      tree: [
        { runnerId: a, parent: b, edge: id(5) },
        { runnerId: b, parent: null, edge: null },
      ],
    }
    net.restart(a, { validate: () => coordinated })
    net.restart(b, { validate: () => coordinated, apply: () => {}, abortDrained: () => true })
    const coordinator = net.nodes.get(b)!
    coordinator.engine.coordinate(tx, coordinated)
    await coordinator.engine.advance(tx)
    await net.nodes.get(a)!.engine.advance(tx)
    await coordinator.engine.advance(tx)
    expect(coordinator.journal.work(tx)?.phase).toBe("committed")
    expect(coordinator.journal.current()?.hash).toBe(before.hash)
    net.state.handoffOffline = true
    await coordinator.engine.advance(tx)
    expect(coordinator.handoffs.receipt(tx, slot, b, "final")).toBeUndefined()
    expect(coordinator.journal.work(tx)?.pending).toEqual([b])
  })

  it("retires an abort after a never-prepared voter records its exact rejection", async ({
    resources,
  }) => {
    // Regression from the engine review's zz-critic2.test.ts counterexample.
    const net = network(resources)
    net.state.offline = true
    const coordinator = net.nodes.get(a)!
    coordinator.engine.coordinate(tx, plan)
    await coordinator.engine.advance(tx)
    net.state.now = 60_000
    await coordinator.engine.advance(tx)
    expect(coordinator.journal.work(tx)?.phase).toBe("aborted")
    net.state.offline = false
    for (let index = 0; index < 5; index++) {
      net.state.now += 15_000
      // eslint-disable-next-line no-await-in-loop -- Advance the five retry periods from the counterexample.
      await vi.advanceTimersByTimeAsync(15_000)
    }
    expect(net.nodes.get(b)!.journal.work(tx)).toBeUndefined()
    expect(net.nodes.get(b)!.journal.rejected(tx)).toEqual({
      tx,
      coordinator: a,
      digest: prepare(b).digest,
      revision: 52,
    })
    expect(coordinator.journal.work(tx)?.pending).toEqual([])
    expect(coordinator.journal.outstanding().map((work) => work.tx)).not.toContain(tx)
    const sent = coordinator.sent.filter((kind) => kind === "abort").length
    expect(sent).toBeGreaterThan(0)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(coordinator.sent.filter((kind) => kind === "abort")).toHaveLength(sent)
  })

  it("requires the complete exact unknown shape before retiring an unvoted abort", async ({
    resources,
  }) => {
    const net = network(resources)
    const unknown: LinkTunnelAnswer = {
      result: "unknown",
      tx,
      coordinator: a,
      digest: prepare(b).digest,
      by: b,
      version: null,
    }
    let reply: unknown = { result: "unknown" }
    const send = net.options(a).send
    net.restart(a, {
      send: (to, input) =>
        input.kind === "abort" ? Promise.resolve(reply as LinkTunnelAnswer) : send(to, input),
    })
    net.state.offline = true
    const coordinator = net.nodes.get(a)!
    coordinator.engine.coordinate(tx, plan)
    await coordinator.engine.advance(tx)
    net.state.now = 60_000
    await coordinator.engine.advance(tx)
    net.state.offline = false
    const invalid = [
      { result: "unknown" },
      { ...unknown, tx: undefined },
      { ...unknown, coordinator: undefined },
      { ...unknown, digest: undefined },
      { ...unknown, by: undefined },
      { ...unknown, version: undefined },
      { ...unknown, tx: id(8) },
      { ...unknown, coordinator: b },
      { ...unknown, digest: revokeSummary([]).hash },
      { ...unknown, by: a },
      { ...unknown, version: before.roster.version },
      { ...unknown, result: "pending" },
      { ...unknown, revokes: revokeSummary([]) },
    ]
    for (const answer of invalid) {
      reply = answer
      // eslint-disable-next-line no-await-in-loop -- Install each malformed reply before verifying it retains the delivery.
      await coordinator.engine.advance(tx)
      expect(coordinator.journal.work(tx)?.pending).toContain(b)
    }
    reply = unknown
    await coordinator.engine.advance(tx)
    expect(coordinator.journal.work(tx)?.pending).toEqual([])
  })

  it("never retires a recorded prepared vote on an unknown abort reply", async ({ resources }) => {
    const net = network(resources)
    const send = net.options(a).send
    let unknown = false
    net.restart(a, {
      send: async (to, input) => {
        if (unknown && input.kind === "abort")
          return {
            result: "unknown",
            tx,
            coordinator: a,
            digest: prepare(b).digest,
            by: b,
            version: null,
          }
        const answer = await send(to, input)
        if (input.kind === "prepare" && answer.result === "prepared") net.state.now = 60_000
        return answer
      },
    })
    await prepareBoth(net)
    const coordinator = net.nodes.get(a)!
    await coordinator.engine.advance(tx)
    const work = coordinator.journal.work(tx)!
    expect(work.phase).toBe("aborted")
    expect(work.metadata.votes).toHaveProperty(b)
    unknown = true
    await coordinator.engine.advance(tx)
    expect(coordinator.journal.work(tx)?.pending).toContain(b)
    expect(net.nodes.get(b)!.journal.work(tx)?.phase).toBe("prepared")
    unknown = false
    await coordinator.engine.advance(tx)
    expect(coordinator.journal.work(tx)?.pending).toEqual([])
    expect(net.nodes.get(b)!.journal.work(tx)?.phase).toBe("aborted")
  })

  it("checks votes saved concurrently with decision delivery before accepting unknown", async ({
    resources,
  }) => {
    const net = network(resources)
    const send = net.options(a).send
    let release!: (answer: LinkTunnelAnswer) => void
    const reply = new Promise<LinkTunnelAnswer>((resolve) => {
      release = resolve
    })
    net.restart(a, { send: (to, input) => (input.kind === "abort" ? reply : send(to, input)) })
    await prepareBoth(net)
    const coordinator = net.nodes.get(a)!
    const prepared = linkTunnelAnswer.parse(net.nodes.get(b)!.engine.receive(a, prepare(b)))
    expect(prepared.result).toBe("prepared")
    net.state.now = 60_000
    await coordinator.engine.advance(tx)
    const delivering = coordinator.engine.advance(tx)
    // Another completed probe saves its real handoff receipt while this delivery holds an older work snapshot.
    const current = coordinator.journal.work(tx)!
    coordinator.journal.save({
      ...current,
      metadata: {
        ...current.metadata,
        votes: {
          ...(current.metadata.votes as Record<string, unknown>),
          [b]: { revokes: prepared.revokes, handoff: prepared.handoff },
        },
      },
    })
    release({
      result: "unknown",
      tx,
      coordinator: a,
      digest: prepare(b).digest,
      by: b,
      version: null,
    })
    await delivering
    expect(coordinator.journal.work(tx)?.pending).toContain(b)
  })

  it("never treats unknown as acknowledgement of a commit", async ({ resources }) => {
    const net = network(resources)
    const send = net.options(a).send
    net.restart(a, {
      send: (to, input) =>
        input.kind === "commit"
          ? Promise.resolve({
              result: "unknown",
              tx,
              coordinator: a,
              digest: prepare(b).digest,
              by: b,
              version: null,
            })
          : send(to, input),
    })
    await prepareBoth(net)
    const coordinator = net.nodes.get(a)!
    await coordinator.engine.advance(tx)
    expect(coordinator.journal.work(tx)?.phase).toBe("committed")
    await coordinator.engine.advance(tx)
    expect(coordinator.journal.work(tx)?.pending).toContain(b)
    expect(net.nodes.get(b)!.journal.work(tx)?.phase).toBe("prepared")
  })

  it("keeps driving a durable voter and its deadline when the first fence effect fails", async ({
    resources,
  }) => {
    const net = network(resources)
    net.state.offline = true
    net.nodes.get(a)!.engine.coordinate(tx, plan)
    let failed = false
    net.restart(b, {
      fence: (work, uncertain) => {
        if (!failed) {
          failed = true
          throw new Error("A retained route disappeared after commit.")
        }
        net.options(b).fence(work, uncertain)
      },
    })
    const voter = net.nodes.get(b)!
    expect(voter.engine.receive(a, prepare(b))).toMatchObject({ result: "pending" })
    const work = voter.journal.work(tx)!
    expect(voter.journal.locked()?.tx).toBe(tx)
    expect(voter.handoffs.summary(context(work, b), "vote")).toEqual(revokeSummary([]))
    expect(voter.handoffs.evidence(context(work, b))).toBeUndefined()
    await vi.advanceTimersByTimeAsync(0)
    expect(voter.journal.work(tx)?.phase).toBe("prepared")
    expect(voter.handoffs.evidence(context(work, b))?.handoff).not.toBeNull()
    expect(voter.sent).toContain("status")
    net.state.now = 60_000
    await vi.advanceTimersByTimeAsync(60_000)
    expect(voter.fences).toContain(true)
    expect(voter.journal.locked()?.tx).toBe(tx)
    expect(voter.journal.work(tx)?.phase).toBe("prepared")
    expect(voter.resumed).toBe(0)
  })

  it("arms the coordinator deadline after its prepare fence effect fails", async ({
    resources,
  }) => {
    const net = network(resources)
    net.state.offline = true
    net.restart(a, {
      fence: () => {
        throw new Error("The route could not be retained.")
      },
    })
    const coordinator = net.nodes.get(a)!
    expect(coordinator.engine.coordinate(tx, plan)).toMatchObject({ result: "pending" })
    expect(coordinator.journal.locked()?.tx).toBe(tx)
    net.state.now = 60_000
    await vi.advanceTimersByTimeAsync(60_000)
    expect(coordinator.journal.work(tx)?.phase).toBe("aborted")
    expect(coordinator.journal.locked()).toBeUndefined()
  })

  it("does not recover a prepare that rolled back before its fence effect", async ({
    resources,
  }) => {
    const net = network(resources)
    net.restart(a, {
      pending: () => {
        throw new Error("The vote batch could not be frozen.")
      },
    })
    const coordinator = net.nodes.get(a)!
    expect(coordinator.engine.coordinate(tx, plan)).toEqual({ result: "conflict" })
    expect(coordinator.journal.work(tx)).toBeUndefined()
    expect(coordinator.journal.locked()).toBeUndefined()
    expect(coordinator.fences).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it("does not abort its own in-flight change for an older local contender", ({ resources }) => {
    const net = network(resources)
    const coordinator = net.nodes.get(a)!
    coordinator.engine.coordinate(tx, plan)
    expect(coordinator.engine.coordinate(id(0), plan)).toEqual({
      result: "conflict",
      held: { tx, coordinator: a },
    })
    expect(
      coordinator.engine.receive(b, {
        ...decision("status", a),
        kind: "status",
        contender: { tx: id(0), coordinator: a },
      }),
    ).toMatchObject({ result: "pending" })
    expect(coordinator.journal.work(tx)?.phase).toBe("preparing")
    expect(coordinator.journal.locked()?.tx).toBe(tx)
    expect(coordinator.journal.work(id(0))).toBeUndefined()
  })

  it("requires exact durable empty-batch receipts before committing and replays decisions", async ({
    resources,
  }) => {
    const net = network(resources)
    const coordinator = net.nodes.get(a)!
    expect(coordinator.engine.coordinate(tx, plan)).toMatchObject({ result: "pending" })
    expect(coordinator.journal.locked()?.tx).toBe(tx)
    expect(coordinator.journal.work(tx)?.revision).toBe(52)
    expect(coordinator.fences).toEqual([false])
    await coordinator.engine.advance(tx)
    expect(coordinator.journal.work(tx)?.phase).not.toBe("committed")
    await net.nodes.get(b)!.engine.advance(tx)
    await coordinator.engine.advance(tx)
    expect(coordinator.journal.work(tx)?.phase).toBe("committed")
    expect(coordinator.journal.current()?.hash).toBe(after.hash)
    expect(await coordinator.engine.wait(tx)).toMatchObject({
      result: "committed",
      revokes: revokeSummary([]),
    })
    await coordinator.engine.advance(tx)
    expect(net.nodes.get(b)!.journal.current()?.hash).toBe(after.hash)
    expect(coordinator.engine.receive(a, decision("commit", a))).toMatchObject({
      result: "committed",
    })
    expect(coordinator.applied).toBe(1)
    expect(coordinator.engine.receive(a, decision("abort", a))).toEqual({ result: "conflict" })
  })

  it("rejects receipt-free prepared answers and aborts at its own monotonic deadline", async ({
    resources,
  }) => {
    const net = network(resources)
    net.state.badVote = true
    await prepareBoth(net)
    const coordinator = net.nodes.get(a)!
    await coordinator.engine.advance(tx)
    expect(coordinator.journal.work(tx)?.phase).toBe("prepared")
    const waiting = coordinator.engine.wait(tx)
    net.state.now = 60_000
    await coordinator.engine.advance(tx)
    expect(await waiting).toMatchObject({ result: "aborted" })
    expect(coordinator.applied).toBe(0)
    expect(coordinator.journal.current()?.hash).toBe(before.hash)
  })

  it("never lets a prepared voter abort on silence and closes its uncertain service at 60 seconds", async ({
    resources,
  }) => {
    const net = network(resources)
    net.state.offline = true
    net.nodes.get(a)!.engine.coordinate(tx, plan)
    const voter = net.nodes.get(b)!
    expect(voter.engine.receive(a, prepare(b))).toMatchObject({ result: "pending" })
    await voter.engine.advance(tx)
    expect(voter.journal.work(tx)?.phase).toBe("prepared")
    net.state.now = 60_000
    await vi.advanceTimersByTimeAsync(60_000)
    expect(voter.fences).toContain(true)
    expect(voter.journal.work(tx)?.phase).toBe("prepared")
    expect(voter.journal.locked()?.tx).toBe(tx)
    expect(voter.sent).toContain("status")
    expect(voter.resumed).toBe(0)
  })

  it("only accepts an exact definitive unknown from the coordinator as an abort", async ({
    resources,
  }) => {
    const net = network(resources)
    const voter = net.nodes.get(b)!
    voter.engine.receive(a, prepare(b))
    await voter.engine.advance(tx)
    net.state.now = 60_000
    await voter.engine.advance(tx)
    expect(voter.journal.work(tx)?.phase).toBe("aborted")
    expect(voter.journal.locked()).toBeUndefined()
    expect(voter.resumed).toBe(1)
  })

  it("restores voter fences before sending and aborts undecided coordinators on restart", async ({
    resources,
  }) => {
    const net = network(resources)
    net.state.offline = true
    await prepareBoth(net)
    const voter = net.nodes.get(b)!
    voter.engine.receive(a, prepare(b))
    await voter.engine.advance(tx)
    voter.sent.length = 0
    const restored = net.restart(b)
    restored.recover()
    expect(voter.fences.at(-1)).toBe(true)
    expect(voter.sent).toEqual([])
    await restored.advance(tx)
    expect(voter.sent).toEqual(["status"])
    expect(voter.journal.work(tx)?.phase).toBe("prepared")
    const coordinator = net.nodes.get(a)!
    net.restart(a).recover()
    expect(coordinator.journal.work(tx)?.phase).toBe("aborted")
    expect(coordinator.applied).toBe(0)
  })

  it("replays a durable commit after coordinator restart without undoing it", async ({
    resources,
  }) => {
    const net = network(resources)
    net.state.lostCommit = true
    await prepareBoth(net)
    const coordinator = net.nodes.get(a)!
    await coordinator.engine.advance(tx)
    await coordinator.engine.advance(tx)
    expect(coordinator.journal.work(tx)?.phase).toBe("committed")
    expect(net.nodes.get(b)!.journal.work(tx)?.phase).toBe("prepared")
    net.restart(a).recover()
    net.state.lostCommit = false
    await coordinator.engine.advance(tx)
    expect(net.nodes.get(b)!.journal.work(tx)?.phase).toBe("committed")
    expect(coordinator.applied).toBe(1)
  })

  it("keeps the existing lock on collision and reports the older contender asynchronously", async ({
    resources,
  }) => {
    const net = network(resources)
    net.state.offline = true
    const voter = net.nodes.get(b)!
    voter.engine.receive(a, prepare(b))
    const older = id(0)
    const conflict = voter.engine.receive(a, prepare(b, older))
    expect(conflict).toEqual({ result: "conflict", held: { tx, coordinator: a } })
    expect(voter.journal.locked()?.tx).toBe(tx)
    expect(voter.sent).toEqual([])
    await voter.engine.advance(tx)
    expect(voter.sent).toContain("status")
    expect(voter.journal.work(tx)?.metadata.contender).toEqual({ tx: older, coordinator: a })
  })

  it("aborts a younger coordinator on an older contender and never changes a saved decision", async ({
    resources,
  }) => {
    const net = network(resources)
    net.state.offline = true
    const coordinator = net.nodes.get(a)!
    coordinator.engine.coordinate(tx, plan)
    const input = {
      ...decision("status", a),
      kind: "status" as const,
      contender: { tx: id(0), coordinator: b },
    }
    expect(coordinator.engine.receive(b, input)).toMatchObject({ result: "aborted" })
    expect(coordinator.journal.locked()).toBeUndefined()
    expect(coordinator.engine.receive(b, input)).toMatchObject({ result: "aborted" })
  })

  it("rolls back decision and roster application together and refuses successor overwrite", async ({
    resources,
  }) => {
    const net = network(resources)
    const voter = net.nodes.get(b)!
    net.nodes.get(a)!.engine.coordinate(tx, plan)
    voter.engine.receive(a, prepare(b))
    await voter.engine.advance(tx)
    net.state.failApply = true
    expect(() => voter.engine.receive(a, decision("commit", b))).toThrow("An atomic apply failed.")
    expect(voter.journal.work(tx)?.phase).toBe("prepared")
    expect(voter.journal.current()?.hash).toBe(before.hash)
    expect(voter.journal.locked()?.tx).toBe(tx)
    net.state.failApply = false
    voter.journal.install(after)
    expect(() => voter.engine.receive(a, decision("commit", b))).toThrow("successor")
    expect(voter.journal.work(tx)?.phase).toBe("prepared")
  })

  it("ignores prepared replies arriving after its deadline", async ({ resources }) => {
    const net = network(resources)
    const coordinator = net.nodes.get(a)!
    coordinator.engine.close()
    let release!: (answer: LinkTunnelAnswer) => void
    const pending = new Promise<LinkTunnelAnswer>((resolve) => {
      release = resolve
    })
    const engine = new PoolChanges(coordinator.journal, coordinator.handoffs, {
      ...net.options(a),
      send: () => pending,
    })
    resources.defer(() => engine.close())
    coordinator.engine = engine
    engine.coordinate(tx, plan)
    const running = engine.advance(tx)
    await Promise.resolve()
    await Promise.resolve()
    net.state.now = 60_000
    await vi.advanceTimersByTimeAsync(60_000)
    expect(coordinator.journal.work(tx)?.phase).toBe("aborted")
    const summary = revokeSummary([])
    release({
      result: "prepared",
      tx,
      coordinator: a,
      digest: prepare(b).digest,
      by: b,
      version: before.roster.version,
      revokes: summary,
      handoff: {
        tx,
        digest: prepare(b).digest,
        slot,
        voter: b,
        recipient: a,
        phase: "vote",
        ...summary,
      },
    })
    await running
    expect(coordinator.journal.work(tx)?.phase).toBe("aborted")
    expect(coordinator.applied).toBe(0)
  })

  it.for(["status", "commit"] as const)(
    "stops before reading the journal for a late %s reply",
    async (kind, { resources }) => {
      const net = network(resources)
      const runner = kind === "status" ? b : a
      const source = net.nodes.get(runner)!
      const { send } = net.options(runner)
      let reply: LinkTunnelAnswer | undefined
      net.restart(runner, {
        send: async (to, input) => {
          const answer = await send(to, input)
          if (input.kind === kind) {
            reply = answer
            source.engine.close()
            source.store.close()
          }
          return answer
        },
      })
      await prepareBoth(net)
      if (kind === "commit") {
        await source.engine.advance(tx)
        await source.engine.advance(tx)
      }
      expect(reply?.result).toBe(kind === "commit" ? "committed" : "prepared")
    },
  )

  it("stops a voter waiting for its handoff before reading the journal again", async ({
    resources,
  }) => {
    const net = network(resources)
    net.state.handoffOffline = true
    const voter = net.nodes.get(b)!
    voter.engine.receive(a, prepare(b))
    const running = voter.engine.advance(tx)
    expect(net.state.handed).toContainEqual({ from: b, to: a, phase: "vote" })
    voter.engine.close()
    const work = vi.spyOn(voter.journal, "work")
    resources.defer(() => work.mockRestore())
    await running
    expect(work).not.toHaveBeenCalled()
    expect(voter.journal.locked()?.tx).toBe(tx)
  })

  it("does not turn a closed coordinator's in-flight prepare into a decision", async ({
    resources,
  }) => {
    const net = network(resources)
    const coordinator = net.nodes.get(a)!
    coordinator.engine.close()
    let release!: (answer: LinkTunnelAnswer) => void
    const pending = new Promise<LinkTunnelAnswer>((resolve) => {
      release = resolve
    })
    const engine = new PoolChanges(coordinator.journal, coordinator.handoffs, {
      ...net.options(a),
      send: () => pending,
    })
    resources.defer(() => engine.close())
    coordinator.engine = engine
    engine.coordinate(tx, plan)
    const running = engine.advance(tx)
    await Promise.resolve()
    await Promise.resolve()
    engine.close()
    const summary = revokeSummary([])
    release({
      result: "prepared",
      tx,
      coordinator: a,
      digest: prepare(b).digest,
      by: b,
      version: before.roster.version,
      revokes: summary,
      handoff: {
        tx,
        digest: prepare(b).digest,
        slot,
        voter: b,
        recipient: a,
        phase: "vote",
        ...summary,
      },
    })
    await running
    expect(coordinator.journal.work(tx)?.phase).toBe("preparing")
    net.restart(a).recover()
    expect(coordinator.journal.work(tx)?.phase).toBe("aborted")
  })

  it("does not commit over a different slot even when its version was reused", async ({
    resources,
  }) => {
    const net = network(resources)
    net.nodes.get(a)!.engine.coordinate(tx, plan)
    const voter = net.nodes.get(b)!
    voter.engine.receive(a, prepare(b))
    await voter.engine.advance(tx)
    voter.journal.install(
      snapshotOf({ ...before.roster, head: { ...before.roster.head!, slot: "b".repeat(26) } }),
    )
    expect(() => voter.engine.receive(a, decision("commit", b))).toThrow("different slot")
    expect(voter.journal.work(tx)?.phase).toBe("prepared")
    expect(voter.applied).toBe(0)
  })

  it("keeps a durable commit and resolves waiters even if its after-commit service effect fails", async ({
    resources,
  }) => {
    const net = network(resources)
    const coordinator = net.nodes.get(a)!
    coordinator.engine.close()
    coordinator.engine = new PoolChanges(coordinator.journal, coordinator.handoffs, {
      ...net.options(a),
      resume: () => {
        throw new Error("Service effect failed after commit.")
      },
    })
    resources.defer(() => coordinator.engine.close())
    await prepareBoth(net)
    const waiting = coordinator.engine.wait(tx)
    await expect(coordinator.engine.advance(tx)).rejects.toThrow("after commit")
    expect(await waiting).toMatchObject({ result: "committed" })
    expect(coordinator.journal.work(tx)?.phase).toBe("committed")
    expect(coordinator.journal.current()?.hash).toBe(after.hash)
    expect(coordinator.engine.receive(a, decision("abort", a))).toEqual({ result: "conflict" })
  })

  it("keeps departure and its final revokes atomic with Forget's fresh-slot installation", async ({
    resources,
  }) => {
    const net = network(resources)
    net.state.offline = true
    net.nodes.get(a)!.engine.coordinate(tx, plan)
    const voter = net.nodes.get(b)!
    voter.engine.receive(a, prepare(b))
    await voter.engine.advance(tx)
    const original = voter.journal.work(tx)!
    const fresh = snapshotOf({
      ...before.roster,
      version: id(90),
      head: { ...before.roster.head!, slot: "b".repeat(26) },
    })
    expect(() =>
      voter.journal.atomic(() => {
        voter.engine.leaveForForget(tx)
        voter.journal.install(fresh)
        throw new Error("Fresh slot could not be saved.")
      }),
    ).toThrow("Fresh slot could not be saved.")
    expect(voter.journal.work(tx)?.metadata.leftForForget).toBeUndefined()
    expect(voter.journal.locked()?.tx).toBe(tx)
    expect(voter.journal.current()?.hash).toBe(before.hash)
    expect(voter.handoffs.summary(context(original, b), "final")).toBeUndefined()
    expect(voter.fences).toEqual([false])
    voter.engine.leaveForForget(tx)
    expect(voter.journal.locked()).toBeUndefined()
    expect(voter.journal.work(tx)?.metadata.leftForForget).toBe(true)
    expect(voter.handoffs.summary(context(original, b), "final")).toEqual(revokeSummary([]))
    expect(voter.handoffs.complete(context(original, b))).toBe(false)
    net.restart(b).recover()
    expect(voter.fences.at(-1)).toBe(true)
    expect(voter.journal.current()?.hash).toBe(before.hash)
    expect(voter.engine.receive(a, prepare(b, id(8)))).toEqual({
      result: "conflict",
      held: { tx, coordinator: a },
    })
    expect(voter.engine.receive(a, prepare(b))).toEqual({ result: "stale" })
  })

  it("permits an explicit Forget prepare on the departed input line", async ({ resources }) => {
    const net = network(resources)
    net.state.offline = true
    net.nodes.get(a)!.engine.coordinate(tx, plan)
    const voter = net.nodes.get(b)!
    voter.engine.receive(a, prepare(b))
    await voter.engine.advance(tx)
    voter.engine.leaveForForget(tx)
    const next = id(8)
    for (const snapshot of [before, after]) voter.journal.stage(next, snapshot)
    voter.engine.close()
    voter.engine = new PoolChanges(voter.journal, voter.handoffs, {
      ...net.options(b),
      validate: (_peer, input) => ({ ...plan, proposal: input.proposal }),
    })
    resources.defer(() => voter.engine.close())
    const proposal = { ...plan.proposal, action: "forget" as const }
    expect(
      voter.engine.receive(a, {
        ...prepare(b, next),
        proposal,
        digest: proposalDigest(next, a, proposal),
      }),
    ).toMatchObject({ result: "pending" })
    expect(voter.journal.locked()?.tx).toBe(next)
  })

  it("records late old-slot decisions without reactivating service or clearing a fresh lock", async ({
    resources,
  }) => {
    const net = network(resources)
    net.state.offline = true
    net.nodes.get(a)!.engine.coordinate(tx, plan)
    const voter = net.nodes.get(b)!
    voter.engine.receive(a, prepare(b))
    await voter.engine.advance(tx)
    voter.engine.leaveForForget(tx)
    const fresh = snapshotOf({
      ...before.roster,
      version: id(90),
      head: { ...before.roster.head!, slot: "b".repeat(26) },
    })
    voter.journal.install(fresh)
    const old = voter.journal.work(tx)!
    voter.journal.begin({
      ...old,
      tx: id(9),
      digest: proposalDigest(id(9), a, plan.proposal),
      input: fresh.roster.version,
      metadata: {},
      pending: [b],
    })
    expect(voter.engine.receive(a, decision("commit", b))).toMatchObject({
      result: "committed",
      revokes: revokeSummary([]),
    })
    expect(voter.journal.work(tx)?.metadata.leftForForget).toBe(true)
    expect(voter.journal.current()?.hash).toBe(fresh.hash)
    expect(voter.journal.locked()?.tx).toBe(id(9))
    expect(voter.applied).toBe(0)
    expect(voter.resumed).toBe(0)
    await voter.engine.advance(tx)
    expect(voter.journal.work(tx)?.pending).toEqual([])
    expect(voter.journal.outstanding().map((work) => work.tx)).toContain(tx)
    expect(voter.engine.receive(a, decision("commit", b))).toMatchObject({ result: "committed" })
    expect(voter.journal.locked()?.tx).toBe(id(9))
  })

  it.for([52, 53])(
    "records an authenticated unknown abort at its supplied revision %s",
    (revision, { resources }) => {
      const net = network(resources)
      const voter = net.nodes.get(b)!
      const input = decision("abort", b)
      const answer = voter.engine.receive(a, input, revision)
      expect(answer).toMatchObject({
        result: "unknown",
        tx,
        coordinator: a,
        digest: input.digest,
        by: b,
        version: null,
      })
      expect(voter.journal.rejected(tx)).toEqual({
        tx,
        coordinator: a,
        digest: input.digest,
        revision,
      })
      net.restart(b)
      expect(voter.engine.receive(a, input)).toEqual(answer)
      expect(voter.journal.rejected(tx)?.revision).toBe(revision)
      expect(voter.engine.receive(a, prepare(b), revision)).toEqual({ result: "conflict" })
      expect(voter.journal.locked()).toBeUndefined()
    },
  )

  it("uses an existing 53 vote instead of replacing it with a lower-floor rejection", async ({
    resources,
  }) => {
    const selected = admission(true)
    const net = network(resources, selected)
    net.state.offline = true
    net.nodes.get(a)!.engine.coordinate(tx, selected)
    const voter = net.nodes.get(b)!
    const digest = proposalDigest(tx, a, selected.proposal)
    voter.engine.receive(a, { ...prepare(b), proposal: selected.proposal, digest, surrender: true })
    await voter.engine.advance(tx)
    expect(voter.journal.work(tx)).toMatchObject({ revision: 53, phase: "prepared" })
    expect(voter.engine.receive(a, { ...decision("abort", b), digest }, 52)).toMatchObject({
      result: "aborted",
    })
    expect(voter.journal.work(tx)).toMatchObject({ revision: 53, phase: "aborted", digest })
    expect(voter.journal.rejected(tx)).toBeUndefined()
  })

  it("refuses unsupported rejection floors without interpreting or replacing their replay records", ({
    resources,
  }) => {
    const net = network(resources)
    const voter = net.nodes.get(b)!
    const input = decision("abort", b)
    voter.journal.reject(tx, a, input.digest, 54)
    expect(voter.engine.receive(a, input)).toEqual({ result: "outdated" })
    expect(voter.journal.rejected(tx)?.revision).toBe(54)
    expect(voter.engine.receive(a, decision("abort", b, id(8)), 54)).toEqual({ result: "outdated" })
    expect(voter.journal.rejected(id(8))).toBeUndefined()
    expect(voter.journal.current()?.hash).toBe(before.hash)
  })

  it("records unknown aborts before prepare and rejects wrong identities and newer work", ({
    resources,
  }) => {
    const net = network(resources)
    const voter = net.nodes.get(b)!
    expect(voter.engine.receive(a, decision("abort", b))).toMatchObject({ result: "unknown" })
    expect(voter.journal.rejected(tx)).toMatchObject({ tx, coordinator: a })
    expect(voter.engine.receive(a, prepare(b))).toEqual({ result: "conflict" })
    const newer: PoolWork = {
      tx: id(9),
      coordinator: a,
      digest: proposalDigest(id(9), a, plan.proposal),
      revision: 54,
      input: before.roster.version,
      phase: "prepared",
      proposal: plan.proposal,
      tree: plan.tree,
      pending: [a, b],
      metadata: { plan },
    }
    voter.journal.begin(newer)
    voter.engine.recover()
    expect(voter.fences).toEqual([true])
    expect(voter.engine.receive(a, prepare(b, newer.tx))).toEqual({ result: "outdated" })
    expect(voter.journal.locked()?.tx).toBe(newer.tx)
    expect(voter.sent).toEqual([])
    expect(
      voter.engine.receive(a, {
        ...decision("status", b, newer.tx),
        digest: revokeSummary([]).hash,
      }),
    ).toEqual({ result: "conflict" })
  })
})
