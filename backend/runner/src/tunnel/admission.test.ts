import type { PoolMember } from "@novadeck/protocol"

import { describe, expect, it } from "../test.js"
import {
  PoolAdmissions,
  type AdmissionInput,
  type AdmissionOptions,
  type AdmissionPeer,
  type JoinCandidate,
} from "./admission.js"
import { dropHash, joinPool, snapshotOf, type PoolPlan, type PoolSnapshot } from "./graph.js"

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
  const sent: { from: string; to: string; input: AdmissionInput }[] = []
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
      return nodes.get(target)!.receive(runner(value), input)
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

  it("keeps a failed confirmation in review and changes to waiting only on the sponsor's acknowledgement", async () => {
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
    await expect(joining.joinPool("owner-4", tx)).rejects.toThrow("Reply lost")
    expect(joining.view(true, () => "sponsor", unconfigured).requests[0]!.phase).toBe("review")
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
    expect(joining.view(true, () => "sponsor", unconfigured).requests[0]!.phase).toBe("review")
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
