import type { PoolHead, PoolMember, PoolRoster } from "@novadeck/protocol"

import { describe, expect, it } from "../test.js"
import {
  checkSnapshot,
  componentOf,
  digest,
  dropHash,
  edgePool,
  joinPool,
  isSurrender,
  PoolGraphError,
  proposalDigest,
  removePool,
  removalTree,
  requireCapability,
  rotatePool,
  routeTree,
  snapshotOf,
  type PoolDrop,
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
const head: PoolHead = { slot: "a".repeat(26), born: 10, founder: runner(1) }
const freshHead: PoolHead = { slot: "b".repeat(26), born: 1, founder: runner(1) }
const candidate = (value: number): PoolMember => ({
  ...member(value),
  member: id(100 + value),
  hostKey: key(100 + value),
})
const edge = (a: number, b: number, value = 500 + a * 100 + b) => ({
  a: runner(a),
  b: runner(b),
  edge: id(value),
})
const snapshot = (
  values: readonly number[],
  links: readonly (readonly [number, number])[],
  options: { head?: PoolHead | null; version?: string; drops?: readonly PoolDrop[] } = {},
): PoolSnapshot => {
  const drops = options.drops ?? []
  const members = values.map(member)
  const edges: PoolRoster["edges"] = links.map(([a, b]) => [
    values.indexOf(a),
    values.indexOf(b),
    edge(a, b).edge,
  ])
  return snapshotOf(
    {
      head: options.head === undefined ? head : options.head,
      version: options.version ?? id(50),
      members,
      edges,
      drops: drops.length,
      dropHash: dropHash(drops),
    },
    drops,
  )
}
const drop = (value: number): PoolDrop => ({
  slot: head.slot,
  member: id(value),
  runnerId: runner(value),
  hostKey: key(value + 8),
})
const rejected = (
  call: () => unknown,
  result: PoolGraphError["result"],
  runners?: readonly string[],
): void => {
  let error: unknown
  try {
    call()
  } catch (caught) {
    error = caught
  }
  expect(error).toBeInstanceOf(PoolGraphError)
  expect(error).toMatchObject({ result, ...(runners && { runners }) })
}

describe("public pool snapshots", () => {
  it("hashes compact UTF-8 JSON and the contract's ordered exclusion triples", () => {
    expect(digest([])).toBe("T1PNoYwrqgwDVLtfmj7L5e0Sq02OEbqHPC8RFhICuUU")
    const drops = [drop(8), drop(7)]
    expect(dropHash(drops)).toBe(
      digest([
        [id(7), runner(7), key(15)],
        [id(8), runner(8), key(16)],
      ]),
    )
    expect(drops.map((entry) => entry.member)).toEqual([id(8), id(7)])
  })

  it("normalizes field order without changing roster order or caller-owned arrays", () => {
    const before = snapshot([1, 2], [[1, 2]])
    const reordered = Object.fromEntries(Object.entries(before.roster).toReversed()) as PoolRoster
    expect(snapshotOf(reordered)).toEqual(before)
    expect(checkSnapshot(before)).toEqual(before)
    rejected(() => checkSnapshot({ ...before, hash: key(44) }), "conflict")
    rejected(
      () => checkSnapshot({ ...before, roster: { ...before.roster, version: id(51) } }),
      "conflict",
    )
  })

  it("requires the complete declared drop set from this slot only", () => {
    const before = snapshot([1], [], { drops: [drop(9), drop(8)] })
    expect(before.drops.map((entry) => entry.member)).toEqual([id(8), id(9)])
    rejected(() => checkSnapshot({ ...before, drops: [drop(8)] }), "conflict")
    rejected(
      () => snapshotOf(before.roster, [drop(8), { ...drop(9), slot: freshHead.slot }]),
      "conflict",
    )
    rejected(() => snapshotOf({ ...before.roster, dropHash: key(44) }, before.drops), "conflict")
    rejected(() => snapshotOf({ ...before.roster, head: null }, before.drops), "conflict")
  })

  it("rejects duplicate or live incarnations, host keys and credentials", () => {
    const before = snapshot([1, 2], [[1, 2]])
    rejected(
      () =>
        snapshotOf({ ...before.roster, edges: [...before.roster.edges, before.roster.edges[0]!] }),
      "conflict",
    )
    rejected(() => snapshot([1], [], { drops: [drop(1)] }), "conflict")
    rejected(() => snapshot([1], [], { drops: [drop(9), drop(9)] }), "conflict")
    rejected(
      () => snapshot([1], [], { drops: [{ ...drop(9), hostKey: member(1).hostKey }] }),
      "conflict",
    )
    expect(
      snapshot([1], [], { drops: [{ ...drop(9), hostKey: null }] }).drops[0]!.hostKey,
    ).toBeNull()
  })

  it("binds a proposal to its exact transaction and coordinator, with canonical field order", () => {
    const base = snapshot([1, 2], [[1, 2]])
    const plan = rotatePool({
      base,
      coordinator: runner(1),
      action: "rotate",
      head: freshHead,
      version: id(51),
      candidates: [candidate(1), candidate(2)],
    })
    const value = proposalDigest(id(90), runner(1), plan.proposal)
    const reversed = Object.fromEntries(
      Object.entries(plan.proposal).toReversed(),
    ) as typeof plan.proposal
    expect(proposalDigest(id(90), runner(1), reversed)).toBe(value)
    expect(proposalDigest(id(91), runner(1), plan.proposal)).not.toBe(value)
    expect(proposalDigest(id(90), runner(2), plan.proposal)).not.toBe(value)
    rejected(() => proposalDigest(id(90), runner(9), plan.proposal), "conflict")
  })
})

describe("fixed pool routes and capability", () => {
  it("chooses shortest paths and the smaller UUID on equal paths, independently of live-edge order", () => {
    const base = snapshot(
      [1, 2, 3, 4],
      [
        [1, 2],
        [1, 3],
        [2, 4],
        [3, 4],
      ],
    )
    const routes = routeTree(
      base.roster,
      runner(1),
      new Set(base.roster.edges.map((entry) => entry[2]).toReversed()),
    )
    expect(routes).toEqual([
      { runnerId: runner(1), parent: null, edge: null },
      { runnerId: runner(2), parent: runner(1), edge: edge(1, 2).edge },
      { runnerId: runner(3), parent: runner(1), edge: edge(1, 3).edge },
      { runnerId: runner(4), parent: runner(2), edge: edge(2, 4).edge },
    ])
    const live = [edge(1, 2).edge, edge(1, 3).edge, edge(3, 4).edge]
    expect(routeTree(base.roster, runner(1), live).at(-1)!.parent).toBe(runner(3))
    expect(base.roster.edges).toHaveLength(4)
  })

  it("never routes through an omitted bridge and waits for every required participant", () => {
    const base = snapshot(
      [1, 2, 3],
      [
        [1, 2],
        [2, 3],
      ],
    )
    expect(componentOf(base.roster, runner(1), [runner(2)])).toEqual([runner(1)])
    rejected(() => routeTree(base.roster, runner(1), [edge(1, 2).edge]), "pending", [runner(3)])
    rejected(() => routeTree(base.roster, runner(1), []), "pending", [runner(2), runner(3)])
  })

  it("keeps a sleeper's proven capability but obeys live downgrades and missing claims", () => {
    const base = snapshot(
      [1, 2, 3],
      [
        [1, 2],
        [2, 3],
      ],
    )
    expect(routeTree(base.roster, runner(1))).toHaveLength(3)
    rejected(() => routeTree(base.roster, runner(1), undefined, { [runner(2)]: 51 }), "outdated", [
      runner(2),
    ])
    rejected(() => routeTree(base.roster, runner(1), undefined, { [runner(2)]: null }), "pending", [
      runner(2),
    ])
    rejected(() => requireCapability([{ ...member(1), revision: null }]), "pending", [runner(1)])
    rejected(() => requireCapability([member(1)], {}, 53), "outdated", [runner(1)])
    expect(() => requireCapability([{ ...member(1), revision: 53 }], {}, 53)).not.toThrow()
  })
})

describe("revision 52 pool joins and edges", () => {
  it("adopts only the unconfigured singleton's fresh candidate and fixes coordination to the sponsor", () => {
    const destination = snapshot([2, 3], [[2, 3]])
    const joining = snapshot([1], [], { head: null, version: id(49) })
    const original = structuredClone([destination, joining])
    const plan = joinPool({
      destination,
      joining,
      edge: edge(1, 2),
      issuer: runner(1),
      redeemer: runner(2),
      candidate: { ...candidate(1), name: "untrusted replacement", revision: 999 },
      version: id(51),
    })
    expect(plan.before.map((input) => input.hash).toSorted()).toEqual(
      [destination.hash, joining.hash].toSorted(),
    )
    expect(plan.after[0]!.roster.members).toEqual([candidate(1), member(2), member(3)])
    expect(plan.after[0]!.roster.head).toEqual(head)
    expect(plan.proposal.join).toEqual({
      edge: edge(1, 2).edge,
      issuer: runner(1),
      redeemer: runner(2),
      joining: runner(1),
      destination: head.slot,
    })
    expect(plan.tree.find((route) => route.parent === null)!.runnerId).toBe(runner(2))
    expect([destination, joining]).toEqual(original)
    const reverse = joinPool({
      destination,
      joining,
      edge: edge(1, 2),
      issuer: runner(2),
      redeemer: runner(1),
      candidate: candidate(1),
      version: id(51),
    })
    expect(reverse.after).toEqual(plan.after)
  })

  it("requires a fresh member and key, a destination, invite direction and a new version", () => {
    const options = {
      destination: snapshot([1], []),
      joining: snapshot([2], [], { head: null, version: id(49) }),
      edge: edge(1, 2),
      issuer: runner(1),
      redeemer: runner(2),
      candidate: candidate(2),
      version: id(51),
    }
    rejected(
      () => joinPool({ ...options, candidate: { ...candidate(2), member: member(2).member } }),
      "conflict",
    )
    rejected(
      () => joinPool({ ...options, candidate: { ...candidate(2), hostKey: member(2).hostKey } }),
      "conflict",
    )
    rejected(
      () => joinPool({ ...options, candidate: { ...candidate(2), hostKey: null } }),
      "conflict",
    )
    rejected(
      () => joinPool({ ...options, destination: snapshot([1], [], { head: null }) }),
      "conflict",
    )
    rejected(() => joinPool({ ...options, redeemer: runner(3) }), "conflict")
    rejected(() => joinPool({ ...options, version: id(50) }), "conflict")
    rejected(() => joinPool({ ...options, liveEdges: [] }), "pending", [runner(2)])
    rejected(() => joinPool({ ...options, revisions: { [runner(1)]: 51 } }), "outdated", [
      runner(1),
    ])
  })

  it("fences configured surrender until revision 53 and refuses two multi-member pools", () => {
    const options = {
      destination: snapshot([1, 2], [[1, 2]]),
      joining: snapshot([3], [], { head: freshHead, version: id(49) }),
      edge: edge(1, 3),
      issuer: runner(1),
      redeemer: runner(3),
      candidate: candidate(3),
      version: id(51),
      revisions: { [runner(3)]: 52 },
    }
    rejected(() => joinPool(options), "outdated", [runner(3)])
    rejected(
      () =>
        joinPool({
          ...options,
          joining: snapshot([3, 4], [[3, 4]], { head: freshHead, version: id(49) }),
        }),
      "merge-required",
    )
  })

  it("enforces the 65-member boundary before producing a join", () => {
    const values = Array.from({ length: 65 }, (_, index) => index + 1)
    const destination = snapshot(
      values,
      values.slice(1).map((value) => [1, value]),
    )
    rejected(
      () =>
        joinPool({
          destination,
          joining: snapshot([66], [], { head: null, version: id(49) }),
          edge: edge(1, 66),
          issuer: runner(1),
          redeemer: runner(66),
          candidate: candidate(66),
          version: id(51),
        }),
      "full",
    )
  })

  it("admits and withdraws a credential without changing member identities", () => {
    const base = snapshot(
      [1, 2, 3],
      [
        [1, 2],
        [2, 3],
      ],
    )
    const added = edgePool({ base, coordinator: runner(1), edge: edge(1, 3), version: id(51) })
    expect(added.after[0]!.roster.members).toEqual(base.roster.members)
    expect(added.after[0]!.roster.edges).toHaveLength(3)
    expect(added.tree.find((route) => route.runnerId === runner(3))!.parent).toBe(runner(2))
    rejected(
      () =>
        edgePool({
          base,
          coordinator: runner(1),
          edge: edge(1, 3),
          version: id(51),
          liveEdges: [edge(1, 2).edge, edge(1, 3).edge],
        }),
      "pending",
      [runner(3)],
    )
    const removed = edgePool({
      base: added.after[0]!,
      coordinator: runner(1),
      edge: edge(1, 3),
      version: id(52),
      remove: true,
    })
    expect(removed.after[0]!.roster.edges).toEqual(base.roster.edges)
    rejected(
      () =>
        edgePool({ base, coordinator: runner(1), edge: edge(1, 2), version: id(51), remove: true }),
      "conflict",
    )
    rejected(
      () => edgePool({ base, coordinator: runner(1), edge: edge(1, 3, 602), version: id(51) }),
      "conflict",
    )
  })
})

describe("pool removals and bridge splits", () => {
  it("routes a survivor's decision around the removed target on the critic's four-machine ring", () => {
    const base = snapshot(
      [1, 2, 3, 4],
      [
        [1, 2],
        [1, 4],
        [2, 3],
        [3, 4],
      ],
    )
    const plan = removePool({ base, coordinator: runner(1), target: runner(2), version: id(51) })
    expect(plan.proposal.action).toBe("remove")
    expect(plan.tree.find((route) => route.runnerId === runner(3))!.parent).toBe(runner(4))
    expect(plan.tree.find((route) => route.runnerId === runner(2))!.parent).toBe(runner(1))
    expect(plan.tree.some((route) => route.parent === runner(2))).toBe(false)
    expect(removalTree(base.roster, runner(1), runner(2))).toEqual(plan.tree)
  })

  it("attaches the departing leaf to its smallest live neighbour and never borrows its route", () => {
    const base = snapshot(
      [1, 2, 3, 4],
      [
        [1, 2],
        [1, 4],
        [2, 3],
        [3, 4],
      ],
    )
    const live = [edge(1, 4).edge, edge(2, 3).edge, edge(3, 4).edge]
    expect(
      removalTree(base.roster, runner(1), runner(2), live).find(
        (route) => route.runnerId === runner(2),
      ),
    ).toEqual({
      runnerId: runner(2),
      parent: runner(3),
      edge: edge(2, 3).edge,
    })
    rejected(
      () =>
        removalTree(base.roster, runner(1), runner(2), [
          edge(1, 2).edge,
          edge(2, 3).edge,
          edge(3, 4).edge,
        ]),
      "pending",
      [runner(3), runner(4)],
    )
    rejected(
      () => removalTree(base.roster, runner(1), runner(2), [edge(1, 4).edge, edge(3, 4).edge]),
      "pending",
      [runner(2)],
    )
    rejected(
      () => removalTree(base.roster, runner(1), runner(2), undefined, { [runner(2)]: 51 }),
      "outdated",
      [runner(2)],
    )
  })

  it("recomputes the second cut after either removal wins on a four-machine ring", () => {
    const base = snapshot(
      [1, 2, 3, 4],
      [
        [1, 2],
        [1, 4],
        [2, 3],
        [3, 4],
      ],
    )
    for (const [first, target, second, nextTarget] of [
      [1, 2, 3, 4],
      [3, 4, 1, 2],
    ] as const) {
      const initial = removePool({
        base,
        coordinator: runner(first),
        target: runner(target),
        version: id(51),
      })
      expect(initial.proposal.action).toBe("remove")
      const retry = removePool({
        base: initial.after[0]!,
        coordinator: runner(second),
        target: runner(nextTarget),
        version: id(52),
        fresh: {
          head: { ...freshHead, founder: runner(second) },
          version: id(53),
          candidates: [candidate(second)],
        },
      })
      expect(retry.proposal.action).toBe("split")
      expect(retry.before[0]!.hash).toBe(initial.after[0]!.hash)
      expect(retry.after).toHaveLength(2)
    }
  })

  it("excludes a non-bridge and keeps survivors' existing slot, keys, edges and drops", () => {
    const base = snapshot(
      [1, 2, 3],
      [
        [1, 2],
        [1, 3],
        [2, 3],
      ],
      { drops: [drop(9)] },
    )
    const plan = removePool({ base, coordinator: runner(1), target: runner(2), version: id(51) })
    expect(plan.proposal.action).toBe("remove")
    expect(plan.participants).toEqual([runner(1), runner(2), runner(3)])
    expect(plan.after[0]!.roster.members).toEqual([member(1), member(3)])
    expect(plan.after[0]!.roster.edges).toEqual([[0, 1, edge(1, 3).edge]])
    expect(plan.after[0]!.drops).toEqual([drop(2), drop(9)])
    expect(plan.drops).toEqual([drop(2)])
    expect(plan.tree).toHaveLength(3)
  })

  it("commits both sides of A removing the bridge S, keeping S and C on the old slot", () => {
    const base = snapshot(
      [1, 2, 3],
      [
        [1, 2],
        [2, 3],
      ],
    )
    const options = {
      base,
      coordinator: runner(1),
      target: runner(2),
      version: id(51),
      fresh: { head: freshHead, version: id(52), candidates: [candidate(1)] },
    }
    const plan = removePool(options)
    expect(plan.proposal.action).toBe("split")
    expect(plan.proposal.after).toHaveLength(2)
    const old = plan.after.find((output) => output.roster.head!.slot === head.slot)!
    const next = plan.after.find((output) => output !== old)!
    expect(old.roster.members).toEqual([member(2), member(3)])
    expect(old.roster.edges).toEqual([[0, 1, edge(2, 3).edge]])
    expect(old.drops).toEqual([drop(1)])
    expect(next.roster.members).toEqual([candidate(1)])
    expect(next.roster.head).toEqual(freshHead)
    expect(next.drops).toEqual([])
    expect(plan.participants).toEqual([runner(1), runner(2), runner(3)])
    expect(plan.tree.at(-1)!.parent).toBe(runner(2))
    rejected(() => removePool({ ...options, liveEdges: [] }), "pending", [runner(2), runner(3)])
    rejected(
      () => removePool({ base, coordinator: runner(1), target: runner(2), version: id(51) }),
      "conflict",
    )
    rejected(
      () => removePool({ ...options, fresh: { ...options.fresh, version: id(51) } }),
      "conflict",
    )
  })

  it("requires current identities and refuses overflow instead of truncating exclusions", () => {
    const base = snapshot([1, 2], [[1, 2]])
    rejected(
      () => removePool({ base, coordinator: runner(1), target: runner(9), version: id(51) }),
      "conflict",
    )
    rejected(
      () => removePool({ base, coordinator: runner(1), target: runner(1), version: id(51) }),
      "conflict",
    )
    rejected(
      () => removePool({ base, coordinator: runner(1), target: runner(2), version: id(50) }),
      "conflict",
    )
    const drops = Array.from({ length: 1024 }, (_, index) => drop(1000 + index))
    const full = snapshot([1, 2], [[1, 2]], { drops })
    rejected(
      () => removePool({ base: full, coordinator: runner(1), target: runner(2), version: id(51) }),
      "full",
    )
  })
})

describe("planned rotation and emergency Forget", () => {
  it("starts a fresh line with fresh keys, preserved internal credentials and zero historical drops", () => {
    const base = snapshot(
      [1, 2, 3],
      [
        [1, 2],
        [2, 3],
      ],
      { drops: [drop(9)] },
    )
    const plan = rotatePool({
      base,
      coordinator: runner(1),
      action: "rotate",
      head: freshHead,
      version: id(51),
      candidates: [candidate(3), candidate(1), candidate(2)],
    })
    expect(plan.after[0]!.roster.members).toEqual([candidate(1), candidate(2), candidate(3)])
    expect(plan.after[0]!.roster.edges).toEqual(base.roster.edges)
    expect(plan.after[0]!.drops).toEqual([])
    expect(plan.after[0]!.roster.dropHash).toBe(dropHash([]))
    expect(plan.drops).toEqual([])
    expect(plan.before).toEqual([base])
  })

  it("lets Forget omit an excluded bridge and everyone beyond it without requiring their votes", () => {
    const base = snapshot(
      [1, 2, 3],
      [
        [1, 2],
        [2, 3],
      ],
    )
    const plan = rotatePool({
      base,
      coordinator: runner(1),
      action: "forget",
      keep: [runner(1)],
      head: freshHead,
      version: id(51),
      candidates: [candidate(1)],
      liveEdges: [],
      revisions: { [runner(2)]: 51, [runner(3)]: null },
    })
    expect(plan.participants).toEqual([runner(1)])
    expect(plan.after[0]!.roster.members).toEqual([candidate(1)])
    expect(plan.after[0]!.roster.edges).toEqual([])
    expect(plan.tree).toEqual([{ runnerId: runner(1), parent: null, edge: null }])
    rejected(
      () =>
        rotatePool({
          base,
          coordinator: runner(1),
          action: "forget",
          keep: [runner(1), runner(3)],
          head: freshHead,
          version: id(51),
          candidates: [candidate(1), candidate(3)],
        }),
      "pending",
      [runner(3)],
    )
  })

  it("requires every member for planned rotation and all new candidate identities on either path", () => {
    const base = snapshot([1, 2], [[1, 2]], { drops: [drop(9)] })
    const options = {
      base,
      coordinator: runner(1),
      action: "rotate" as const,
      head: freshHead,
      version: id(51),
      candidates: [candidate(1), candidate(2)],
    }
    rejected(
      () => rotatePool({ ...options, keep: [runner(1)], candidates: [candidate(1)] }),
      "conflict",
    )
    rejected(() => rotatePool({ ...options, liveEdges: [] }), "pending", [runner(2)])
    rejected(() => rotatePool({ ...options, candidates: [member(1), candidate(2)] }), "conflict")
    rejected(
      () =>
        rotatePool({
          ...options,
          candidates: [{ ...candidate(1), hostKey: drop(9).hostKey }, candidate(2)],
        }),
      "conflict",
    )
    rejected(() => rotatePool({ ...options, candidates: [candidate(1), candidate(1)] }), "conflict")
    rejected(() => rotatePool({ ...options, head }), "conflict")
    rejected(
      () => rotatePool({ ...options, head: { ...freshHead, founder: runner(2) } }),
      "conflict",
    )
    rejected(() => rotatePool({ ...options, version: id(50) }), "conflict")
  })
})

describe("revision 53 singleton surrender", () => {
  const options = () => ({
    destination: snapshot([1, 2], [[1, 2]], { drops: [drop(8)] }),
    joining: snapshot([3], [], {
      head: freshHead,
      version: id(49),
      drops: [{ ...drop(9), slot: freshHead.slot }],
    }),
    edge: edge(1, 3),
    issuer: runner(3),
    redeemer: runner(1),
    candidate: candidate(3),
    version: id(51),
  })

  it("keeps the larger destination, its keys and exclusions whichever end issued the invite", () => {
    const input = options()
    const plan = joinPool(input)
    expect(isSurrender(plan)).toBe(true)
    expect(plan.after[0]!.roster.head).toEqual(head)
    expect(plan.after[0]!.roster.members).toEqual([
      member(1),
      member(2),
      { ...candidate(3), revision: 53 },
    ])
    expect(plan.after[0]!.drops).toEqual(input.destination.drops)
    expect(plan.drops).toEqual([])
    const opaque = snapshotOf({
      ...input.joining.roster,
      head: null,
      members: input.joining.roster.members.map((entry) => ({
        ...entry,
        revision: 53,
        hostKey: null,
      })),
      drops: 0,
      dropHash: dropHash([]),
    })
    expect(joinPool({ ...input, joining: opaque }).after).toEqual(plan.after)
    expect(plan.tree.find((route) => route.parent === null)!.runnerId).toBe(runner(1))
    const reverse = joinPool({ ...input, issuer: runner(1), redeemer: runner(3) })
    expect(reverse.after).toEqual(plan.after)
    expect(reverse.proposal.join).toMatchObject({
      issuer: runner(1),
      redeemer: runner(3),
      joining: runner(3),
    })
  })

  it("makes the original redeemer yield between two singletons, independent of slot clocks", () => {
    const input = {
      ...options(),
      destination: snapshot([1], [], { head: { ...head, born: 9999 } }),
      issuer: runner(1),
      redeemer: runner(3),
    }
    const plan = joinPool(input)
    expect(plan.after[0]!.roster.head).toEqual(input.destination.roster.head)
    rejected(() => joinPool({ ...input, issuer: runner(3), redeemer: runner(1) }), "merge-required")
    const reversed = joinPool({
      ...input,
      destination: input.joining,
      joining: input.destination,
      issuer: runner(3),
      redeemer: runner(1),
      candidate: candidate(1),
    })
    expect(reversed.after[0]!.roster.head).toEqual(freshHead)
    expect(reversed.proposal.join!.joining).toBe(runner(1))
  })

  it("never reverses a multi-member joining pool into a singleton destination", () => {
    const input = options()
    rejected(
      () =>
        joinPool({
          ...input,
          destination: snapshot([1], []),
          joining: snapshot([3, 4], [[3, 4]], { head: freshHead, version: id(49) }),
        }),
      "merge-required",
    )
    rejected(
      () => joinPool({ ...input, joining: snapshot([3], [], { version: id(49) }) }),
      "conflict",
    )
  })

  it("checks explicit live 53 capability claims while immutable roster revisions permit reconstruction", () => {
    const input = options()
    expect(() => joinPool(input)).not.toThrow()
    const obsolete = snapshotOf(
      {
        ...input.joining.roster,
        members: input.joining.roster.members.map((entry) => ({ ...entry, revision: 51 })),
      },
      input.joining.drops,
    )
    rejected(() => joinPool({ ...input, joining: obsolete }), "outdated", [runner(3)])
    expect(() =>
      joinPool({ ...input, revisions: { [runner(1)]: 53, [runner(3)]: 53 } }),
    ).not.toThrow()
    rejected(() => joinPool({ ...input, revisions: { [runner(2)]: 52 } }), "outdated", [runner(2)])
    rejected(() => joinPool({ ...input, revisions: { [runner(3)]: null } }), "pending", [runner(3)])
    rejected(() => joinPool({ ...input, revisions: { [runner(1)]: undefined } }), "pending", [
      runner(1),
    ])
    rejected(() => joinPool({ ...input, liveEdges: [input.edge.edge] }), "pending", [runner(2)])
  })

  it("rejects adoption of either input's excluded incarnation or host key", () => {
    const input = options()
    for (const prior of [...input.destination.drops, ...input.joining.drops]) {
      rejected(
        () => joinPool({ ...input, candidate: { ...candidate(3), member: prior.member } }),
        "conflict",
      )
      rejected(
        () => joinPool({ ...input, candidate: { ...candidate(3), hostKey: prior.hostKey } }),
        "conflict",
      )
    }
    const ordinary = joinPool({
      ...input,
      joining: snapshot([3], [], { head: null, version: id(49) }),
    })
    expect(isSurrender(ordinary)).toBe(false)
    expect(
      isSurrender(
        edgePool({
          base: snapshot(
            [1, 2, 3],
            [
              [1, 2],
              [2, 3],
            ],
          ),
          coordinator: runner(1),
          edge: edge(1, 3),
          version: id(51),
        }),
      ),
    ).toBe(false)
  })
})
