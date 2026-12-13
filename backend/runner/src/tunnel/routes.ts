import {
  linkTunnelAnswer,
  poolId,
  poolRunnerId,
  poolSlot,
  type LinkTunnelAnswer,
  type LinkTunnelPayload,
} from "@novadeck/protocol"

import type { Queries } from "../workspaces/queries.js"
import type { PoolJournal, PoolWork } from "./journal.js"

/** Exact authenticated input identity. Only the public credential id is kept here. */
export type PoolRoutePeer = {
  readonly runnerId: string
  readonly edge: string
  readonly slot: string
  readonly member: string
  readonly credential?: { readonly edge: string }
}

type Input = LinkTunnelPayload<"receipt" | "release">
type Authority = {
  readonly tx: string
  readonly digest: string
  readonly kind:
    | "revoke"
    | "handoff"
    | "commit"
    | "abort"
    | "status"
    | "drop"
    | "receipt"
    | "release"
  readonly slot?: string
}

export type PoolRoutesOptions = {
  readonly runner: string
  readonly send: (peer: PoolRoutePeer, input: Input) => Promise<LinkTunnelAnswer>
  /** Recheck this exact credential and authenticated peer, including immediately before sends. */
  readonly live: (peer: PoolRoutePeer) => boolean
  readonly applied: (work: PoolWork) => boolean
  /** Includes final handoff, real revoke delivery and any other local recovery work. */
  readonly drained: (work: PoolWork) => boolean
  /** Ordinary edge cleanup. Check holding(edge) before removing a credential another tx needs. */
  readonly release: (peer: PoolRoutePeer) => void
  readonly failed?: (error: unknown) => void
}

type Payload = {
  readonly credential: { readonly edge: string }
  readonly released: boolean
  readonly cleaned: boolean
}
type Row = {
  readonly tx: string
  readonly edge: string
  readonly peer: string
  readonly slot: string
  readonly member: string
  readonly payload: string
}
type Stored = { readonly row: Row; readonly peer: PoolRoutePeer; readonly payload: Payload }
const allowed = new Set([
  "revoke",
  "handoff",
  "commit",
  "abort",
  "status",
  "drop",
  "receipt",
  "release",
])
const retryMs = 15_000
const decided = (work: PoolWork): boolean => work.phase === "committed" || work.phase === "aborted"
const conflict = (): LinkTunnelAnswer => ({ result: "conflict" })
const same = (one: PoolRoutePeer, other: PoolRoutePeer): boolean =>
  one.runnerId === other.runnerId &&
  one.edge === other.edge &&
  one.slot === other.slot &&
  one.member === other.member &&
  (one.credential?.edge ?? one.edge) === (other.credential?.edge ?? other.edge)

const stored = (row: Row): Stored => {
  const payload = JSON.parse(row.payload) as Payload
  if (
    payload.credential?.edge !== row.edge ||
    typeof payload.released !== "boolean" ||
    typeof payload.cleaned !== "boolean"
  )
    throw new Error("A retained pool route has invalid evidence.")
  return {
    row,
    payload,
    peer: {
      runnerId: row.peer,
      edge: row.edge,
      slot: row.slot,
      member: row.member,
      credential: payload.credential,
    },
  }
}

/** A retired edge keeps only recovery rights. Subtree receipt and release are separate from
 * a voter's decision reply, and neither a timeout nor notice expiry retires a route. */
export class PoolRoutes {
  private readonly driving = new Map<string, Promise<void>>()
  private readonly queued = new Set<string>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly calls = new Set<() => void>()
  private closed = false

  constructor(
    private readonly queries: Queries,
    private readonly journal: PoolJournal,
    private readonly options: PoolRoutesOptions,
  ) {}

  /** The caller captures authenticated input identities before changing ordinary link rights. */
  retain(work: PoolWork, peers: readonly PoolRoutePeer[]): void {
    this.journal.atomic(() => {
      const held = this.journal.work(work.tx)
      if (held?.digest !== work.digest || held.coordinator !== work.coordinator)
        throw new Error("A retained route needs its exact durable change.")
      const added: PoolRoutePeer[] = []
      for (const peer of peers) {
        poolRunnerId.parse(peer.runnerId)
        poolId.parse(peer.edge)
        poolId.parse(peer.member)
        poolSlot.parse(peer.slot)
        if (
          peer.runnerId === this.options.runner ||
          (peer.credential?.edge ?? peer.edge) !== peer.edge
        )
          throw new Error("A retained pool route is not authenticated.")
        const previous = this.find(peer, work.tx)
        if (previous !== undefined) continue
        if (!this.options.live(peer)) throw new Error("A retained pool route is not authenticated.")
        added.push(peer)
        const payload: Payload = {
          credential: { edge: peer.edge },
          released: false,
          cleaned: false,
        }
        void this.queries.run`
          INSERT INTO tunnel_routes (tx, edge, peer, slot, member, payload)
          VALUES (${work.tx}, ${peer.edge}, ${peer.runnerId}, ${peer.slot}, ${peer.member}, ${JSON.stringify(payload)})`
      }
      if (added.some((peer) => !this.options.live(peer)))
        throw new Error("A pool route changed before retention committed.")
      if (added.length) this.journal.delivered(work.tx)
    })
  }

  /** A committed cut hides the ordinary credential immediately, even when this
   * direct edge was outside the spanning tree or its peer was omitted by Forget.
   * Only the parent sends the final drop, once its release has been acknowledged. */
  cut(work: PoolWork, peer: PoolRoutePeer, notice: boolean): void {
    this.journal.atomic(() => {
      const held = this.journal.work(work.tx)
      if (held?.phase !== "committed" || held.digest !== work.digest)
        throw new Error("Missing pool decision.")
      const payload = {
        credential: { edge: peer.edge },
        released: false,
        cleaned: false,
        cut: true,
        notice,
      }
      void this.queries.run`INSERT INTO tunnel_routes(tx,edge,peer,slot,member,payload)
      VALUES(${work.tx},${peer.edge},${peer.runnerId},${peer.slot},${peer.member},${JSON.stringify(payload)})
      ON CONFLICT(tx,edge,slot,member) DO UPDATE SET payload=excluded.payload`
      this.journal.delivered(work.tx)
    })
  }

  cutOn(peer: string, edge: string) {
    return this.queries.get`SELECT tx,slot,member,json_extract(payload,'$.notice') AS notice
      FROM tunnel_routes WHERE peer=${peer} AND edge=${edge} AND json_extract(payload,'$.cut')=1` as
      | { tx: string; slot: string; member: string; notice: number }
      | undefined
  }

  /** Includes released tombstones, so the exact last receipt/release can still be answered. */
  retained(peerId: string, tx: string): PoolRoutePeer[] {
    return (
      this.queries.all`
      SELECT * FROM tunnel_routes WHERE peer = ${peerId} AND tx = ${tx}` as Row[]
    ).map((row) => stored(row).peer)
  }

  /** Every transaction sharing a credential must drain before ordinary cleanup removes it. */
  holding(edge: string): boolean {
    return (this.queries.all`SELECT * FROM tunnel_routes WHERE edge = ${edge}` as Row[]).some(
      (row) => !stored(row).payload.released,
    )
  }

  accepts(peer: PoolRoutePeer, input: Authority): boolean {
    if (!allowed.has(input.kind) || (input.slot !== undefined && input.slot !== peer.slot))
      return false
    const work = this.journal.work(input.tx)
    const held = this.find(peer, input.tx)
    if (
      this.closed ||
      work?.digest !== input.digest ||
      held === undefined ||
      !this.options.live(peer)
    )
      return false
    if (!held.payload.released) return true
    return input.kind === "receipt" || input.kind === "release"
  }

  receive(peer: PoolRoutePeer, input: Input): LinkTunnelAnswer {
    if ((input.kind !== "receipt" && input.kind !== "release") || !this.accepts(peer, input))
      return conflict()
    const work = this.journal.work(input.tx)!
    if (!decided(work)) return { result: "pending" }
    const local = work.tree.find((entry) => entry.runnerId === this.options.runner)
    const child = work.tree.find(
      (entry) =>
        entry.runnerId === peer.runnerId &&
        entry.parent === this.options.runner &&
        entry.edge === peer.edge,
    )
    const held = this.find(peer, work.tx)!
    if (input.kind === "receipt") {
      if (input.by !== peer.runnerId || child === undefined) return conflict()
      if (held.payload.released)
        return this.has(work, peer.edge, peer.runnerId, "receipt") ? { result: "kept" } : conflict()
      const accepted = this.journal.atomic(() => {
        if (!this.accepts(peer, input)) return false
        this.record(work, peer.edge, peer.runnerId, "receipt")
        return true
      })
      if (!accepted) return conflict()
      this.kick(work.tx)
      return { result: "kept" }
    }
    if (local?.parent !== peer.runnerId || local.edge !== peer.edge) return conflict()
    if (held.payload.released)
      return this.has(work, peer.edge, peer.runnerId, "release") ? { result: "kept" } : conflict()
    const accepted = this.journal.atomic(() => {
      if (!this.accepts(peer, input)) return false
      this.record(work, peer.edge, peer.runnerId, "release")
      return true
    })
    if (!accepted) return conflict()
    this.finish(work)
    this.kick(work.tx)
    return this.find(peer, work.tx)!.payload.released ? { result: "kept" } : { result: "pending" }
  }

  /** Called after local application or delivery progresses, and on a reconnect. */
  drive(tx: string): Promise<void> {
    if (this.closed) return Promise.resolve()
    const running = this.driving.get(tx)
    if (running !== undefined) return running
    const task = Promise.resolve()
      .then(() => this.run(tx))
      .finally(() => {
        this.driving.delete(tx)
      })
    this.driving.set(tx, task)
    return task
  }

  private async run(tx: string): Promise<void> {
    if (this.closed) return
    const timer = this.timers.get(tx)
    if (timer !== undefined) clearTimeout(timer)
    this.timers.delete(tx)
    try {
      const work = this.journal.work(tx)
      if (work === undefined || !decided(work)) return
      this.cleanup(tx)
      if (!this.ready(work)) return
      // An abort preserves ordinary routes. A voter that never prepared has no
      // subtree receipt to send. The coordinator waits for every decision reply
      // and each voter independently drains its durable revoke work.
      if (work.phase === "aborted") {
        this.finish(work)
        this.cleanup(tx)
        return
      }
      const local = work.tree.find((entry) => entry.runnerId === this.options.runner)
      if (local === undefined) return
      if (local.parent !== null && local.edge !== null) {
        const parent = this.peer(tx, local.parent, local.edge)
        if (parent === undefined) return
        if (!this.has(work, parent.edge, this.options.runner, "receipt")) {
          const answer = await this.send(work, parent, {
            kind: "receipt",
            tx,
            digest: work.digest,
            by: this.options.runner,
          })
          if (!answer || !this.ready(work)) return
          this.journal.atomic(() => {
            if (!this.accepts(parent, { kind: "receipt", tx, digest: work.digest })) return
            this.record(work, parent.edge, this.options.runner, "receipt")
          })
        }
        if (!this.has(work, parent.edge, parent.runnerId, "release")) return
      } else if (work.coordinator !== this.options.runner) return
      await Promise.all(
        this.children(work).map(async (child) => {
          if (this.closed || !this.ready(work)) return
          const peer = this.peer(tx, child.runnerId, child.edge!)
          if (peer === undefined || this.has(work, peer.edge, peer.runnerId, "release")) return
          const released = await this.send(work, peer, { kind: "release", tx, digest: work.digest })
          if (this.closed || !released) return
          this.journal.atomic(() => {
            if (this.accepts(peer, { kind: "release", tx, digest: work.digest }))
              this.record(work, peer.edge, peer.runnerId, "release")
          })
        }),
      )
      if (this.closed) return
      this.finish(work)
      this.cleanup(tx)
    } finally {
      if (
        !this.closed &&
        this.rows(tx).some((route) => !route.payload.released || !route.payload.cleaned)
      )
        this.retry(tx)
    }
  }

  recover(): void {
    for (const { tx } of this.queries.all`SELECT DISTINCT tx FROM tunnel_routes` as {
      tx: string
    }[])
      if (this.rows(tx).some((route) => !route.payload.released || !route.payload.cleaned))
        this.kick(tx)
  }

  close(): void {
    this.closed = true
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    for (const cancel of this.calls) cancel()
    this.calls.clear()
  }

  private rows(tx: string): Stored[] {
    return (this.queries.all`SELECT * FROM tunnel_routes WHERE tx = ${tx}` as Row[]).map(stored)
  }

  private find(peer: PoolRoutePeer, tx: string): Stored | undefined {
    return this.rows(tx).find((route) => same(route.peer, peer))
  }

  private peer(tx: string, runnerId: string, edge: string): PoolRoutePeer | undefined {
    const routes = this.rows(tx).filter(
      (route) => route.peer.runnerId === runnerId && route.peer.edge === edge,
    )
    if (routes.length === 0) return undefined
    // A changed member or slot is never guessed from a duplicate route on this credential.
    if (routes.some((route) => !same(route.peer, routes[0]!.peer))) return undefined
    return routes[0]!.peer
  }

  private children(work: PoolWork) {
    return work.tree.filter((entry) => entry.parent === this.options.runner)
  }

  private ready(work: PoolWork): boolean {
    return (
      !this.closed &&
      decided(work) &&
      this.options.applied(work) &&
      this.options.drained(work) &&
      (work.phase === "aborted" ||
        this.children(work).every(
          (child) => child.edge !== null && this.has(work, child.edge, child.runnerId, "receipt"),
        ))
    )
  }

  private has(work: PoolWork, edge: string, by: string, phase: "receipt" | "release"): boolean {
    return (
      this.queries.get`
      SELECT 1 FROM tunnel_route_receipts WHERE tx = ${work.tx} AND edge = ${edge}
        AND by = ${by} AND phase = ${phase} AND digest = ${work.digest}` !== undefined
    )
  }

  private record(work: PoolWork, edge: string, by: string, phase: "receipt" | "release"): void {
    void this.queries.run`
      INSERT INTO tunnel_route_receipts (tx, edge, by, phase, digest)
      VALUES (${work.tx}, ${edge}, ${by}, ${phase}, ${work.digest}) ON CONFLICT DO NOTHING`
    if (!this.has(work, edge, by, phase))
      throw new Error("A retained receipt changed its decision.")
  }

  private finish(work: PoolWork): void {
    if (!this.ready(work)) return
    const local = work.tree.find((entry) => entry.runnerId === this.options.runner)
    if (
      local === undefined ||
      (work.phase !== "aborted" &&
        (local.parent === null
          ? work.coordinator !== this.options.runner
          : local.edge === null || !this.has(work, local.edge, local.parent, "release")))
    )
      return
    if (
      work.phase !== "aborted" &&
      !this.children(work).every(
        (child) => child.edge !== null && this.has(work, child.edge, child.runnerId, "release"),
      )
    )
      return
    this.journal.atomic(() => {
      if (!this.ready(work)) return
      const remaining = this.rows(work.tx).filter((route) => !route.payload.released)
      for (const route of remaining) {
        const payload: Payload = { ...route.payload, released: true }
        void this.queries.run`
          UPDATE tunnel_routes SET payload = ${JSON.stringify(payload)} WHERE tx = ${work.tx}
            AND edge = ${route.peer.edge} AND slot = ${route.peer.slot} AND member = ${route.peer.member}`
      }
      if (remaining.length) this.journal.delivered(work.tx)
    })
  }

  private cleanup(tx: string): void {
    for (const route of this.rows(tx)) {
      if (!route.payload.released || route.payload.cleaned) continue
      try {
        this.options.release(route.peer)
        const payload: Payload = { ...route.payload, cleaned: true }
        void this.queries.run`
          UPDATE tunnel_routes SET payload = ${JSON.stringify(payload)} WHERE tx = ${tx}
            AND edge = ${route.peer.edge} AND slot = ${route.peer.slot} AND member = ${route.peer.member}`
      } catch (error) {
        this.options.failed?.(error)
      }
    }
  }

  private async send(work: PoolWork, peer: PoolRoutePeer, input: Input): Promise<boolean> {
    if (!this.accepts(peer, input)) return false
    let timer: ReturnType<typeof setTimeout> | undefined
    let cancel: (() => void) | undefined
    const timeout = new Promise<undefined>((done) => {
      cancel = () => done(undefined)
      this.calls.add(cancel)
      timer = setTimeout(cancel, retryMs)
    })
    try {
      // send owns the exact socket check; the local check covers queued work and replaced credentials.
      if (!this.accepts(peer, input)) return false
      const answer = await Promise.race([this.options.send(peer, input), timeout])
      if (this.closed || !this.accepts(peer, input)) return false
      const checked = linkTunnelAnswer.safeParse(answer)
      return checked.success && checked.data.result === "kept"
    } catch {
      return false
    } finally {
      clearTimeout(timer)
      if (cancel !== undefined) this.calls.delete(cancel)
    }
  }

  kick(tx: string): void {
    if (this.closed || this.queued.has(tx)) return
    this.queued.add(tx)
    queueMicrotask(() => {
      this.queued.delete(tx)
      if (!this.closed) void this.drive(tx).catch((error: unknown) => this.options.failed?.(error))
    })
  }

  private retry(tx: string): void {
    if (this.timers.has(tx)) return
    this.timers.set(
      tx,
      setTimeout(() => {
        this.timers.delete(tx)
        this.kick(tx)
      }, retryMs),
    )
  }
}
