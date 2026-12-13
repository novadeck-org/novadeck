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
  let local: JoinCandidate = {
    snapshot: unconfigured,
    candidate: fresh,
    phones: 0,
    fingerprint: "no-local-keys",
  }
  let plan: PoolPlan | undefined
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
    current: () => current.get(value)!,
    peer: (peerId) => peers.get(value)!.get(peerId),
    authorized: (session, role) =>
      !revoked.has(session) &&
      (session === `owner-${value}` || (role === "destination" && session === `direct-${value}`)),
    candidate: () => local,
    propose: async (_peer, request) => {
      expect(request.before).toBe(unconfigured.hash)
      plan = joinPool({
        destination: current.get(1)!,
        joining: unconfigured,
        edge: { a: runner(1), b: runner(4), edge: id(14) },
        issuer: runner(4),
        redeemer: runner(1),
        candidate: fresh,
        version: id(51),
      })
      return { tx, plan }
    },
    send: async (to, input) => {
      sent.push({ from: runner(value), to, input: structuredClone(input) })
      const target = [1, 2, 3, 4].find((candidate) => runner(candidate) === to)!
      return nodes.get(target)!.receive(runner(value), input)
    },
    enqueue: (work) => queue.push(work),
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

describe("H1 join previews and local authorization", () => {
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
