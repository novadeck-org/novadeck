import {
  linkTunnelInput,
  poolHash,
  poolId,
  poolRunnerId,
  type LinkTunnelAnswer,
  type LinkTunnelInput,
  type LinkTunnelPayload,
  type PoolRoster,
} from "@novadeck/protocol"

import { DomainError } from "../errors.js"
import {
  checkSnapshot,
  digest,
  proposalDigest,
  type PoolDrop,
  type PoolPlan,
  type PoolRoute,
  type PoolSnapshot,
} from "./graph.js"
import type { PoolJournal } from "./journal.js"
import { edgesOf } from "./transition.js"

type Packet = LinkTunnelPayload<"snapshot" | "drop">

/** Installed by an authenticated prepare probe or the exact, confirmed H1 admission.
 * The runtime supplies the deterministic tree of authenticated live paths. Neither a received
 * roster nor an ordinary linked credential can create this authority. */
export type PoolStagingContext = {
  readonly coordinator: string
  readonly tree: readonly PoolRoute[]
  readonly hashes: readonly string[]
  readonly join?: {
    readonly edge: string
    readonly sponsor: string
    readonly joining: string
    readonly surrender?: boolean
  }
}

export type PoolStagingOptions = {
  readonly here: string
  readonly journal: PoolJournal
  readonly current: () => PoolSnapshot
  readonly send: (peer: string, input: LinkTunnelInput) => Promise<LinkTunnelAnswer>
  readonly allowed: (peer: string, tx: string) => boolean
  readonly context: (tx: string) => PoolStagingContext | undefined
}

type Bound = {
  readonly context: PoolStagingContext
  readonly signature: string
  readonly current: string
}
type Incoming = Bound & {
  readonly peer: string
  roster?: PoolRoster
  readonly drops: Map<string, PoolDrop>
}

// One change can have two inputs and two outputs. A few competing previews must not
// accumulate an unbounded number of incomplete 1,024-drop rosters before the change lock.
const maxPending = 4
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
const hashesOf = (hashes: readonly string[]): string[] => [...new Set(hashes)].toSorted(compare)
const signatureOf = (context: PoolStagingContext): string =>
  digest({
    coordinator: context.coordinator,
    tree: context.tree
      .toSorted((a, b) => compare(a.runnerId, b.runnerId))
      .map(({ runnerId, parent, edge }) => ({ runnerId, parent, edge })),
    hashes: hashesOf(context.hashes),
    join:
      context.join === undefined
        ? null
        : {
            edge: context.join.edge,
            sponsor: context.join.sponsor,
            joining: context.join.joining,
            surrender: context.join.surrender === true,
          },
  })
const conflict = (): never => {
  throw new DomainError("CONFLICT", "The pool staging route changed. Open the plan again.")
}
const sameDrop = (a: PoolDrop, b: PoolDrop): boolean =>
  a.slot === b.slot && a.member === b.member && a.runnerId === b.runnerId && a.hostKey === b.hostKey

/** Collects public snapshots only. No receipt here installs a roster, votes, changes owner
 * settings or applies an exclusion to the current slot. Transition validation follows staging. */
export class PoolStaging {
  private readonly incoming = new Map<string, Map<string, Incoming>>()
  private readonly forwarding = new Set<string>()

  constructor(private readonly options: PoolStagingOptions) {}

  private bound(tx: string): Bound | undefined {
    const context = this.options.context(tx)
    if (context === undefined || !poolId.safeParse(tx).success) return undefined
    const current = checkSnapshot(this.options.current())
    const hashes = hashesOf(context.hashes)
    if (
      hashes.length < 1 ||
      hashes.length > 4 ||
      hashes.some((hash) => !poolHash.safeParse(hash).success) ||
      !hashes.includes(current.hash) ||
      !poolRunnerId.safeParse(context.coordinator).success
    )
      return undefined
    const tree = context.tree
    const nodes = new Map(tree.map((route) => [route.runnerId, route]))
    if (
      tree.length < 1 ||
      tree.length > 65 ||
      nodes.size !== tree.length ||
      !nodes.has(this.options.here)
    )
      return undefined
    const root = nodes.get(context.coordinator)
    if (root?.parent !== null || root.edge !== null) return undefined
    const members = new Set(current.roster.members.map((member) => member.runnerId))
    const join = context.join
    if (
      join !== undefined &&
      (!poolId.safeParse(join.edge).success ||
        join.sponsor !== context.coordinator ||
        !poolRunnerId.safeParse(join.joining).success ||
        join.joining === join.sponsor)
    )
      return undefined
    if (
      join !== undefined &&
      !(
        (members.has(join.sponsor) && !members.has(join.joining)) ||
        ((current.roster.head !== null) === (join.surrender === true) &&
          members.size === 1 &&
          members.has(join.joining) &&
          this.options.here === join.joining)
      )
    )
      return undefined
    const committed = edgesOf(current.roster)
    for (const route of tree) {
      if (
        !poolRunnerId.safeParse(route.runnerId).success ||
        (!members.has(route.runnerId) &&
          route.runnerId !== join?.joining &&
          route.runnerId !== join?.sponsor)
      )
        return undefined
      if (route.runnerId === context.coordinator) continue
      if (
        route.parent === null ||
        route.parent === route.runnerId ||
        !nodes.has(route.parent) ||
        route.edge === null ||
        !poolId.safeParse(route.edge).success
      )
        return undefined
      const endpoints = new Set([route.runnerId, route.parent])
      const ordinary = committed.some(
        (edge) => edge.edge === route.edge && endpoints.has(edge.a) && endpoints.has(edge.b),
      )
      const approved =
        join !== undefined &&
        route.edge === join.edge &&
        endpoints.has(join.sponsor) &&
        endpoints.has(join.joining)
      if (!ordinary && !approved) return undefined
      let ancestor: string | null = route.runnerId
      for (let depth = 0; depth <= tree.length; depth++) {
        if (ancestor === context.coordinator) break
        ancestor = ancestor === null ? null : (nodes.get(ancestor)?.parent ?? null)
        if (ancestor === null || depth === tree.length) return undefined
      }
    }
    const work = this.options.journal.work(tx)
    if (
      this.options.journal.rejected(tx) !== undefined ||
      (work !== undefined &&
        (work.coordinator !== context.coordinator ||
          tree.some(
            (route) =>
              !work.tree.some(
                (held) =>
                  held.runnerId === route.runnerId &&
                  held.parent === route.parent &&
                  held.edge === route.edge,
              ),
          ) ||
          JSON.stringify(hashesOf([...work.proposal.before, ...work.proposal.after])) !==
            JSON.stringify(hashes)))
    )
      return undefined
    return {
      context: structuredClone(context),
      signature: signatureOf(context),
      current: current.hash,
    }
  }

  private live(tx: string, bound: Bound, peer?: string): boolean {
    const next = this.bound(tx)
    return (
      next !== undefined &&
      next.current === bound.current &&
      next.signature === bound.signature &&
      (peer === undefined || this.options.allowed(peer, tx))
    )
  }

  private prune(): void {
    for (const [tx, snapshots] of this.incoming) {
      for (const [hash, partial] of snapshots)
        if (!this.live(tx, partial, partial.peer)) snapshots.delete(hash)
      if (snapshots.size === 0) this.incoming.delete(tx)
    }
  }

  /** Persist every exact input and output before the first send. Only the coordinator drives
   * this call; a failed delivery can repeat it without altering any durable snapshot. */
  async stage(tx: string, plan: PoolPlan): Promise<void> {
    const bound = this.bound(tx)
    if (
      bound === undefined ||
      bound.context.coordinator !== this.options.here ||
      signatureOf({ ...bound.context, tree: plan.tree }) !== bound.signature
    )
      return conflict()
    const snapshots = [...plan.before, ...plan.after].map(checkSnapshot)
    const hashes = hashesOf(snapshots.map((snapshot) => snapshot.hash))
    if (
      JSON.stringify(hashes) !== JSON.stringify(hashesOf(bound.context.hashes)) ||
      JSON.stringify(plan.proposal.before) !==
        JSON.stringify(plan.before.map((snapshot) => snapshot.hash)) ||
      JSON.stringify(plan.proposal.after) !==
        JSON.stringify(plan.after.map((snapshot) => snapshot.hash)) ||
      JSON.stringify([...plan.participants].toSorted(compare)) !==
        JSON.stringify(bound.context.tree.map((route) => route.runnerId).toSorted(compare))
    )
      return conflict()
    const work = this.options.journal.work(tx)
    if (
      work?.phase !== "committed" &&
      work?.phase !== "aborted" &&
      !plan.before.some((snapshot) => snapshot.hash === bound.current)
    )
      return conflict()
    if (work !== undefined && work.digest !== proposalDigest(tx, this.options.here, plan.proposal))
      return conflict()
    this.options.journal.atomic(() => {
      if (!this.live(tx, bound)) return conflict()
      for (const snapshot of snapshots) {
        if (work?.phase === "committed" || work?.phase === "aborted") {
          if (this.options.journal.snapshot(tx, snapshot.hash) === undefined) return conflict()
        } else this.options.journal.stage(tx, snapshot)
      }
    })
    if (work?.phase === "committed" || work?.phase === "aborted") return
    for (const snapshot of snapshots) {
      // eslint-disable-next-line no-await-in-loop -- Keep each complete roster and its drops together.
      await this.forward(tx, snapshot, bound)
    }
  }

  async receive(peer: string, input: Packet): Promise<LinkTunnelAnswer> {
    const parsed = linkTunnelInput.safeParse(input)
    if (!parsed.success || (parsed.data.kind !== "snapshot" && parsed.data.kind !== "drop"))
      return { result: "conflict" }
    const packet = parsed.data
    this.prune()
    const bound = this.bound(packet.tx)
    if (bound === undefined || !this.options.allowed(peer, packet.tx)) return { result: "stale" }
    const local = bound.context.tree.find((route) => route.runnerId === this.options.here)!
    if (local.parent !== peer || !bound.context.hashes.includes(packet.hash))
      return { result: "conflict" }
    const saved = this.options.journal.snapshot(packet.tx, packet.hash)
    if (saved !== undefined) {
      const identical =
        packet.kind === "snapshot"
          ? digest(packet.roster) === saved.hash
          : saved.drops.some((drop) => sameDrop(drop, packet))
      if (!identical) return { result: "conflict" }
      this.queue(packet.tx, saved, bound)
      return { result: "kept" }
    }
    const work = this.options.journal.work(packet.tx)
    if (work?.phase === "committed" || work?.phase === "aborted") return { result: "stale" }
    let snapshots = this.incoming.get(packet.tx)
    if (snapshots === undefined) {
      if (this.incoming.size >= maxPending) return { result: "full" }
      snapshots = new Map()
      this.incoming.set(packet.tx, snapshots)
    }
    let partial = snapshots.get(packet.hash)
    if (partial === undefined) {
      partial = { ...bound, peer, drops: new Map() }
      snapshots.set(packet.hash, partial)
    }
    if (packet.kind === "snapshot") {
      if (digest(packet.roster) !== packet.hash || partial.drops.size > packet.roster.drops)
        return { result: "conflict" }
      partial.roster = packet.roster
    } else {
      const held = partial.drops.get(packet.member)
      if (held !== undefined && !sameDrop(held, packet)) return { result: "conflict" }
      if (held === undefined && partial.drops.size >= (partial.roster?.drops ?? 1024))
        return { result: "conflict" }
      partial.drops.set(packet.member, {
        slot: packet.slot,
        member: packet.member,
        runnerId: packet.runnerId,
        hostKey: packet.hostKey,
      })
    }
    if (partial.roster === undefined || partial.drops.size !== partial.roster.drops)
      return { result: "pending" }
    let snapshot: PoolSnapshot
    try {
      snapshot = checkSnapshot({
        hash: packet.hash,
        roster: partial.roster,
        drops: [...partial.drops.values()],
      })
    } catch {
      return { result: "conflict" }
    }
    if (!this.live(packet.tx, partial, peer)) return { result: "stale" }
    this.options.journal.stage(packet.tx, snapshot)
    snapshots.delete(packet.hash)
    if (snapshots.size === 0) this.incoming.delete(packet.tx)
    this.queue(packet.tx, snapshot, partial)
    return { result: "kept" }
  }

  private queue(tx: string, snapshot: PoolSnapshot, bound: Bound): void {
    const work = this.options.journal.work(tx)
    if (work?.phase === "committed" || work?.phase === "aborted") return
    const key = `${tx}:${snapshot.hash}`
    if (this.forwarding.has(key)) return
    this.forwarding.add(key)
    queueMicrotask(() => {
      // A receiver never waits on its downstream handler. Prepare stays pending until every
      // voter has the snapshots; replay of any packet retries a lost downstream delivery.
      void this.forward(tx, snapshot, bound)
        .catch(() => {})
        .finally(() => this.forwarding.delete(key))
    })
  }

  private async forward(tx: string, snapshot: PoolSnapshot, bound: Bound): Promise<void> {
    const children = bound.context.tree
      .filter((route) => route.parent === this.options.here)
      .toSorted((a, b) => compare(a.runnerId, b.runnerId))
    for (const child of children) {
      const packets: Packet[] = [
        { kind: "snapshot", tx, hash: snapshot.hash, roster: snapshot.roster },
        ...snapshot.drops.map((drop): Packet => ({
          kind: "drop",
          tx,
          hash: snapshot.hash,
          ...drop,
        })),
      ]
      for (const [index, packet] of packets.entries()) {
        // A queued forward can outlive the pool. Check the probe before reading the journal.
        if (!this.live(tx, bound, child.runnerId)) return conflict()
        const work = this.options.journal.work(tx)
        if (work?.phase === "committed" || work?.phase === "aborted") return conflict()
        // eslint-disable-next-line no-await-in-loop -- The final drop must precede the next snapshot.
        const answer = await this.options.send(child.runnerId, packet)
        if (
          !this.live(tx, bound, child.runnerId) ||
          (answer.result !== "kept" &&
            (answer.result !== "pending" || index === packets.length - 1))
        )
          return conflict()
      }
    }
  }
}
