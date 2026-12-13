import type { LinkTunnelPayload, PoolRoster } from "@novadeck/protocol"

import {
  edgePool,
  joinPool,
  isSurrender,
  proposalDigest,
  removePool,
  rotatePool,
  type PoolPlan,
  type PoolSnapshot,
} from "./graph.js"

type Prepare = LinkTunnelPayload<"prepare">
const invalid = (): never => {
  throw new Error("The pool change no longer matches this machine.")
}

export const memberOf = (snapshot: PoolSnapshot, runner: string) =>
  snapshot.roster.members.find((member) => member.runnerId === runner)

export const edgesOf = (roster: PoolRoster) =>
  roster.edges.map(([a, b, edge]) => ({
    a: roster.members[a]!.runnerId,
    b: roster.members[b]!.runnerId,
    edge,
  }))

/** Rebuild the change from the frozen inputs. A digest alone proves neither consent nor
 * the validity of the state transition. The caller must separately check the current
 * credential, all required local approvals and any private candidate before voting. */
export const transition = (
  input: Prepare,
  current: PoolSnapshot,
  lookup: (hash: string) => PoolSnapshot | undefined,
): PoolPlan => {
  const { tx, coordinator, proposal, digest } = input
  if (
    proposalDigest(tx, coordinator, proposal) !== digest ||
    !proposal.before.includes(current.hash)
  )
    return invalid()
  const resolve = (hash: string) => lookup(hash) ?? invalid()
  const before = proposal.before.map(resolve)
  const after = proposal.after.map(resolve)
  const base = before.find((snapshot) => memberOf(snapshot, coordinator)) ?? invalid()
  const fresh = after.find(
    (snapshot) => snapshot.roster.head?.slot !== base.roster.head?.slot,
  )?.roster
  const retained = after.find(
    (snapshot) => snapshot.roster.head?.slot === base.roster.head?.slot,
  )?.roster
  const replacement = () => ({
    head: fresh?.head ?? invalid(),
    version: fresh!.version,
    candidates: fresh!.members,
  })
  let plan: PoolPlan
  switch (proposal.action) {
    case "join": {
      const join = proposal.join ?? invalid()
      const joining = before.find((snapshot) => memberOf(snapshot, join.joining)) ?? invalid()
      const candidate = retained?.members.find((m) => m.runnerId === join.joining) ?? invalid()
      plan = joinPool({
        destination: base,
        joining,
        candidate,
        version: retained!.version,
        edge: { a: coordinator, b: join.joining, edge: join.edge },
        issuer: join.issuer,
        redeemer: join.redeemer,
      })
      break
    }
    case "edge": {
      const previous = edgesOf(base.roster)
      const next = edgesOf(retained ?? invalid())
      const remove = next.length < previous.length
      const edge = remove
        ? previous.find((old) => !next.some((e) => e.edge === old.edge))
        : next.find((e) => !previous.some((old) => old.edge === e.edge))
      if (!edge || ![edge.a, edge.b].includes(coordinator)) return invalid()
      plan = edgePool({ base, coordinator, edge, remove, version: retained!.version })
      break
    }
    case "remove":
    case "split":
      plan = removePool({
        base,
        coordinator,
        target: proposal.target ?? invalid(),
        version: retained?.version ?? invalid(),
        ...(proposal.action === "split" && { fresh: replacement() }),
      })
      break
    case "rotate":
    case "forget":
      plan = rotatePool({
        base,
        coordinator,
        action: proposal.action,
        ...replacement(),
        keep: proposal.participants,
      })
      break
  }
  if (
    (input.surrender === true) !== isSurrender(plan) ||
    proposalDigest(tx, coordinator, plan.proposal) !== digest ||
    !plan.participants.includes(input.to)
  )
    return invalid()
  return plan
}

/** One hop on the frozen tree, in either direction. Reject a caller arriving from any
 * branch other than the unique path from the purported sender. */
export const nextHop = (tree: PoolPlan["tree"], here: string, to: string): string | undefined => {
  const parents = new Map(tree.map(({ runnerId, parent }) => [runnerId, parent]))
  if (here === to || !parents.has(here) || !parents.has(to)) return undefined
  let node = to
  for (let i = 0; i < tree.length; i++) {
    const parent = parents.get(node)
    if (parent === here) return node
    if (parent === null) return parents.get(here) ?? undefined
    if (parent === undefined) return undefined
    node = parent
  }
  return undefined
}
