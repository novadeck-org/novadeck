import type { LinkTunnelAnswer, PoolMember } from "@novadeck/protocol"
import { vi } from "vitest"

import { describe, expect, it } from "../test.js"
import {
  PoolAdmissions,
  isAdmissionInput,
  type AdmissionSend,
  type AdmissionInput,
  type AdmissionOptions,
  type AdmissionPeer,
  type JoinCandidate,
} from "./admission.js"
import {
  dropHash,
  joinPool,
  PoolGraphError,
  proposalDigest,
  snapshotOf,
  type PoolPlan,
  type PoolSnapshot,
} from "./graph.js"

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
const tx = id(90)
const destination = snapshotOf({
  head: { slot: "a".repeat(26), born: 1, founder: runner(1) },
  version: id(50),
  members: [member(1), member(2), member(3)],
  edges: [
    [0, 1, id(12)],
    [1, 2, id(23)],
  ],
  drops: 0,
  dropHash: dropHash([]),
})
const unconfigured = snapshotOf({
  head: null,
  version: id(4),
  members: [{ ...member(4), member: id(4), hostKey: null }],
  edges: [],
  drops: 0,
  dropHash: dropHash([]),
})
const fresh = { ...member(4), member: id(104), hostKey: key(104) }

const setup = () => {
  const queue: (() => Promise<void>)[] = []
  const errors: unknown[] = []
  const sent: { from: string; to: string; input: AdmissionSend }[] = []
  const started: { tx: string; plan: PoolPlan }[] = []
  const current = new Map<number, PoolSnapshot>([
    [1, destination],
    [2, destination],
    [3, destination],
    [4, unconfigured],
  ])
  const peers = new Map<number, Map<string, AdmissionPeer>>()
  const revoked = new Set<string>()
  const changes = new Map<number, number>()
  const reads = { current: 0, candidate: 0, queued: 0 }
  let local: JoinCandidate = {
    snapshot: unconfigured,
    candidate: fresh,
    phones: 0,
    fingerprint: "no-local-keys",
  }
  let plan: PoolPlan | undefined
  let attempts = 0
  for (const value of [1, 2, 3, 4]) peers.set(value, new Map())
  for (const [a, b, edge, issuer, redeemer] of [
    [1, 2, 12, 1, 2],
    [2, 3, 23, 2, 3],
    [1, 4, 14, 4, 1],
  ] as const) {
    for (const [from, to] of [
      [a, b],
      [b, a],
    ])
      peers.get(from!)!.set(runner(to!), {
        runnerId: runner(to!),
        edge: id(edge),
        issuer: runner(issuer),
        redeemer: runner(redeemer),
        revision: 52,
        active: true,
        securePair: true,
        verifiedWss: true,
        greeted: true,
      })
  }
  const nodes = new Map<number, PoolAdmissions>()
  const options = (value: number): AdmissionOptions => ({
    here: runner(value),
    current: () => {
      reads.current++
      return current.get(value)!
    },
    peer: (peerId) => peers.get(value)!.get(peerId),
    authorized: (session, role) =>
      !revoked.has(session) &&
      (session === `owner-${value}` || (role === "destination" && session === `direct-${value}`)),
    candidate: () => {
      reads.candidate++
      return local
    },
    propose: async (_peer, request) => {
      const attempt = attempts++
      expect(request.before).toBe(unconfigured.hash)
      plan = joinPool({
        destination: current.get(1)!,
        joining: unconfigured,
        edge: { a: runner(1), b: runner(4), edge: id(14) },
        issuer: runner(4),
        redeemer: runner(1),
        candidate: fresh,
        version: id(51 + attempt),
      })
      return { tx: id(90 + attempt), plan }
    },
    send: async (to, input) => {
      sent.push({ from: runner(value), to, input: structuredClone(input) })
      const target = [1, 2, 3, 4].find((candidate) => runner(candidate) === to)!
      return isAdmissionInput(input)
        ? nodes.get(target)!.receive(runner(value), input)
        : (nodes.get(target)!.surrenderPage(runner(value), input) ?? { result: "conflict" })
    },
    enqueue: (work) => {
      reads.queued++
      queue.push(work)
    },
    start: async (change, proposed) => {
      started.push({ tx: change, plan: proposed })
    },
    changed: () => changes.set(value, (changes.get(value) ?? 0) + 1),
  })
  for (const value of [1, 2, 3, 4]) nodes.set(value, new PoolAdmissions(options(value)))
  const drain = async () => {
    while (queue.length)
      try {
        // eslint-disable-next-line no-await-in-loop -- In the order they were sent.
        await queue.shift()!()
      } catch (error) {
        errors.push(error)
      }
  }
  const begin = async () => {
    nodes.get(4)!.begin(runner(1))
    await drain()
    expect(errors).toEqual([])
  }
  return {
    nodes,
    current,
    peers,
    revoked,
    changes,
    reads,
    sent,
    started,
    errors,
    options,
    drain,
    begin,
    plan: () => plan!,
    changeLocal: (next: Partial<JoinCandidate>) => {
      local = { ...local, ...next }
    },
  }
}

describe("linked proposal refusals", () => {
  // Machine 1 redeemed machine 4's invite but already belongs to a larger
  // group, so 4 sends the reverse request and 1 checks its proposal.
  const linked = () => {
    const app = setup()
    const problems = new Map<number, string | undefined>()
    const options = (value: number): AdmissionOptions => ({
      ...app.options(value),
      automatic: () => true,
      peer: (peerId) => {
        const peer = app.peers.get(value)?.get(peerId)
        return peer && { ...peer, revision: 54 }
      },
      problem: (_, reason) => problems.set(value, reason),
    })
    for (const n of [1, 4]) app.nodes.set(n, new PoolAdmissions(options(n)))
    return { ...app, problems, options }
  }
  for (const [result, row] of [
    ["full", "member-limit"],
    ["outdated", "outdated"],
    ["merge-required", "merge-required"],
    ["conflict", "conflict"],
  ] as const)
    it(`returns ${result} to the joiner without acknowledging a proposal that failed`, async () => {
      const app = linked()
      app.nodes.set(
        1,
        new PoolAdmissions({
          ...app.options(1),
          propose: async () => {
            throw new PoolGraphError(result)
          },
        }),
      )
      await app.nodes.get(1)!.connect(runner(4))
      await app.drain()
      expect(app.errors).toEqual([])
      expect(app.sent.map((m) => m.input.kind)).toEqual(["linkIntent", "joinRequest"])
      expect(app.problems.get(1)).toBe(row)
      expect(app.problems.get(4)).toBe(row)
      expect(app.nodes.get(4)!.view(true, (peerId) => peerId, unconfigured).requests).toMatchObject(
        [{ phase: "withdrawn" }],
      )
      expect(app.started).toEqual([])
    })
  it("distinguishes a full admission queue from a full relay or member limit", async () => {
    const app = linked()
    const options = app.options(4)
    app.nodes.set(
      4,
      new PoolAdmissions({
        ...options,
        send: async (to, input) =>
          input.kind === "joinRequest" ? { result: "full" } : options.send(to, input),
      }),
    )
    await app.nodes.get(1)!.connect(runner(4))
    await app.drain()
    expect(app.problems.get(4)).toBe("admission-full")
    expect(app.nodes.get(4)!.view(true, (peerId) => peerId, unconfigured).requests).toMatchObject([
      { phase: "withdrawn" },
    ])
  })
  it("returns link-again when only the invite issuer has an exclusion", async () => {
    const app = linked()
    app.nodes.set(4, new PoolAdmissions({ ...app.options(4), automatic: () => false }))
    await app.nodes.get(1)!.connect(runner(4))
    await app.drain()
    expect(app.problems.get(1)).toBe("link-again")
    expect(app.sent.map((m) => m.input.kind)).toEqual(["linkIntent"])
  })
  it("preserves an attempt while a temporary unavailable path recovers", async () => {
    const app = linked()
    const options = app.options(1)
    let away = true
    app.nodes.set(
      1,
      new PoolAdmissions({
        ...options,
        propose: async (peer, input) => {
          if (away) throw new PoolGraphError("pending")
          return options.propose(peer, input)
        },
      }),
    )
    app.changeLocal({ phones: 1 })
    await app.nodes.get(1)!.connect(runner(4))
    await app.drain()
    expect(app.problems.get(4)).toBeUndefined()
    expect(app.nodes.get(4)!.view(true, (peerId) => peerId, unconfigured).requests).toMatchObject([
      { phase: "requested" },
    ])
    away = false
    await app.nodes.get(1)!.connect(runner(4))
    await app.drain()
    expect(app.errors).toEqual([])
    expect(app.nodes.get(4)!.confirmations()).toHaveLength(1)
  })
})

describe("the read-only pool admission view", () => {
  const name = (runnerId: string): string => `name-${runnerId.slice(-1)}`

  it("reads an unconfigured runner without creating its slot, candidate or request", () => {
    const app = setup()
    const options = app.options(4)
    const node = new PoolAdmissions({
      ...options,
      current: () => {
        throw new Error("A view cannot allocate a slot")
      },
      candidate: () => {
        throw new Error("A view cannot allocate a candidate")
      },
    })
    expect(node.view(true, name)).toEqual({ requests: [], admissions: [] })
    expect(node.view(false, name)).toEqual({ requests: [], admissions: [] })
    expect(app.reads).toEqual({ current: 0, candidate: 0, queued: 0 })
    expect(app.changes.size).toBe(0)
    expect(app.sent).toEqual([])
  })

  it("shows owner-only requested and review phases without granting either confirmation", async () => {
    const app = setup()
    const joining = app.nodes.get(4)!
    joining.begin(runner(1))
    const reads = { ...app.reads }
    const changes = new Map(app.changes)
    expect(joining.view(true, name)).toEqual({
      requests: [{ peer: { id: runner(1), name: name(runner(1)) }, tx: null, phase: "requested" }],
      admissions: [],
    })
    expect(joining.view(false, name).requests).toEqual([])
    expect(app.reads).toEqual(reads)
    expect(app.changes).toEqual(changes)
    await app.drain()
    expect(joining.view(true, name, unconfigured).requests[0]).toMatchObject({
      tx,
      phase: "review",
    })
    const [admission] = app.nodes.get(1)!.view(false, name, destination).admissions
    const preview = app.sent.find((item) => item.input.kind === "preview")!.input
    if (preview.kind !== "preview") throw new Error("Missing preview")
    expect(admission).toEqual({
      tx,
      digest: preview.request.digest,
      sponsor: { id: runner(1), name: "machine-1" },
      joining: { id: runner(4), name: "machine-4" },
      slot: destination.roster.head!.slot,
      version: destination.roster.version,
      phase: "review",
    })
    await expect(
      app.nodes.get(1)!.approve("owner-1", { tx, digest: admission!.digest, allow: true }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(joining.joinPool("owner-4", tx)).rejects.toMatchObject({ code: "FORBIDDEN" })
  })

  it("notifies and displays local and forwarded approvals, consent and withdrawal without a link delta", async () => {
    const app = setup()
    await app.begin()
    const sponsor = app.nodes.get(1)!
    const joining = app.nodes.get(4)!
    const voter = app.nodes.get(3)!
    const [display] = voter.admissions("direct-3")
    const before = new Map(app.changes)
    await voter.approve("direct-3", { tx, digest: display!.digest, allow: true })
    expect(app.changes.get(3)).toBeGreaterThan(before.get(3)!)
    expect(app.changes.get(1)).toBeGreaterThan(before.get(1)!)
    expect(voter.view(false, name, destination).admissions[0]!.phase).toBe("waiting")
    expect(sponsor.view(false, name, destination).admissions[0]!.phase).toBe("waiting")
    joining.joinPlan("owner-4", runner(1))
    const confirmed = new Map(app.changes)
    await joining.joinPool("owner-4", tx)
    expect(app.changes.get(4)).toBeGreaterThan(confirmed.get(4)!)
    expect(app.changes.get(1)).toBeGreaterThan(confirmed.get(1)!)
    expect(joining.view(true, name, unconfigured).requests[0]!.phase).toBe("waiting")
    const declined = setup()
    await declined.begin()
    declined.nodes.get(4)!.joinPlan("owner-4", runner(1))
    const closing = new Map(declined.changes)
    await declined.nodes.get(4)!.joinPool("owner-4", tx, false)
    expect(declined.changes.get(4)).toBeGreaterThan(closing.get(4)!)
    expect(declined.nodes.get(4)!.view(true, name, unconfigured).requests[0]!.phase).toBe(
      "withdrawn",
    )
    expect(declined.nodes.get(1)!.view(false, name, destination).admissions[0]!.phase).toBe(
      "withdrawn",
    )
    await declined.drain()
    expect(declined.changes.get(2)).toBeGreaterThan(closing.get(2)!)
    expect(declined.changes.get(3)).toBeGreaterThan(closing.get(3)!)
    expect(declined.nodes.get(3)!.view(false, name, destination).admissions[0]!.phase).toBe(
      "withdrawn",
    )
  })

  it("keeps destination review pending after the joining owner's consent alone", async () => {
    const app = setup()
    await app.begin()
    const joining = app.nodes.get(4)!
    joining.joinPlan("owner-4", runner(1))
    const before = app.changes.get(1)!
    await joining.joinPool("owner-4", tx)
    expect(app.changes.get(1)).toBeGreaterThan(before)
    expect(joining.view(true, name, unconfigured).requests[0]!.phase).toBe("waiting")
    expect(app.nodes.get(1)!.view(false, name, destination).admissions[0]!.phase).toBe("review")
    expect(app.started).toEqual([])
  })

  it("uses frozen sponsor names for self and indirect members, and waits only after a positive approval response", async () => {
    const app = setup()
    await app.begin()
    const preview = app.sent.find((item) => item.input.kind === "preview")!.input
    if (preview.kind !== "preview") throw new Error("Missing preview")
    expect(
      app.nodes.get(1)!.view(false, () => "Wrong current name", destination).admissions[0]!.sponsor,
    ).toEqual({ id: runner(1), name: "machine-1" })
    let result: "pending" | "conflict" | "kept" = "pending"
    const node = new PoolAdmissions({ ...app.options(3), send: async () => ({ result }) })
    await node.receive(runner(2), { kind: "admission", request: preview.request, to: runner(3) })
    const [display] = node.admissions("direct-3")
    expect(
      node.view(false, () => "Wrong current name", destination).admissions[0]!.sponsor,
    ).toEqual({ id: runner(1), name: "machine-1" })
    for (const refused of ["pending", "conflict"] as const) {
      result = refused
      // eslint-disable-next-line no-await-in-loop -- Neither refusal may record a destination approval.
      await expect(
        node.approve("direct-3", { tx, digest: display!.digest, allow: true }),
      ).rejects.toMatchObject({ code: "CONFLICT" })
      expect(node.view(false, name, destination).admissions[0]!.phase).toBe("review")
    }
    result = "kept"
    const before = app.changes.get(3)!
    await node.approve("direct-3", { tx, digest: display!.digest, allow: true })
    expect(app.changes.get(3)).toBeGreaterThan(before)
    expect(node.view(false, name, destination).admissions[0]!.phase).toBe("waiting")
  })

  it("suppresses a stale credential or roster without reconciling, deleting records or allocating candidates", async () => {
    const app = setup()
    await app.begin()
    const joining = app.nodes.get(4)!
    const sponsor = app.nodes.get(1)!
    const peer = app.peers.get(4)!.get(runner(1))!
    app.peers.get(4)!.set(runner(1), { ...peer, edge: id(99) })
    const reads = { ...app.reads }
    const changes = new Map(app.changes)
    expect(joining.view(true, name, unconfigured).requests).toEqual([])
    expect(
      sponsor.view(false, name, snapshotOf({ ...destination.roster, version: id(60) })).admissions,
    ).toEqual([])
    expect(sponsor.view(false, name).admissions).toEqual([])
    app.peers.get(4)!.set(runner(1), peer)
    expect(joining.view(true, name, unconfigured).requests[0]!.phase).toBe("review")
    expect(sponsor.view(false, name, destination).admissions[0]!.phase).toBe("review")
    expect(app.reads).toEqual(reads)
    expect(app.changes).toEqual(changes)
    expect(app.started).toEqual([])
  })

  it("bounds and sorts outgoing requests with multibyte names without mutating on repeated reads", () => {
    const app = setup()
    const options = app.options(4)
    const node = new PoolAdmissions({
      ...options,
      peer: (peerId) => ({
        runnerId: peerId,
        edge: id(Number(peerId.slice(-12))),
        issuer: runner(4),
        redeemer: peerId,
        revision: 52,
        active: true,
        securePair: true,
        verifiedWss: true,
        greeted: true,
      }),
    })
    for (let value = 164; value >= 100; value--) node.begin(runner(value))
    const reads = { ...app.reads }
    const changes = new Map(app.changes)
    const view = node.view(true, () => "界".repeat(64), unconfigured)
    expect(view.requests).toHaveLength(64)
    expect(view.requests.map((request) => request.peer.id)).toEqual(
      Array.from({ length: 64 }, (_, index) => runner(100 + index)),
    )
    expect(node.view(false, name, unconfigured).requests).toEqual([])
    expect(node.view(true, () => "界".repeat(64), unconfigured)).toEqual(view)
    expect(app.reads).toEqual(reads)
    expect(app.changes).toEqual(changes)
  })

  it("bounds admissions in transaction order, prioritizes active prompts and omits roster and key material", async () => {
    const app = setup()
    await app.begin()
    const preview = app.sent.find((item) => item.input.kind === "preview")!.input
    if (preview.kind !== "preview") throw new Error("Missing preview")
    const node = app.nodes.get(2)!
    const requests = Array.from({ length: 63 }, (_, index): AdmissionInput => ({
      kind: "admission",
      to: runner(2),
      request: { ...preview.request, tx: id(1000 + index) },
    })).toReversed()
    await Promise.all(requests.map((request) => node.receive(runner(1), request)))
    const view = node.view(false, () => "界".repeat(64), destination)
    expect(view.admissions.map((admission) => admission.tx)).toEqual(
      [tx, ...Array.from({ length: 63 }, (_, index) => id(1000 + index))].toSorted(),
    )
    expect(Object.keys(view.admissions[0]!)).toEqual([
      "tx",
      "digest",
      "sponsor",
      "joining",
      "slot",
      "version",
      "phase",
    ])
    expect(JSON.stringify(view)).not.toMatch(
      /hostKey|seed|credential|dropHash|secret|fingerprint|"roster"/,
    )
    expect(new TextEncoder().encode(JSON.stringify(view)).length).toBeLessThan(192 * 1024)
    view.admissions[0]!.joining.name = "Changed outside"
    expect(node.view(false, name, destination).admissions[0]!.joining.name).toBe("machine-4")
    await node.receive(runner(1), {
      kind: "withdrawAdmission",
      tx,
      digest: preview.request.digest,
      sponsor: runner(1),
      version: destination.roster.version,
      to: runner(2),
    })
    expect(
      node.view(false, name, destination).admissions.find((admission) => admission.tx === tx)!
        .phase,
    ).toBe("withdrawn")
    await node.receive(runner(1), {
      kind: "admission",
      to: runner(2),
      request: { ...preview.request, tx: id(2000) },
    })
    const full = node.view(false, name, destination).admissions
    expect(full).toHaveLength(64)
    expect(full.some((admission) => admission.tx === tx)).toBe(false)
    expect(full.some((admission) => admission.tx === id(2000))).toBe(true)
  })
})

describe("H1 join previews and local authorization", () => {
  it("withdraws a denied joining request and permits a fresh preview without reviving the old transaction", async () => {
    const app = setup()
    await app.begin()
    const joining = app.nodes.get(4)!
    const original = app.sent.find((item) => item.input.kind === "preview")!.input
    if (original.kind !== "preview") throw new Error("Missing preview")
    const [display] = app.nodes.get(3)!.admissions("direct-3")
    await app.nodes.get(3)!.approve("direct-3", { tx, digest: display!.digest, allow: false })
    await app.drain()
    expect(joining.view(true, () => "sponsor", unconfigured).requests[0]).toMatchObject({
      tx,
      phase: "withdrawn",
    })
    expect(() => joining.joinPlan("owner-4", runner(1))).toThrow("preview is still pending")
    await app.drain()
    const next = joining.joinPlan("owner-4", runner(1))
    expect(next.tx).not.toBe(tx)
    expect(joining.view(true, () => "sponsor", unconfigured).requests).toMatchObject([
      { tx: next.tx, phase: "review" },
    ])
    await expect(joining.receive(runner(1), original)).resolves.toEqual({ result: "stale" })
    await expect(
      joining.receive(runner(1), {
        kind: "withdrawAdmission",
        tx,
        digest: original.request.digest,
        sponsor: runner(1),
        version: original.request.version,
        to: runner(4),
      }),
    ).resolves.toEqual({ result: "kept" })
    await expect(joining.joinPool("owner-4", tx)).rejects.toMatchObject({ code: "CONFLICT" })
    expect(joining.canStage(runner(1), tx)).toBe(false)
    expect(() => joining.verifyVote(tx, original.request.digest, app.plan())).toThrow()
    expect(joining.view(true, () => "sponsor", unconfigured).requests[0]!.tx).toBe(next.tx)
    const [approval] = app.nodes.get(1)!.admissions("owner-1")
    await app.nodes
      .get(1)!
      .approve("owner-1", { tx: next.tx, digest: approval!.digest, allow: true })
    await joining.joinPool("owner-4", next.tx)
    await app.drain()
    expect(app.started.map((change) => change.tx)).toEqual([next.tx])
    expect(app.errors).toEqual([])
  })

  it("marks a stale click withdrawn even when the sponsor's withdrawal notification was lost", async () => {
    const app = setup()
    const options = app.options(1)
    app.nodes.set(
      1,
      new PoolAdmissions({
        ...options,
        send: async (to, input) =>
          input.kind === "withdrawAdmission" && to === runner(4)
            ? { result: "kept" }
            : options.send(to, input),
      }),
    )
    await app.begin()
    const [display] = app.nodes.get(3)!.admissions("direct-3")
    await app.nodes.get(3)!.approve("direct-3", { tx, digest: display!.digest, allow: false })
    await app.drain()
    const joining = app.nodes.get(4)!
    expect(joining.view(true, () => "sponsor", unconfigured).requests[0]!.phase).toBe("review")
    joining.joinPlan("owner-4", runner(1))
    await expect(joining.joinPool("owner-4", tx)).rejects.toMatchObject({ code: "CONFLICT" })
    expect(joining.view(true, () => "sponsor", unconfigured).requests[0]!.phase).toBe("withdrawn")
    expect(joining.canStage(runner(1), tx)).toBe(false)
    await app.drain()
    expect(app.started).toEqual([])
  })

  it("replays the same unacknowledged confirmation until the sponsor acknowledges it", async () => {
    const app = setup()
    const options = app.options(4)
    let fail = true
    const joining = new PoolAdmissions({
      ...options,
      send: async (to, input) => {
        if (fail && input.kind === "joinConsent") throw new Error("Reply lost")
        return options.send(to, input)
      },
    })
    app.nodes.set(4, joining)
    await app.begin()
    joining.joinPlan("owner-4", runner(1))
    await joining.joinPool("owner-4", tx)
    expect(joining.view(true, () => "sponsor", unconfigured).requests[0]!.phase).toBe("confirming")
    fail = false
    await joining.joinPool("owner-4", tx)
    expect(joining.view(true, () => "sponsor", unconfigured).requests[0]!.phase).toBe("waiting")
  })

  it("accepts a reverse prepare before the confirmation acknowledgement and never withdraws a committed request", async () => {
    const app = setup()
    const options = app.options(4)
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let entered!: () => void
    const received = new Promise<void>((resolve) => {
      entered = resolve
    })
    const joining = new PoolAdmissions({
      ...options,
      send: async (to, input) => {
        const answer = await options.send(to, input)
        if (input.kind === "joinConsent") {
          joining.verifyVote(input.tx, input.digest, app.plan())
          entered()
          await held
        }
        return answer
      },
    })
    app.nodes.set(4, joining)
    await app.begin()
    const sponsor = app.nodes.get(1)!
    const [display] = sponsor.admissions("owner-1")
    await sponsor.approve("owner-1", { tx, digest: display!.digest, allow: true })
    joining.joinPlan("owner-4", runner(1))
    await app.drain()
    const confirming = joining.joinPool("owner-4", tx)
    await received
    expect(joining.canStage(runner(1), tx)).toBe(true)
    expect(joining.view(true, () => "sponsor", unconfigured).requests[0]!.phase).toBe("confirming")
    sponsor.consume(tx, display!.digest, app.plan())
    app.current.set(1, app.plan().after[0]!)
    sponsor.invalidate(tx)
    await app.drain()
    expect(app.sent.some((item) => item.input.kind === "withdrawAdmission")).toBe(false)
    release()
    await confirming
    expect(joining.view(true, () => "sponsor", unconfigured).requests[0]!.phase).toBe("waiting")
    app.current.set(4, app.plan().after[0]!)
    joining.invalidate(tx)
    expect(joining.view(true, () => "sponsor", app.plan().after[0]!).requests).toEqual([])
  })

  it("acknowledges decline when the exact withdrawal arrives before its reply", async () => {
    const app = setup()
    const options = app.options(4)
    const joining = new PoolAdmissions({
      ...options,
      send: async (to, input) => {
        const answer = await options.send(to, input)
        if (input.kind === "joinConsent") await app.drain()
        return answer
      },
    })
    app.nodes.set(4, joining)
    await app.begin()
    joining.joinPlan("owner-4", runner(1))
    await expect(joining.joinPool("owner-4", tx, false)).resolves.toBeUndefined()
    expect(joining.view(true, () => "sponsor", unconfigured).requests[0]!.phase).toBe("withdrawn")
    expect(joining.canStage(runner(1), tx)).toBe(false)
    expect(app.started).toEqual([])
    expect(app.errors).toEqual([])
  })

  it.each([false, true])(
    "accepts a late positive reply only for its own committed change: %s",
    async (committed) => {
      const app = setup()
      const options = app.options(4)
      let release!: () => void
      const held = new Promise<void>((resolve) => {
        release = resolve
      })
      let entered!: () => void
      const received = new Promise<void>((resolve) => {
        entered = resolve
      })
      const joining = new PoolAdmissions({
        ...options,
        send: async (to, input) => {
          const answer = await options.send(to, input)
          if (input.kind === "joinConsent") {
            entered()
            await held
          }
          return answer
        },
      })
      app.nodes.set(4, joining)
      await app.begin()
      joining.joinPlan("owner-4", runner(1))
      const confirming = joining.joinPool("owner-4", tx)
      await received
      app.current.set(
        4,
        committed
          ? app.plan().after[0]!
          : snapshotOf({
              head: { slot: "b".repeat(26), born: 1, founder: runner(4) },
              version: id(99),
              members: [{ ...member(4), member: id(200), hostKey: key(200) }],
              edges: [],
              drops: 0,
              dropHash: dropHash([]),
            }),
      )
      joining.invalidate(committed ? tx : undefined)
      release()
      if (committed) await expect(confirming).resolves.toBeUndefined()
      else await expect(confirming).rejects.toMatchObject({ code: "CONFLICT" })
      expect(joining.canStage(runner(1), tx)).toBe(false)
    },
  )

  it("shows expired approvals and confirmations as withdrawn to another authorized viewer", async () => {
    const app = setup()
    await app.begin()
    const sponsor = app.nodes.get(1)!
    const joining = app.nodes.get(4)!
    const [display] = sponsor.admissions("direct-1")
    await sponsor.approve("direct-1", { tx, digest: display!.digest, allow: true })
    joining.joinPlan("owner-4", runner(1))
    await joining.joinPool("owner-4", tx)
    app.revoked.add("direct-1")
    app.revoked.add("owner-4")
    sponsor.reconcile()
    joining.reconcile()
    expect(sponsor.view(false, () => "sponsor", destination).admissions[0]!.phase).toBe("withdrawn")
    expect(joining.view(true, () => "sponsor", unconfigured).requests[0]!.phase).toBe("withdrawn")
    expect(sponsor.canStage(runner(4), tx)).toBe(false)
    expect(joining.canStage(runner(1), tx)).toBe(false)
    await expect(
      sponsor.approve("owner-1", { tx, digest: display!.digest, allow: true }),
    ).rejects.toMatchObject({ code: "CONFLICT" })
    expect(() => sponsor.consume(tx, display!.digest, app.plan())).toThrow()
    await app.drain()
    expect(app.started).toEqual([])
  })

  it("refuses approval and consent replays after an abort even before the withdrawal arrives", async () => {
    const app = setup()
    await app.begin()
    const sponsor = app.nodes.get(1)!
    const approving = app.nodes.get(2)!
    const joining = app.nodes.get(4)!
    const [display] = approving.admissions("owner-2")
    await approving.approve("owner-2", { tx, digest: display!.digest, allow: true })
    joining.joinPlan("owner-4", runner(1))
    await joining.joinPool("owner-4", tx)
    await app.drain()
    sponsor.consume(tx, display!.digest, app.plan())
    sponsor.invalidate()
    // Hold the queued withdrawal. The matching request is still open on both peers.
    const decision = app.sent.find(({ input }) => input.kind === "admissionDecision")!
    if (decision.input.kind !== "admissionDecision") throw new Error("Missing decision")
    await expect(sponsor.receive(runner(2), decision.input)).resolves.toEqual({ result: "stale" })
    await expect(joining.joinPool("owner-4", tx)).rejects.toMatchObject({ code: "CONFLICT" })
    expect(joining.view(true, () => "sponsor", unconfigured).requests[0]?.phase).toBe("withdrawn")
    expect(joining.canStage(runner(1), tx)).toBe(false)
  })

  it("shows an aborted consumed admission as withdrawn rather than waiting on the same roster", async () => {
    const app = setup()
    await app.begin()
    const sponsor = app.nodes.get(1)!
    const joining = app.nodes.get(4)!
    const [display] = sponsor.admissions("owner-1")
    await sponsor.approve("owner-1", { tx, digest: display!.digest, allow: true })
    joining.joinPlan("owner-4", runner(1))
    await joining.joinPool("owner-4", tx)
    sponsor.consume(tx, display!.digest, app.plan())
    sponsor.invalidate()
    await app.drain()
    expect(sponsor.view(false, () => "sponsor", destination).admissions[0]!.phase).toBe("withdrawn")
    expect(joining.view(true, () => "sponsor", unconfigured).requests[0]!.phase).toBe("withdrawn")
    expect(joining.canStage(runner(1), tx)).toBe(false)
  })

  it("returns pending before the preview and sends only the privacy-safe display before both approvals", async () => {
    const app = setup()
    expect(() => app.nodes.get(4)!.joinPlan("owner-4", runner(1))).toThrow(
      "preview is still pending",
    )
    await app.drain()
    expect(app.errors).toEqual([])
    const shown = app.nodes.get(4)!.joinPlan("owner-4", runner(1))
    expect(shown).toEqual({
      tx,
      slot: destination.roster.head!.slot,
      phones: 0,
      roster: [1, 2, 3].map((value) => ({ id: runner(value), name: `machine-${value}` })),
    })
    const preview = app.sent.find((item) => item.input.kind === "preview")!.input
    expect(preview.kind).toBe("preview")
    if (preview.kind !== "preview") throw new Error("Missing preview")
    expect(Object.keys(preview.request)).toEqual([
      "tx",
      "digest",
      "sponsor",
      "edge",
      "issuer",
      "redeemer",
      "joining",
      "member",
      "slot",
      "version",
      "roster",
    ])
    expect(JSON.stringify(preview)).not.toContain("hostKey")
    expect(JSON.stringify(preview)).not.toContain("dropHash")
    expect(
      app.sent.every((item) => ["joinRequest", "preview", "admission"].includes(item.input.kind)),
    ).toBe(true)
    expect(app.started).toEqual([])
  })

  it("requires the same eligible session to see and approve the exact digest", async () => {
    const app = setup()
    await app.begin()
    const node = app.nodes.get(1)!
    const [request] = node.admissions("direct-1")
    await expect(
      node.approve("owner-1", { tx, digest: request!.digest, allow: true }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    expect(() => node.admissions("via-device")).toThrow("cannot approve")
    expect(() => node.admissions("incoming-runner")).toThrow("cannot approve")
    app.revoked.add("direct-1")
    await expect(
      node.approve("direct-1", { tx, digest: request!.digest, allow: true }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(app.nodes.get(4)!.joinPool("owner-4", tx)).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
    expect(app.started).toEqual([])
  })

  it("waits for both independent approvals and consumes authorization only under the exact sponsor vote", async () => {
    const app = setup()
    await app.begin()
    const sponsor = app.nodes.get(1)!
    const [display] = sponsor.admissions("owner-1")
    await sponsor.approve("owner-1", { tx, digest: display!.digest, allow: true })
    await app.drain()
    expect(app.started).toEqual([])
    expect(sponsor.canStage(runner(4), tx)).toBe(false)
    expect(() => sponsor.consume(tx, display!.digest, app.plan())).toThrow("preview changed")
    const joining = app.nodes.get(4)!
    joining.joinPlan("owner-4", runner(1))
    await joining.joinPool("owner-4", tx)
    await app.drain()
    expect(app.started).toHaveLength(1)
    expect(sponsor.canStage(runner(4), tx)).toBe(true)
    expect(joining.canStage(runner(1), tx)).toBe(true)
    expect(joining.canStage(runner(2), tx)).toBe(false)
    expect(sponsor.canStage(runner(4), id(91))).toBe(false)
    expect(() => joining.verifyVote(tx, display!.digest, app.plan())).not.toThrow()
    expect(() => sponsor.consume(tx, display!.digest, app.plan())).not.toThrow()
    expect(() => sponsor.consume(tx, display!.digest, app.plan())).not.toThrow()
    expect(() => sponsor.consume(tx, key(55), app.plan())).toThrow("preview changed")
    await sponsor.approve("owner-1", { tx, digest: display!.digest, allow: true })
    await app.drain()
    expect(app.started).toHaveLength(1)
  })

  it("invalidates an owner preview when the affected local key set changes", async () => {
    const app = setup()
    await app.begin()
    const joining = app.nodes.get(4)!
    joining.joinPlan("owner-4", runner(1))
    app.changeLocal({ fingerprint: "a-key-was-added" })
    await expect(joining.joinPool("owner-4", tx)).rejects.toMatchObject({ code: "CONFLICT" })
    expect(app.started).toEqual([])
  })
})

describe("H1 fixed-tree admission routing", () => {
  it("caps destination displays at 64 while acknowledging exact replays at capacity", async () => {
    const app = setup()
    await app.begin()
    const preview = app.sent.find((item) => item.input.kind === "preview")!.input
    if (preview.kind !== "preview") throw new Error("Missing preview")
    const node = app.nodes.get(2)!
    const requests = Array.from({ length: 63 }, (_, index): AdmissionInput => ({
      kind: "admission",
      to: runner(2),
      request: { ...preview.request, tx: id(1000 + index) },
    }))
    const answers = await Promise.all(requests.map((request) => node.receive(runner(1), request)))
    expect(answers.every((answer) => answer.result === "kept")).toBe(true)
    expect(node.admissions("owner-2")).toHaveLength(64)
    await expect(
      node.receive(runner(1), {
        kind: "admission",
        to: runner(2),
        request: { ...preview.request, tx: id(2000) },
      }),
    ).resolves.toEqual({ result: "full" })
    await expect(node.receive(runner(1), requests[0]!)).resolves.toEqual({ result: "kept" })
    expect(node.admissions("owner-2")).toHaveLength(64)
  })

  it("reserves the same 64 places for queued builds and transfers a reservation to the finished display", async () => {
    const app = setup()
    const queue: (() => Promise<void>)[] = []
    const peers = new Map<string, AdmissionPeer>()
    const inputs: Extract<AdmissionInput, { kind: "joinRequest" }>[] = []
    for (let index = 0; index < 64; index++) {
      const value = 100 + index
      const singleton = snapshotOf({
        head: null,
        version: id(3000 + value),
        members: [{ ...member(value), member: id(3000 + value), hostKey: null }],
        edges: [],
        drops: 0,
        dropHash: dropHash([]),
      })
      const input: Extract<AdmissionInput, { kind: "joinRequest" }> = {
        kind: "joinRequest",
        edge: id(2000 + value),
        issuer: runner(value),
        redeemer: runner(1),
        joining: { id: runner(value), name: member(value).name },
        member: id(4000 + value),
        hostKey: key(5000 + value),
        version: singleton.roster.version,
        before: singleton.hash,
      }
      inputs.push(input)
      peers.set(runner(value), {
        runnerId: runner(value),
        edge: input.edge,
        issuer: input.issuer,
        redeemer: input.redeemer,
        revision: 52,
        active: true,
        securePair: true,
        verifiedWss: true,
        greeted: true,
      })
    }
    const options = app.options(1)
    const node = new PoolAdmissions({
      ...options,
      peer: (value) => peers.get(value) ?? options.peer(value),
      enqueue: (work) => queue.push(work),
      send: async () => ({ result: "kept" }),
      propose: async (_peer, input) => {
        const value = Number(input.joining.id.slice(-12))
        const singleton = snapshotOf({
          head: null,
          version: input.version,
          members: [{ ...member(value), member: input.version, hostKey: null }],
          edges: [],
          drops: 0,
          dropHash: dropHash([]),
        })
        const plan = joinPool({
          destination,
          joining: singleton,
          edge: { a: runner(1), b: input.joining.id, edge: input.edge },
          issuer: input.issuer,
          redeemer: input.redeemer,
          candidate: { ...member(value), member: input.member, hostKey: input.hostKey },
          version: id(9000 + value),
        })
        return { tx: id(8000 + value), plan }
      },
    })
    await expect(
      node.receive(runner(2), {
        kind: "admission",
        to: runner(1),
        request: {
          tx: id(7000),
          digest: key(7000),
          sponsor: runner(2),
          edge: id(24),
          issuer: runner(4),
          redeemer: runner(2),
          joining: { id: runner(4), name: "machine-4" },
          member: fresh.member,
          slot: destination.roster.head!.slot,
          version: destination.roster.version,
          roster: [1, 2, 3, 4].map((value) => ({ id: runner(value), name: `machine-${value}` })),
        },
      }),
    ).resolves.toEqual({ result: "kept" })
    const answers = await Promise.all(
      inputs.slice(0, 63).map((input) => node.receive(input.joining.id, input)),
    )
    expect(answers.every((answer) => answer.result === "kept")).toBe(true)
    expect(queue).toHaveLength(63)
    const overflow = inputs[63]!
    await expect(node.receive(overflow.joining.id, overflow)).resolves.toEqual({ result: "full" })
    await expect(node.receive(inputs[0]!.joining.id, inputs[0]!)).resolves.toEqual({
      result: "kept",
    })
    expect(queue).toHaveLength(63)
    await queue.shift()!()
    expect(node.admissions("owner-1")).toHaveLength(2)
    await expect(node.receive(overflow.joining.id, overflow)).resolves.toEqual({ result: "full" })
    node.invalidate()
    await expect(node.receive(overflow.joining.id, overflow)).resolves.toEqual({ result: "kept" })
  })

  it("forwards a direct member's attestation up the existing tree and acknowledges only the exact first decision", async () => {
    const app = setup()
    await app.begin()
    const node = app.nodes.get(3)!
    const [display] = node.admissions("direct-3")
    await node.approve("direct-3", { tx, digest: display!.digest, allow: true })
    const messages = app.sent.filter((item) => item.input.kind === "admissionDecision")
    expect(messages.map((item) => [item.from, item.to])).toEqual([
      [runner(3), runner(2)],
      [runner(2), runner(1)],
    ])
    expect(messages.every((item) => ![item.from, item.to].includes(runner(4)))).toBe(true)
    await node.approve("direct-3", { tx, digest: display!.digest, allow: true })
    await expect(
      node.approve("direct-3", { tx, digest: display!.digest, allow: false }),
    ).rejects.toMatchObject({ code: "CONFLICT" })
    expect(app.started).toEqual([])
  })

  it("rejects a forged previous hop or voter and never routes an approval through the proposed edge", async () => {
    const app = setup()
    await app.begin()
    const [display] = app.nodes.get(1)!.admissions("owner-1")
    const request = app.sent.find((item) => item.input.kind === "preview")!.input
    if (request.kind !== "preview") throw new Error("Missing preview")
    const decision: AdmissionInput = {
      kind: "admissionDecision",
      tx,
      digest: display!.digest,
      sponsor: runner(1),
      edge: id(14),
      member: fresh.member,
      slot: display!.slot,
      version: destination.roster.version,
      by: runner(3),
      allow: true,
    }
    await expect(app.nodes.get(1)!.receive(runner(4), decision)).rejects.toMatchObject({
      code: "FORBIDDEN",
    })
    await expect(
      app.nodes
        .get(2)!
        .receive(runner(3), { kind: "admission", request: request.request, to: runner(2) }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
    await expect(
      app.nodes.get(1)!.receive(runner(2), { ...decision, by: runner(1) }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" })
  })

  it("withdraws a denied admission down the tree and replays the same denial acknowledgement", async () => {
    const app = setup()
    await app.begin()
    const node = app.nodes.get(3)!
    const [display] = node.admissions("direct-3")
    const decision = { tx, digest: display!.digest, allow: false }
    await node.approve("direct-3", decision)
    await app.drain()
    expect(app.nodes.get(1)!.admissions("owner-1")).toEqual([])
    expect(app.nodes.get(2)!.admissions("owner-2")).toEqual([])
    expect(node.admissions("direct-3")).toEqual([])
    const sent = app.sent.find(
      (item) => item.from === runner(2) && item.input.kind === "admissionDecision",
    )!
    if (sent.input.kind !== "admissionDecision") throw new Error("Missing decision")
    await expect(app.nodes.get(1)!.receive(runner(2), sent.input)).resolves.toEqual({
      result: "kept",
    })
    expect(app.started).toEqual([])
    expect(app.errors).toEqual([])
  })

  it("preserves unchanged requests, clears changed or lost fixed routes and notifies redisplay", async () => {
    const app = setup()
    await app.begin()
    const middle = app.nodes.get(2)!
    const first = middle.admissions("owner-2")
    middle.reconcile()
    expect(middle.admissions("owner-2")).toEqual(first)
    app.peers.get(2)!.delete(runner(3))
    middle.reconcile()
    expect(middle.admissions("owner-2")).toEqual([])
    expect(app.changes.get(2)).toBeGreaterThan(1)
    app.current.set(1, snapshotOf({ ...destination.roster, version: id(60) }))
    app.nodes.get(1)!.reconcile()
    expect(app.nodes.get(1)!.admissions("owner-1")).toEqual([])
  })

  it("does not revive a sponsor's old transaction after restart or on a bridge replay", async () => {
    const app = setup()
    await app.begin()
    const restarted = new PoolAdmissions(app.options(1))
    const request = app.sent.find((item) => item.input.kind === "preview")!.input
    if (request.kind !== "preview") throw new Error("Missing preview")
    await expect(
      restarted.receive(runner(2), { kind: "admission", request: request.request, to: runner(1) }),
    ).resolves.toEqual({ result: "stale" })
    await expect(
      restarted.receive(runner(4), {
        kind: "joinConsent",
        tx,
        digest: request.request.digest,
        edge: id(14),
        member: fresh.member,
        allow: true,
      }),
    ).resolves.toEqual({ result: "stale" })
    expect(restarted.admissions("owner-1")).toEqual([])
    expect(app.started).toEqual([])
  })
})

describe("H1 credential and pre-vote fences", () => {
  it("rechecks the exact local approving and confirming sessions before staging or a sponsor vote", async () => {
    const app = setup()
    await app.begin()
    const sponsor = app.nodes.get(1)!
    const joining = app.nodes.get(4)!
    const [display] = sponsor.admissions("direct-1")
    await sponsor.approve("direct-1", { tx, digest: display!.digest, allow: true })
    joining.joinPlan("owner-4", runner(1))
    await joining.joinPool("owner-4", tx)
    app.revoked.add("direct-1")
    expect(sponsor.canStage(runner(4), tx)).toBe(false)
    expect(() => sponsor.consume(tx, display!.digest, app.plan())).toThrow("preview changed")
    app.revoked.add("owner-4")
    expect(joining.canStage(runner(1), tx)).toBe(false)
    await app.drain()
    expect(app.started).toEqual([])
  })

  it("rejects plaintext, old pairings, incomplete greetings, downgrades and re-paired credentials", async () => {
    for (const update of [
      { verifiedWss: false },
      { securePair: false },
      { greeted: false },
      { active: false },
      { revision: 51 },
    ]) {
      const app = setup()
      const peer = app.peers.get(4)!.get(runner(1))!
      app.peers.get(4)!.set(runner(1), { ...peer, ...update })
      expect(() => app.nodes.get(4)!.begin(runner(1))).toThrow()
      expect(app.sent).toEqual([])
    }
    const app = setup()
    await app.begin()
    const joining = app.nodes.get(4)!
    joining.joinPlan("owner-4", runner(1))
    app.peers.get(4)!.set(runner(1), { ...app.peers.get(4)!.get(runner(1))!, edge: id(99) })
    await expect(joining.joinPool("owner-4", tx)).rejects.toMatchObject({ code: "CONFLICT" })
  })

  it("compares the exact candidate, both inputs, output and digest before accepting a vote", async () => {
    const app = setup()
    await app.begin()
    const joining = app.nodes.get(4)!
    const [display] = app.nodes.get(1)!.admissions("owner-1")
    expect(() => joining.verifyVote(tx, display!.digest, app.plan())).toThrow("preview changed")
    joining.joinPlan("owner-4", runner(1))
    await joining.joinPool("owner-4", tx)
    expect(() => joining.verifyVote(tx, display!.digest, app.plan())).not.toThrow()
    expect(() => joining.verifyVote(tx, key(55), app.plan())).toThrow("preview changed")
    const changed = structuredClone(app.plan())
    changed.after[0]!.roster.members.at(-1)!.hostKey = key(200)
    expect(() => joining.verifyVote(tx, display!.digest, changed)).toThrow()
    app.changeLocal({ candidate: { ...fresh, hostKey: key(201) } })
    expect(() => joining.verifyVote(tx, display!.digest, app.plan())).toThrow("preview changed")
  })
})

const surrenderSetup = (single = false, issuer = 1) => {
  const app = setup()
  const base = snapshotOf({
    ...destination.roster,
    members: (single ? destination.roster.members.slice(0, 1) : destination.roster.members).map(
      (entry) => ({ ...entry, revision: 53 }),
    ),
    edges: single ? [] : destination.roster.edges,
  })
  const drops = [10, 11].map((value) => ({
    slot: "b".repeat(26),
    member: id(value),
    runnerId: runner(value),
    hostKey: key(value),
  }))
  const losing = snapshotOf(
    {
      head: { slot: "b".repeat(26), born: 2, founder: runner(4) },
      version: id(4),
      members: [{ ...member(4), revision: 52 }],
      edges: [],
      drops: drops.length,
      dropHash: dropHash(drops),
    },
    drops,
  )
  app.current.set(1, base)
  app.current.set(2, base)
  app.current.set(3, base)
  app.current.set(4, losing)
  app.changeLocal({
    snapshot: losing,
    candidate: { ...fresh, name: "current-name", revision: 53 },
    phones: 2,
    fingerprint: "two-old-phones",
  })
  for (const peers of app.peers.values())
    for (const [peerId, peer] of peers)
      peers.set(peerId, {
        ...peer,
        revision: 53,
        ...(peer.edge === id(14) && {
          issuer: runner(issuer),
          redeemer: runner(issuer === 1 ? 4 : 1),
        }),
      })
  const controls: {
    intercept?: (
      from: number,
      to: string,
      input: AdmissionSend,
      deliver: () => Promise<LinkTunnelAnswer>,
    ) => Promise<LinkTunnelAnswer>
    role53: boolean
    capable: boolean
    resolve?: (plan: PoolPlan) => PoolPlan
  } = { role53: true, capable: true }
  let actual: PoolPlan | undefined
  let attempt = 0
  for (const value of [1, 4]) {
    const options = app.options(value)
    app.nodes.set(
      value,
      new PoolAdmissions({
        ...options,
        authorized: (session, role) =>
          (role !== "surrender" || controls.role53) && options.authorized(session, role),
        capable: (snapshot) => snapshot.hash === app.current.get(value)!.hash && controls.capable,
        propose: async (peer, request) => {
          expect(request.surrender).toBe(true)
          const synthetic = snapshotOf({
            ...unconfigured.roster,
            members: [
              { ...unconfigured.roster.members[0]!, name: request.joining.name, revision: 53 },
            ],
          })
          const plan = joinPool({
            destination: base,
            joining: synthetic,
            edge: { a: runner(1), b: runner(4), edge: peer.edge },
            issuer: peer.issuer,
            redeemer: peer.redeemer,
            candidate: { ...fresh, name: request.joining.name, revision: 53 },
            version: id(51 + attempt),
          })
          plan.proposal.before = [base.hash, request.before].toSorted()
          return { tx: id(90 + attempt++), plan }
        },
        resolve: (peer, request, preview, joining) => {
          actual = joinPool({
            destination: base,
            joining,
            edge: { a: runner(1), b: runner(4), edge: peer.edge },
            issuer: peer.issuer,
            redeemer: peer.redeemer,
            candidate: { ...fresh, name: request.joining.name, revision: 53 },
            version: preview.after[0]!.roster.version,
          })
          return controls.resolve?.(actual) ?? actual
        },
        send: (to, input) =>
          controls.intercept
            ? controls.intercept(value, to, input, () => options.send(to, input))
            : options.send(to, input),
      }),
    )
  }
  const joining = app.nodes.get(4)!
  const sponsor = app.nodes.get(1)!
  const confirm = async () => {
    joining.joinPlan("owner-4", runner(1))
    await joining.joinPool("owner-4", tx)
  }
  const approve = async () => {
    const [request] = sponsor.admissions("direct-1")
    await sponsor.approve("direct-1", { tx: request!.tx, digest: request!.digest, allow: true })
  }
  return {
    ...app,
    base,
    losing,
    joining,
    sponsor,
    controls,
    confirm,
    approve,
    actual: () => actual!,
    pages: () =>
      app.sent.filter((item) => item.input.kind === "offer" || item.input.kind === "drop"),
    dispose: () => {
      for (const node of app.nodes.values()) node.dispose()
    },
  }
}

describe("configured singleton admission consent", () => {
  it("keeps the input opaque until both confirmations, then verifies every page before starting", async ({
    resources,
  }) => {
    const app = surrenderSetup()
    resources.defer(app.dispose)
    await app.begin()
    expect(app.pages()).toEqual([])
    const preview = app.sent.find((item) => item.input.kind === "preview")!.input
    expect(JSON.stringify(preview)).not.toContain(app.losing.roster.members[0]!.hostKey)
    expect(JSON.stringify(preview)).not.toContain(app.losing.drops[0]!.member)
    await app.confirm()
    await app.drain()
    expect(app.pages()).toEqual([])
    expect(app.joining.canStage(runner(1), tx)).toBe(false)
    expect(app.sponsor.canStage(runner(4), tx)).toBe(false)
    await app.approve()
    await app.drain()
    expect(app.errors).toEqual([])
    expect(app.pages().map((item) => item.input.kind)).toEqual(["offer", "drop", "drop"])
    expect(app.started).toHaveLength(1)
    expect(app.sponsor.canStage(runner(4), tx)).toBe(true)
    expect(app.joining.canStage(runner(1), tx)).toBe(true)
    const plan = app.actual()
    const claimed = proposalDigest(tx, runner(1), plan.proposal)
    app.joining.verifyVote(tx, claimed, plan)
    app.sponsor.consume(tx, claimed, plan)
    expect(plan.before).toContainEqual(app.losing)
    expect(app.current.get(1)).toEqual(app.base)
    expect(app.current.get(4)).toEqual(app.losing)
  })

  it("does not request the input when only the destination has approved", async ({ resources }) => {
    const app = surrenderSetup()
    resources.defer(app.dispose)
    await app.begin()
    await app.approve()
    await app.drain()
    expect(app.sent.some((item) => item.input.kind === "surrender")).toBe(false)
    expect(app.pages()).toEqual([])
    expect(app.started).toEqual([])
    await app.confirm()
    await app.drain()
    expect(app.started).toHaveLength(1)
  })

  it("retries a lost final page identically and clears its timer on complete verification", async ({
    resources,
  }) => {
    vi.useFakeTimers()
    resources.defer(() => {
      vi.useRealTimers()
    })
    const app = surrenderSetup()
    resources.defer(app.dispose)
    let missing = true
    const attempts: AdmissionSend[] = []
    app.controls.intercept = async (_from, _to, input, deliver) => {
      if (input.kind === "offer" || input.kind === "drop") attempts.push(structuredClone(input))
      if (missing && input.kind === "drop" && input.member === app.losing.drops.at(-1)!.member)
        return { result: "kept" }
      return deliver()
    }
    await app.begin()
    await app.confirm()
    await app.approve()
    await app.drain()
    expect(app.started).toEqual([])
    expect(app.sponsor.canStage(runner(4), tx)).toBe(false)
    const premature = joinPool({
      destination: app.base,
      joining: app.losing,
      edge: { a: runner(1), b: runner(4), edge: id(14) },
      issuer: runner(1),
      redeemer: runner(4),
      candidate: { ...fresh, revision: 53 },
      version: id(51),
    })
    expect(() =>
      app.sponsor.verifyVote(tx, proposalDigest(tx, runner(1), premature.proposal), premature),
    ).toThrow("preview changed")
    missing = false
    await vi.advanceTimersByTimeAsync(1000)
    await app.drain()
    expect(app.errors).toEqual([])
    expect(app.started).toHaveLength(1)
    expect(attempts.slice(3)).toEqual(attempts.slice(0, 3))
    expect(vi.getTimerCount()).toBe(0)
  })

  it("retries a transport-pending surrender request without withdrawing consent", async ({
    resources,
  }) => {
    vi.useFakeTimers()
    resources.defer(() => {
      vi.useRealTimers()
    })
    const app = surrenderSetup()
    resources.defer(app.dispose)
    let missing = true
    app.controls.intercept = async (_from, _to, input, deliver) => {
      if (missing && input.kind === "surrender") return { result: "pending" }
      return deliver()
    }
    await app.begin()
    await app.confirm()
    await app.approve()
    await app.drain()
    expect(app.started).toEqual([])
    expect(app.sponsor.view(true, () => "machine", app.base).admissions[0]!.phase).toBe("waiting")
    missing = false
    await vi.advanceTimersByTimeAsync(1000)
    await app.drain()
    expect(app.started).toHaveLength(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it("acknowledges exact surrender retries while one ordered response is still sending", async ({
    resources,
  }) => {
    vi.useFakeTimers()
    resources.defer(() => {
      vi.useRealTimers()
    })
    const app = surrenderSetup()
    resources.defer(app.dispose)
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let entered!: () => void
    const sending = new Promise<void>((resolve) => {
      entered = resolve
    })
    let offers = 0
    app.controls.intercept = async (from, _to, input, deliver) => {
      if (from === 4 && input.kind === "offer") {
        offers++
        entered()
        await held
      }
      return deliver()
    }
    await app.begin()
    await app.confirm()
    await app.approve()
    const response = app.drain()
    resources.defer(async () => {
      release()
      await response
    })
    await sending
    await vi.advanceTimersByTimeAsync(1_000)
    await app.drain()
    expect(offers).toBe(1)
    release()
    await response
    expect(app.started).toHaveLength(1)
    expect(offers).toBe(1)
    expect(app.pages().map((page) => page.input.kind)).toEqual(["offer", "drop", "drop"])
  })

  it("can finish after the surrender request acknowledgement is lost", async ({ resources }) => {
    const app = surrenderSetup()
    resources.defer(app.dispose)
    let lose = true
    app.controls.intercept = async (_from, _to, input, deliver) => {
      const answer = await deliver()
      if (lose && input.kind === "surrender") {
        lose = false
        throw new Error("lost surrender reply")
      }
      return answer
    }
    await app.begin()
    await app.confirm()
    await app.approve()
    await app.drain()
    expect(app.errors).toHaveLength(1)
    expect(app.started).toHaveLength(1)
    app.sponsor.reconcile()
    await app.drain()
    expect(app.started).toHaveLength(1)
  })

  it("does not leak pages when a confirming session or affected phone set changes", async ({
    resources,
  }) => {
    await Promise.all(
      ["session", "phones", "credential", "revision", "path"].map(async (change) => {
        const app = surrenderSetup()
        resources.defer(app.dispose)
        await app.begin()
        await app.confirm()
        if (change === "session") app.revoked.add("owner-4")
        if (change === "phones") app.changeLocal({ fingerprint: "changed-phone-set" })
        if (change === "credential") {
          const peer = app.peers.get(4)!.get(runner(1))!
          app.peers.get(4)!.set(runner(1), { ...peer, edge: id(99) })
        }
        if (change === "revision") {
          const peer = app.peers.get(4)!.get(runner(1))!
          app.peers.get(4)!.set(runner(1), { ...peer, revision: 52 })
        }
        if (change === "path") app.controls.capable = false
        if (change !== "path") await app.approve()
        else app.sponsor.reconcile()
        await app.drain()
        expect(app.pages()).toEqual([])
        expect(app.started).toEqual([])
        expect(app.joining.canStage(runner(1), tx)).toBe(false)
      }),
    )
  })

  it("never creates a speculative outgoing request on the issuer of two singleton slots", async ({
    resources,
  }) => {
    const app = surrenderSetup(true)
    resources.defer(app.dispose)
    const issuer = () => app.sponsor.joinPlan("owner-1", runner(4))
    expect(issuer).toThrow("Checking which computer")
    await app.drain()
    expect(issuer).toThrow("Confirm joining on the other computer")
    await app.drain()
    expect(app.sponsor.view(true, () => "joining", app.base).requests).toEqual([])
    expect(app.joining.view(true, () => "issuer", app.losing).requests).toMatchObject([
      { phase: "review" },
    ])
    expect(
      app.sent.some((item) => item.from === runner(1) && item.input.kind === "joinRequest"),
    ).toBe(false)
    expect(app.errors).toEqual([])
  })

  it("refuses even a matching surrender request before the joining owner confirms", async ({
    resources,
  }) => {
    const app = surrenderSetup()
    resources.defer(app.dispose)
    await app.begin()
    const preview = app.sent.find(({ input }) => input.kind === "preview")!.input
    if (preview.kind !== "preview") throw new Error("Missing preview")
    const { digest, edge, member: candidate } = preview.request
    expect(
      await app.joining.receive(runner(1), {
        kind: "surrender",
        tx,
        digest,
        edge,
        member: candidate,
      }),
    ).toEqual({ result: "stale" })
    await app.drain()
    expect(app.pages()).toEqual([])
    expect(app.errors).toEqual([])
    expect(app.joining.canStage(runner(1), tx)).toBe(false)
  })

  it("keeps a delivered confirmation visible across a lost reply and explains why it cannot be cancelled", async ({
    resources,
  }) => {
    vi.useFakeTimers()
    resources.defer(() => {
      vi.useRealTimers()
    })
    const app = surrenderSetup()
    resources.defer(app.dispose)
    let lose = true
    app.controls.intercept = async (_from, _to, input, deliver) => {
      const answer = await deliver()
      if (input.kind === "joinConsent" && lose) {
        lose = false
        return { result: "pending" }
      }
      return answer
    }
    await app.begin()
    await app.confirm()
    const phase = () => app.joining.view(true, () => "issuer", app.losing).requests[0]?.phase
    expect(phase()).toBe("confirming")
    await expect(app.joining.joinPool("owner-4", tx, false)).rejects.toThrow(
      "Confirmation was already sent",
    )
    expect(phase()).toBe("confirming")
    await vi.advanceTimersByTimeAsync(1_000)
    await app.drain()
    expect(phase()).toBe("waiting")
    const consent = app.sent.filter((item) => item.input.kind === "joinConsent")
    expect(consent).toHaveLength(2)
    expect(consent[1]).toEqual(consent[0])
    await app.approve()
    await app.drain()
    expect(app.started).toHaveLength(1)
    expect(app.errors).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it("waits for a neighbour's fresh announcement without withdrawing either confirmation", async ({
    resources,
  }) => {
    vi.useFakeTimers()
    resources.defer(() => {
      vi.useRealTimers()
    })
    const app = surrenderSetup()
    resources.defer(app.dispose)
    await app.begin()
    await app.confirm()
    const capable = app.controls.capable
    app.controls.capable = false
    app.sponsor.reconcile()
    await app.approve()
    await app.drain()
    expect(app.sponsor.view(true, () => "joining", app.base).admissions).toMatchObject([
      { phase: "waiting" },
    ])
    expect(app.pages()).toEqual([])
    expect(app.started).toEqual([])
    app.controls.capable = capable
    await vi.advanceTimersByTimeAsync(1_000)
    await app.drain()
    expect(app.started).toHaveLength(1)
    expect(app.errors).toEqual([])
  })

  it("requires a revision-53 owner and preserves eligible direct destination devices", async ({
    resources,
  }) => {
    const app = surrenderSetup()
    resources.defer(app.dispose)
    await app.begin()
    app.controls.role53 = false
    expect(() => app.joining.joinPlan("owner-4", runner(1))).toThrow()
    await expect(app.joining.joinPool("owner-4", tx)).rejects.toMatchObject({ code: "FORBIDDEN" })
    await app.approve()
    await app.drain()
    expect(app.pages()).toEqual([])
    expect(app.started).toEqual([])
  })

  it("allows a configured issuer to request its own join into a larger pool without reversing it", async ({
    resources,
  }) => {
    const app = surrenderSetup(false, 4)
    resources.defer(app.dispose)
    expect(() => app.joining.joinPlan("owner-4", runner(1))).toThrow("Checking which computer")
    expect(app.joining.view(true, () => "sponsor", app.losing).requests).toEqual([])
    await app.drain()
    expect(app.joining.joinPlan("owner-4", runner(1)).roster.map((ref) => ref.id)).toEqual([
      runner(1),
      runner(2),
      runner(3),
    ])
    await app.joining.joinPool("owner-4", tx)
    await app.approve()
    await app.drain()
    expect(app.errors).toEqual([])
    expect(app.started).toHaveLength(1)
    expect(app.actual().after[0]!.roster.head).toEqual(app.base.roster.head)
  })

  it("lets a multi-member destination redeemer invite the singleton issuer without confirming for it", async ({
    resources,
  }) => {
    const app = surrenderSetup(false, 4)
    resources.defer(app.dispose)
    expect(() => app.sponsor.joinPlan("owner-1", runner(4))).toThrow()
    await app.drain()
    expect(app.pages()).toEqual([])
    expect(app.started).toEqual([])
    expect(app.joining.joinPlan("owner-4", runner(1)).roster.map((ref) => ref.id)).toEqual([
      runner(1),
      runner(2),
      runner(3),
    ])
    await app.joining.joinPool("owner-4", tx)
    await app.approve()
    await app.drain()
    expect(app.errors).toEqual([])
    expect(app.started).toHaveLength(1)
    expect(app.actual().after[0]!.roster.head).toEqual(app.base.roster.head)
  })

  it("only lets the redeemer surrender between two configured singletons", async ({
    resources,
  }) => {
    const allowed = surrenderSetup(true)
    resources.defer(allowed.dispose)
    await allowed.begin()
    await allowed.confirm()
    await allowed.approve()
    await allowed.drain()
    expect(allowed.errors).toEqual([])
    expect(allowed.started).toHaveLength(1)
    const refused = surrenderSetup(true, 4)
    resources.defer(refused.dispose)
    refused.joining.begin(runner(1))
    await refused.drain()
    expect(refused.started).toEqual([])
    expect(refused.sponsor.admissions("owner-1")).toEqual([])
    expect(refused.pages()).toEqual([])
  })

  it("rejects unsolicited input before consent without poisoning the later authorized exchange", async ({
    resources,
  }) => {
    const app = surrenderSetup()
    resources.defer(app.dispose)
    await app.begin()
    expect(
      app.sponsor.surrenderPage(runner(4), {
        kind: "offer",
        tx,
        roster: app.losing.roster,
        surrender: true,
      }),
    ).toEqual({ result: "conflict" })
    expect(app.sponsor.canStage(runner(4), tx)).toBe(false)
    await app.confirm()
    await app.approve()
    await app.drain()
    expect(app.errors).toEqual([])
    expect(app.started).toHaveLength(1)
  })

  it("revalidates the confirming session between the offer and each exclusion page", async ({
    resources,
  }) => {
    const app = surrenderSetup()
    resources.defer(app.dispose)
    app.controls.intercept = async (from, _to, input, deliver) => {
      const answer = await deliver()
      if (from === 4 && input.kind === "offer") app.revoked.add("owner-4")
      return answer
    }
    await app.begin()
    await app.confirm()
    await app.approve()
    await app.drain()
    expect(app.pages().map((page) => page.input.kind)).toEqual(["offer"])
    expect(app.started).toEqual([])
    expect(app.joining.canStage(runner(1), tx)).toBe(false)
  })

  it("rejects a resolved plan that changes the frozen result or delivery tree", async ({
    resources,
  }) => {
    const app = surrenderSetup()
    resources.defer(app.dispose)
    app.controls.resolve = (plan) => ({ ...plan, tree: plan.tree.slice(1) })
    await app.begin()
    await app.confirm()
    await app.approve()
    await app.drain()
    expect(app.started).toEqual([])
    expect(app.sponsor.canStage(runner(4), tx)).toBe(false)
    expect(app.sponsor.view(true, () => "machine", app.base).admissions[0]!.phase).toBe("withdrawn")
  })

  it("keeps malformed foreign pages isolated and cannot vote from an unresolved preview", async ({
    resources,
  }) => {
    const app = surrenderSetup()
    resources.defer(app.dispose)
    app.controls.intercept = async (_from, _to, input, deliver) => {
      if (input.kind === "drop")
        return app.sponsor.surrenderPage(runner(4), { ...input, hostKey: key(999) })!
      return deliver()
    }
    await app.begin()
    await app.confirm()
    await app.approve()
    await app.drain()
    expect(app.started).toEqual([])
    expect(app.sponsor.canStage(runner(4), tx)).toBe(false)
    expect(app.current.get(1)).toEqual(app.base)
    expect(app.current.get(4)).toEqual(app.losing)
    expect(app.sponsor.view(true, () => "machine", app.base).admissions[0]!.phase).toBe("withdrawn")
    app.joining.begin(runner(1))
    await app.drain()
    expect(app.joining.joinPlan("owner-4", runner(1)).tx).toBe(id(91))
    await expect(app.joining.joinPool("owner-4", tx)).rejects.toMatchObject({ code: "CONFLICT" })
  })
})
