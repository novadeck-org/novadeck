import {
  linkTunnelInput,
  poolProposal,
  poolSurrenderSince,
  type LinkTunnelInput,
  type LinkTunnelJoinRequest,
  type PoolRoster,
} from "@novadeck/protocol"

import { DomainError } from "../errors.js"
import {
  checkSnapshot,
  digest,
  dropHash,
  joinPool,
  snapshotOf,
  type PoolDrop,
  type PoolPlan,
  type PoolSnapshot,
} from "./graph.js"

export type SurrenderPage = Extract<LinkTunnelInput, { kind: "offer" | "drop" }>
const conflict = (): never => {
  throw new DomainError("CONFLICT", "The surrender preview changed. Open it again.")
}
const same = (a: unknown, b: unknown): boolean => digest(a) === digest(b)
const sorted = (values: readonly string[]): string[] => values.toSorted()

/** The preview deliberately contains no losing-slot data. Only its hash is substituted. */
const reference = (base: PoolSnapshot, input: LinkTunnelJoinRequest, plan: PoolPlan): PoolPlan => {
  if (plan.after.length !== 1) return conflict()
  const singleton = snapshotOf({
    head: null,
    version: input.version,
    members: [
      {
        runnerId: input.joining.id,
        member: input.version,
        name: input.joining.name,
        revision: poolSurrenderSince,
        hostKey: null,
      },
    ],
    edges: [],
    drops: 0,
    dropHash: dropHash([]),
  })
  const expected = joinPool({
    destination: base,
    joining: singleton,
    edge: {
      a: input.issuer === input.joining.id ? input.redeemer : input.issuer,
      b: input.joining.id,
      edge: input.edge,
    },
    issuer: input.issuer,
    redeemer: input.redeemer,
    candidate: {
      runnerId: input.joining.id,
      member: input.member,
      name: input.joining.name,
      revision: poolSurrenderSince,
      hostKey: input.hostKey,
    },
    version: plan.after[0]!.roster.version,
  })
  const proposal = { ...expected.proposal, before: sorted([base.hash, input.before]) }
  if (
    !poolProposal.safeParse(proposal).success ||
    !same(proposal, plan.proposal) ||
    !same(expected.after, plan.after) ||
    !same(expected.participants, plan.participants) ||
    !same(expected.tree, plan.tree) ||
    !same(expected.drops, plan.drops)
  )
    conflict()
  for (const output of plan.after) checkSnapshot(output)
  return expected
}

export const verifySurrenderPreview = (
  base: PoolSnapshot,
  input: LinkTunnelJoinRequest,
  plan: PoolPlan,
): void => {
  const expected = reference(base, input, plan)
  if (!same(expected.before, plan.before)) conflict()
}

export const verifySurrenderPlan = (
  base: PoolSnapshot,
  input: LinkTunnelJoinRequest,
  plan: PoolPlan,
  losing: PoolSnapshot,
): void => {
  checkSnapshot(losing)
  const roster = losing.roster
  if (
    losing.hash !== input.before ||
    roster.version !== input.version ||
    roster.head === null ||
    roster.head.slot === base.roster.head?.slot ||
    roster.members.length !== 1 ||
    roster.edges.length !== 0 ||
    roster.members[0]!.runnerId !== input.joining.id ||
    roster.members[0]!.hostKey === null ||
    roster.members[0]!.name !== input.joining.name
  )
    conflict()
  if (
    base.roster.members.length === 1 &&
    (input.redeemer !== input.joining.id || input.issuer !== base.roster.members[0]!.runnerId)
  )
    conflict()
  for (const old of [...roster.members, ...losing.drops])
    if (old.member === input.member || old.hostKey === input.hostKey) conflict()
  reference(base, input, plan)
  const expected = [checkSnapshot(base), losing].toSorted((a, b) => (a.hash < b.hash ? -1 : 1))
  if (!same(expected, plan.before)) conflict()
}

/** Foreign history is held here only; it cannot fence members or enter the ordinary sync. */
export class SurrenderPages {
  private roster: PoolRoster | undefined
  private readonly drops: PoolDrop[] = []
  private complete: PoolSnapshot | undefined

  constructor(
    private readonly expected: {
      readonly tx: string
      readonly hash: string
      readonly version: string
      readonly runnerId: string
    },
  ) {}

  accept(input: SurrenderPage): "kept" | "conflict" {
    if (!linkTunnelInput.safeParse(input).success || input.tx !== this.expected.tx)
      return "conflict"
    try {
      if (input.kind === "offer") {
        const roster = input.roster
        if (
          input.surrender !== true ||
          roster.head === null ||
          roster.version !== this.expected.version ||
          roster.members.length !== 1 ||
          roster.members[0]!.runnerId !== this.expected.runnerId ||
          roster.members[0]!.hostKey === null ||
          roster.edges.length !== 0
        )
          return "conflict"
        const canonical = {
          ...snapshotOf({ ...roster, drops: 0, dropHash: dropHash([]) }).roster,
          drops: roster.drops,
          dropHash: roster.dropHash,
        }
        if (
          digest(canonical) !== this.expected.hash ||
          (this.roster && !same(this.roster, canonical))
        )
          return "conflict"
        this.roster = canonical
      } else {
        if (
          !this.roster ||
          input.hash !== this.expected.hash ||
          input.slot !== this.roster.head!.slot
        )
          return "conflict"
        const drop: PoolDrop = {
          slot: input.slot,
          member: input.member,
          runnerId: input.runnerId,
          hostKey: input.hostKey,
        }
        const previous = this.drops.find((entry) => entry.member === input.member)
        if (previous) return same(previous, drop) ? "kept" : "conflict"
        if (
          this.drops.length >= this.roster.drops ||
          (this.drops.length > 0 && this.drops.at(-1)!.member >= drop.member)
        )
          return "conflict"
        this.drops.push(drop)
      }
      if (this.roster && this.roster.drops === this.drops.length)
        this.complete = checkSnapshot({
          hash: this.expected.hash,
          roster: this.roster,
          drops: this.drops,
        })
      return "kept"
    } catch {
      return "conflict"
    }
  }

  snapshot(): PoolSnapshot | undefined {
    return this.complete && structuredClone(this.complete)
  }
}
