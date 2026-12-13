import { createHash } from "node:crypto"

import {
  maxPoolDrops,
  maxPoolMembers,
  poolHead,
  poolHostKey,
  poolId,
  poolProposal,
  poolRoster,
  poolRunnerId,
  poolSlot,
  poolSurrenderSince,
  type PoolHead,
  type PoolMember,
  type PoolProposal,
  type PoolRoster,
} from "@novadeck/protocol"

/** Public exclusions belong to exactly one slot; no device revocation is made here. */
export type PoolDrop = {
  readonly slot: string
  readonly member: string
  readonly runnerId: string
  readonly hostKey: string | null
}

export type PoolSnapshot = {
  readonly hash: string
  readonly roster: PoolRoster
  readonly drops: readonly PoolDrop[]
}

export type PoolEdge = { readonly a: string; readonly b: string; readonly edge: string }
export type PoolRoute = {
  readonly runnerId: string
  readonly parent: string | null
  readonly edge: string | null
}

export type PoolLive = {
  /** Omit only for a structural preview. Runtime callers supply authenticated live edges. */
  readonly liveEdges?: readonly string[] | ReadonlySet<string>
  /** An authenticated live claim, including null, overrides a saved revision. */
  readonly revisions?: Readonly<Record<string, number | null | undefined>>
}

export type PoolPlan = {
  readonly proposal: PoolProposal
  readonly before: readonly PoolSnapshot[]
  readonly after: readonly PoolSnapshot[]
  readonly participants: readonly string[]
  /** Newly committed exclusions on an output retaining its input slot. */
  readonly drops: readonly PoolDrop[]
  /** Fixed decision-delivery tree, including departing participants. */
  readonly tree: readonly PoolRoute[]
}

export class PoolGraphError extends Error {
  constructor(
    readonly result: "conflict" | "full" | "outdated" | "pending" | "merge-required",
    readonly runners: readonly string[] = [],
  ) {
    super(`Pool graph ${result}.`)
    this.name = "PoolGraphError"
  }
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
const ids = (members: readonly PoolMember[]): string[] => members.map((member) => member.runnerId)
const fail = (
  result: PoolGraphError["result"] = "conflict",
  runners: readonly string[] = [],
): never => {
  throw new PoolGraphError(result, runners)
}
const require = (condition: boolean): void => {
  if (!condition) fail()
}

/** SHA-256 of compact UTF-8 JSON. Structured helpers supply the contract's field order. */
export const digest = (value: unknown): string => {
  const json = JSON.stringify(value)
  if (json === undefined) return fail()
  return createHash("sha256").update(json, "utf8").digest("base64url")
}

const orderedDrops = (drops: readonly PoolDrop[]): PoolDrop[] =>
  drops
    .map(({ slot, member, runnerId, hostKey }) => ({ slot, member, runnerId, hostKey }))
    .toSorted((a, b) => compare(a.member, b.member))

/** The wire hashes triples, with no slot or transport envelope, ordered by incarnation. */
export const dropHash = (drops: readonly PoolDrop[]): string =>
  digest(orderedDrops(drops).map(({ member, runnerId, hostKey }) => [member, runnerId, hostKey]))

const canonicalRoster = (roster: PoolRoster): PoolRoster => ({
  head:
    roster.head === null
      ? null
      : {
          slot: roster.head.slot,
          born: roster.head.born,
          founder: roster.head.founder,
        },
  version: roster.version,
  members: roster.members.map(({ runnerId, member, name, revision, hostKey }) => ({
    runnerId,
    member,
    name,
    revision,
    hostKey,
  })),
  edges: roster.edges.map(([a, b, edge]) => [a, b, edge]),
  drops: roster.drops,
  dropHash: roster.dropHash,
})

/** Validate public identities and the complete exclusion set before staging or comparing it. */
export const snapshotOf = (roster: PoolRoster, drops: readonly PoolDrop[] = []): PoolSnapshot => {
  if (roster.members.length > maxPoolMembers || drops.length > maxPoolDrops) return fail("full")
  require(poolRoster.safeParse(roster).success)
  const ordered = orderedDrops(drops)
  const members = new Set(roster.members.map((member) => member.member))
  const keys = new Set(
    roster.members.flatMap((member) => (member.hostKey === null ? [] : [member.hostKey])),
  )
  const seen = new Set<string>()
  for (const drop of ordered) {
    require(roster.head !== null && drop.slot === roster.head.slot)
    require(poolSlot.safeParse(drop.slot).success && poolId.safeParse(drop.member).success)
    require(poolRunnerId.safeParse(drop.runnerId).success)
    require(drop.hostKey === null || poolHostKey.safeParse(drop.hostKey).success)
    require(!members.has(drop.member) && !seen.has(drop.member))
    require(drop.hostKey === null || !keys.has(drop.hostKey))
    seen.add(drop.member)
    if (drop.hostKey !== null) keys.add(drop.hostKey)
  }
  require(roster.drops === ordered.length && roster.dropHash === dropHash(ordered))
  if (roster.head === null) require(ordered.length === 0)
  const canonical = canonicalRoster(roster)
  return { hash: digest(canonical), roster: canonical, drops: ordered }
}

/** A received snapshot must match its exact canonical digest, count and complete drop set. */
export const checkSnapshot = (snapshot: PoolSnapshot): PoolSnapshot => {
  const checked = snapshotOf(snapshot.roster, snapshot.drops)
  require(snapshot.hash === checked.hash)
  return checked
}

export const proposalDigest = (tx: string, coordinator: string, proposal: PoolProposal): string => {
  require(poolId.safeParse(tx).success && poolRunnerId.safeParse(coordinator).success)
  require(poolProposal.safeParse(proposal).success && proposal.participants.includes(coordinator))
  const { action, target, before, after, participants, join } = proposal
  return digest([
    tx,
    coordinator,
    {
      action,
      target,
      before,
      after,
      participants,
      ...(join && {
        join: {
          edge: join.edge,
          issuer: join.issuer,
          redeemer: join.redeemer,
          joining: join.joining,
          destination: join.destination,
        },
      }),
    },
  ])
}

/** Missing capability waits; an authenticated downgrade cannot borrow a cached capability. */
export const requireCapability = (
  members: readonly PoolMember[],
  revisions: PoolLive["revisions"] = {},
  minimum = 52,
): void => {
  const outdated: string[] = []
  const pending: string[] = []
  for (const member of members) {
    const revision = Object.hasOwn(revisions, member.runnerId)
      ? revisions[member.runnerId]
      : member.revision
    if (revision === null || revision === undefined) pending.push(member.runnerId)
    else if (!Number.isSafeInteger(revision) || revision < minimum) outdated.push(member.runnerId)
  }
  if (outdated.length) fail("outdated", outdated.toSorted(compare))
  if (pending.length) fail("pending", pending.toSorted(compare))
}

const edgesOf = (roster: PoolRoster): PoolEdge[] =>
  roster.edges.map(([a, b, edge]) => ({
    a: roster.members[a]!.runnerId,
    b: roster.members[b]!.runnerId,
    edge,
  }))

const liveSet = (live: PoolLive["liveEdges"]): ReadonlySet<string> | undefined =>
  live === undefined ? undefined : new Set(live)

/** The selected component never passes through an omitted or unavailable member. */
export const componentOf = (
  roster: PoolRoster,
  start: string,
  omit: readonly string[] = [],
  liveEdges?: PoolLive["liveEdges"],
): string[] => {
  require(poolRoster.safeParse(roster).success)
  const allowed = new Set(ids(roster.members).filter((id) => !omit.includes(id)))
  require(allowed.has(start))
  const live = liveSet(liveEdges)
  const found = new Set([start])
  const queue = [start]
  for (const id of queue)
    for (const edge of edgesOf(roster)) {
      if (live && !live.has(edge.edge)) continue
      const next = edge.a === id ? edge.b : edge.b === id ? edge.a : undefined
      if (next !== undefined && allowed.has(next) && !found.has(next)) {
        found.add(next)
        queue.push(next)
      }
    }
  return [...found].toSorted(compare)
}

/** Breadth first paths; UUID and then credential order resolve equal-length routes. */
export const routeTree = (
  roster: PoolRoster,
  coordinator: string,
  liveEdges?: PoolLive["liveEdges"],
  revisions?: PoolLive["revisions"],
): PoolRoute[] => {
  require(poolRoster.safeParse(roster).success && ids(roster.members).includes(coordinator))
  requireCapability(roster.members, revisions)
  const live = liveSet(liveEdges)
  const edges = edgesOf(roster)
  const routes = new Map<string, PoolRoute>([
    [coordinator, { runnerId: coordinator, parent: null, edge: null }],
  ])
  const queue = [coordinator]
  for (const id of queue) {
    const next = edges
      .flatMap(({ a, b, edge }) => {
        if (live && !live.has(edge)) return []
        return a === id ? [{ runnerId: b, edge }] : b === id ? [{ runnerId: a, edge }] : []
      })
      .toSorted((a, b) => compare(a.runnerId, b.runnerId) || compare(a.edge, b.edge))
    for (const route of next)
      if (!routes.has(route.runnerId)) {
        routes.set(route.runnerId, { ...route, parent: id })
        queue.push(route.runnerId)
      }
  }
  const away = ids(roster.members).filter((id) => !routes.has(id))
  if (away.length) return fail("pending", away)
  return [...routes.values()].toSorted((a, b) => compare(a.runnerId, b.runnerId))
}

/** A departing target never forwards survivors' decisions or owns their subtree receipts. */
export const removalTree = (
  roster: PoolRoster,
  coordinator: string,
  target: string,
  liveEdges?: PoolLive["liveEdges"],
  revisions?: PoolLive["revisions"],
): PoolRoute[] => {
  require(
    poolRoster.safeParse(roster).success &&
      coordinator !== target &&
      ids(roster.members).includes(target),
  )
  requireCapability(roster.members, revisions)
  const members = roster.members.filter((member) => member.runnerId !== target)
  const indexes = new Map(members.map((member, index) => [member.runnerId, index]))
  const edges = roster.edges.flatMap(([a, b, edge]): PoolRoster["edges"] => {
    const from = indexes.get(roster.members[a]!.runnerId)
    const to = indexes.get(roster.members[b]!.runnerId)
    return from === undefined || to === undefined ? [] : [[from, to, edge]]
  })
  const tree = routeTree({ ...roster, members, edges }, coordinator, liveEdges, revisions)
  const live = liveSet(liveEdges)
  const neighbour = edgesOf(roster)
    .flatMap(({ a, b, edge }) => {
      if (live && !live.has(edge)) return []
      return a === target ? [{ runnerId: b, edge }] : b === target ? [{ runnerId: a, edge }] : []
    })
    .toSorted((a, b) => compare(a.runnerId, b.runnerId) || compare(a.edge, b.edge))[0]
  if (!neighbour) return fail("pending", [target])
  return [...tree, { runnerId: target, parent: neighbour.runnerId, edge: neighbour.edge }].toSorted(
    (a, b) => compare(a.runnerId, b.runnerId),
  )
}

const rosterOf = (
  head: PoolHead | null,
  version: string,
  members: readonly PoolMember[],
  edges: readonly PoolEdge[],
  drops: readonly PoolDrop[],
): PoolSnapshot => {
  const sorted = members.toSorted((a, b) => compare(a.runnerId, b.runnerId))
  const indexes = new Map(sorted.map((member, index) => [member.runnerId, index]))
  const encoded = edges
    .flatMap(({ a, b, edge }): PoolRoster["edges"] => {
      const from = indexes.get(a)
      const to = indexes.get(b)
      return from === undefined || to === undefined
        ? []
        : [[Math.min(from, to), Math.max(from, to), edge]]
    })
    .toSorted((a, b) => a[0] - b[0] || a[1] - b[1] || compare(a[2], b[2]))
  return snapshotOf(
    {
      head,
      version,
      members: sorted,
      edges: encoded,
      drops: drops.length,
      dropHash: dropHash(drops),
    },
    drops,
  )
}

const freshVersion = (version: string, before: readonly PoolSnapshot[]): void => {
  require(
    poolId.safeParse(version).success && before.every((input) => input.roster.version !== version),
  )
}

const candidatesOf = (
  before: readonly PoolSnapshot[],
  adopting: readonly PoolMember[],
  candidates: readonly PoolMember[],
): PoolMember[] => {
  require(candidates.length === adopting.length)
  const priorMembers = new Set(
    before.flatMap(({ roster, drops }) =>
      [...roster.members, ...drops].map((member) => member.member),
    ),
  )
  const priorKeys = new Set(
    before.flatMap(({ roster, drops }) =>
      [...roster.members, ...drops].map((member) => member.hostKey),
    ),
  )
  return adopting.map((member) => {
    const candidate = candidates.find((entry) => entry.runnerId === member.runnerId)
    require(candidate !== undefined && candidate.hostKey !== null)
    require(!priorMembers.has(candidate!.member) && !priorKeys.has(candidate!.hostKey))
    // Names and authenticated revisions are frozen from the input, never invented by a candidate.
    return { ...member, member: candidate!.member, hostKey: candidate!.hostKey }
  })
}

const makePlan = (
  action: PoolProposal["action"],
  coordinator: string,
  before: readonly PoolSnapshot[],
  after: readonly PoolSnapshot[],
  routing: PoolRoster,
  live: PoolLive,
  target: string | null = null,
  join?: PoolProposal["join"],
): PoolPlan => {
  const inputs = before.toSorted((a, b) => compare(a.hash, b.hash))
  const outputs = after.toSorted((a, b) => compare(a.hash, b.hash))
  const participants = ids(routing.members)
  const proposal: PoolProposal = {
    action,
    target,
    before: inputs.map((input) => input.hash),
    after: outputs.map((output) => output.hash),
    participants,
    ...(join && { join }),
  }
  require(poolProposal.safeParse(proposal).success)
  const known = new Set(
    inputs.flatMap((input) => input.drops.map((drop) => `${drop.slot}:${drop.member}`)),
  )
  return {
    proposal,
    before: inputs,
    after: outputs,
    participants,
    drops: outputs
      .flatMap((output) => output.drops)
      .filter((drop) => !known.has(`${drop.slot}:${drop.member}`)),
    tree:
      action === "remove" && target !== null
        ? removalTree(routing, coordinator, target, live.liveEdges, live.revisions)
        : routeTree(routing, coordinator, live.liveEdges, live.revisions),
  }
}

export type JoinPoolOptions = PoolLive & {
  readonly destination: PoolSnapshot
  readonly joining: PoolSnapshot
  readonly edge: PoolEdge
  readonly issuer: string
  readonly redeemer: string
  readonly candidate: PoolMember
  readonly version: string
}

/** Whether the joining input gives up a committed slot, requiring revision 53 throughout. */
export const isSurrender = (plan: PoolPlan): boolean => {
  const joining = plan.proposal.join?.joining
  return (
    plan.proposal.action === "join" &&
    joining !== undefined &&
    plan.before.some(
      ({ roster }) =>
        roster.head !== null && roster.members.some((member) => member.runnerId === joining),
    )
  )
}

/** Admit one machine; configured singleton surrender preserves the requested direction. */
export const joinPool = (options: JoinPoolOptions): PoolPlan => {
  const { destination, joining, edge, issuer, redeemer, candidate, version } = options
  checkSnapshot(destination)
  checkSnapshot(joining)
  const into = destination.roster
  const from = joining.roster
  if (from.members.length > 1) return fail("merge-required")
  require(into.head !== null && from.members.length === 1 && from.edges.length === 0)
  if (from.head !== null) {
    // A same-slot link is an edge change, never permission to replace a member's keys.
    require(from.head.slot !== into.head!.slot)
    if (into.members.length === 1 && from.members[0]!.runnerId !== redeemer)
      return fail("merge-required")
    requireCapability([...into.members, ...from.members], options.revisions)
    // Stored member revisions are immutable roster facts. Structural recovery uses them
    // at the ordinary floor; only supplied live claims can establish or deny 53 support.
    if (options.revisions)
      requireCapability(
        [...into.members, ...from.members].filter((member) =>
          Object.hasOwn(options.revisions!, member.runnerId),
        ),
        options.revisions,
        poolSurrenderSince,
      )
  }
  const incoming = from.members[0]!
  const sponsor = edge.a === incoming.runnerId ? edge.b : edge.a
  require(edge.a !== edge.b && [edge.a, edge.b].includes(incoming.runnerId))
  require(ids(into.members).includes(sponsor) && !ids(into.members).includes(incoming.runnerId))
  require(
    new Set([issuer, redeemer]).size === 2 &&
      [issuer, redeemer].every((id) => [edge.a, edge.b].includes(id)),
  )
  require(into.members.every((member) => member.hostKey !== null))
  freshVersion(version, [destination, joining])
  const [adopter] = candidatesOf([destination, joining], from.members, [candidate])
  const admitted = from.head === null ? adopter! : { ...adopter!, revision: poolSurrenderSince }
  const output = rosterOf(
    into.head,
    version,
    [...into.members, admitted],
    [...edgesOf(into), edge],
    destination.drops,
  )
  return makePlan("join", sponsor, [destination, joining], [output], output.roster, options, null, {
    edge: edge.edge,
    issuer,
    redeemer,
    joining: incoming.runnerId,
    destination: into.head!.slot,
  })
}

export type EdgePoolOptions = PoolLive & {
  readonly base: PoolSnapshot
  readonly coordinator: string
  readonly edge: PoolEdge
  readonly version: string
  readonly remove?: boolean
}

/** Withdrawing a bridge cannot silently assign disconnected members to the same output. */
export const edgePool = (options: EdgePoolOptions): PoolPlan => {
  const { base, coordinator, edge, version, remove } = options
  checkSnapshot(base)
  freshVersion(version, [base])
  require(
    [edge.a, edge.b].every((id) => ids(base.roster.members).includes(id)) && edge.a !== edge.b,
  )
  const edges = edgesOf(base.roster)
  const held = edges.find((entry) => entry.edge === edge.edge)
  if (remove)
    require(
      held !== undefined &&
        new Set([held.a, held.b]).has(edge.a) &&
        new Set([held.a, held.b]).has(edge.b),
    )
  else require(held === undefined)
  const output = rosterOf(
    base.roster.head,
    version,
    base.roster.members,
    remove ? edges.filter((entry) => entry.edge !== edge.edge) : [...edges, edge],
    base.drops,
  )
  require(componentOf(output.roster, coordinator).length === output.roster.members.length)
  return makePlan("edge", coordinator, [base], [output], base.roster, options)
}

export type FreshPool = {
  readonly head: PoolHead
  readonly version: string
  readonly candidates: readonly PoolMember[]
}
export type RemovePoolOptions = PoolLive & {
  readonly base: PoolSnapshot
  readonly coordinator: string
  readonly target: string
  readonly version: string
  readonly fresh?: FreshPool
}

const exclusion = (head: PoolHead, member: PoolMember): PoolDrop => ({
  slot: head.slot,
  member: member.member,
  runnerId: member.runnerId,
  hostKey: member.hostKey,
})

const freshOutput = (
  base: PoolSnapshot,
  coordinator: string,
  fresh: FreshPool,
  members: readonly PoolMember[],
): PoolSnapshot => {
  require(poolHead.safeParse(fresh.head).success && fresh.head.founder === coordinator)
  require(fresh.head.slot !== base.roster.head?.slot)
  freshVersion(fresh.version, [base])
  return rosterOf(
    fresh.head,
    fresh.version,
    candidatesOf([base], members, fresh.candidates),
    edgesOf(base.roster),
    [],
  )
}

/** For a bridge cut the coordinator side starts fresh; target and the far side retain the slot. */
export const removePool = (options: RemovePoolOptions): PoolPlan => {
  const { base, coordinator, target, version, fresh } = options
  checkSnapshot(base)
  const roster = base.roster
  require(roster.head !== null && coordinator !== target && ids(roster.members).includes(target))
  freshVersion(version, [base])
  const keep = componentOf(roster, coordinator, [target])
  const cut = roster.members.filter(
    (member) => member.runnerId !== target && !keep.includes(member.runnerId),
  )
  if (cut.length === 0) {
    require(fresh === undefined)
    const removed = roster.members.find((member) => member.runnerId === target)!
    const output = rosterOf(
      roster.head,
      version,
      roster.members.filter((member) => member.runnerId !== target),
      edgesOf(roster),
      [...base.drops, exclusion(roster.head!, removed)],
    )
    return makePlan("remove", coordinator, [base], [output], roster, options, target)
  }
  require(fresh !== undefined && fresh.version !== version)
  const adopting = roster.members.filter((member) => keep.includes(member.runnerId))
  const old = rosterOf(
    roster.head,
    version,
    roster.members.filter((member) => !keep.includes(member.runnerId)),
    edgesOf(roster),
    [...base.drops, ...adopting.map((member) => exclusion(roster.head!, member))],
  )
  const next = freshOutput(base, coordinator, fresh!, adopting)
  return makePlan("split", coordinator, [base], [old, next], roster, options, target)
}

export type RotatePoolOptions = PoolLive &
  FreshPool & {
    readonly base: PoolSnapshot
    readonly coordinator: string
    readonly action: "rotate" | "forget"
    /** Forget may narrow to a confirmed, connected willing component, never through an outsider. */
    readonly keep?: readonly string[]
  }

export const rotatePool = (options: RotatePoolOptions): PoolPlan => {
  const { base, coordinator, action, keep = ids(base.roster.members) } = options
  checkSnapshot(base)
  require(new Set(keep).size === keep.length && keep.includes(coordinator))
  require(keep.every((id) => ids(base.roster.members).includes(id)))
  if (action === "rotate") require(keep.length === base.roster.members.length)
  const members = base.roster.members.filter((member) => keep.includes(member.runnerId))
  const routing = rosterOf(
    base.roster.head,
    base.roster.version,
    members,
    edgesOf(base.roster),
    base.drops,
  ).roster
  const output = freshOutput(base, coordinator, options, members)
  return makePlan(action, coordinator, [base], [output], routing, options)
}
