import {
  linkTunnelAnswer,
  poolSurrenderSince,
  type LinkTunnelAnswer,
  type LinkTunnelInput,
  type LinkTunnelPayload,
} from "@novadeck/protocol"

import type { Devices } from "../devices/devices.js"
import type { LinkSession } from "../links/links.js"
import type { WorkspaceStore } from "../workspaces/store.js"
import type { PoolDelivery } from "./delivery.js"
import { digest, dropHash, snapshotOf, type PoolDrop, type PoolSnapshot } from "./graph.js"
import type { PoolJournal } from "./journal.js"
import { poolNonce, type PoolState } from "./state.js"
import type { Tunnel } from "./tunnel.js"

type Step = "offer" | "dropped" | "revoked" | "synced"
type Round = {
  session: LinkSession
  hash: string
  tx: string
  step: Step
  surrender: boolean
  probed: boolean
  generation: number
  remote?: {
    tx: string
    step: Step
    drops: Map<string, PoolDrop>
    capabilities: [number, number][] | undefined
    surrender: boolean
  }
  old: Set<string>
  switched: string | undefined
  sent: string | undefined
  synced: string | undefined
  rebuilt: string | undefined
  retired: Set<string>
  sending: boolean
  wake: boolean
  notified: boolean
  announced?: string
  retry?: NodeJS.Timeout
  failures: number
  waiting: string | undefined
}
export type ExchangeOptions = {
  store: WorkspaceStore
  self: string
  journal: PoolJournal
  state: PoolState
  devices: Devices
  tunnel: Tunnel
  delivery: PoolDelivery
  /** Only the exact TLS-verified, securely paired and mutually greeted session. */
  session: (id: string) => LinkSession | undefined
  send: (id: string, input: LinkTunnelInput) => Promise<LinkTunnelAnswer>
  fenced: () => boolean
  capabilities?: (id: string) => [number, number][]
  observe?: (id: string, rows: [number, number][], replayed: boolean) => void
  changed: () => void
}
type Packet = LinkTunnelPayload<"offer" | "drop" | "barrier" | "retire" | "switch" | "state">
type State = LinkTunnelPayload<"state">
const steps: Step[] = ["offer", "dropped", "revoked", "synced"]
const at = (step: Step | undefined, wanted: Step) =>
  step !== undefined && steps.indexOf(step) >= steps.indexOf(wanted)
const kept = { result: "kept" } as const
const pending = { result: "pending" } as const
const stale = { result: "stale" } as const

// A plain offer discovers support without adding a field an older strict reader rejects.
const surrenderProof = (tx: string, from: string, to: string, hash: string): string =>
  digest(["pool-surrender", tx, from, to, hash])

// Deliberately omit the transaction envelope and object insertion order from confirmation proof.
const fingerprint = (row: State): string =>
  digest([
    row.head.slot,
    row.head.born,
    row.head.founder,
    row.version,
    row.seed,
    row.enabled,
    row.enabledAt,
    row.relay,
    row.secret,
    row.relayAt,
    row.origin,
    row.epoch,
    row.nextEpoch,
    row.retired,
  ])

/** Each direction acknowledges drops and revokes on the exact current socket and roster.
 * Private state requires positive local admission or an identical authenticated state receipt. */
export class PoolExchange {
  private readonly rounds = new Map<string, Round>()
  private readonly begun = new WeakSet<LinkSession>()
  private confirmed: string | undefined
  private closed = false
  constructor(private readonly options: ExchangeOptions) {}

  private valid(id: string, round: Round): boolean {
    return (
      !this.closed &&
      this.rounds.get(id) === round &&
      round.session.channel.open &&
      round.session.revision >= 52 &&
      this.options.session(id) === round.session &&
      round.hash === this.options.journal.current()?.hash
    )
  }

  private both(id: string, round: Round, level: Step): boolean {
    return this.valid(id, round) && at(round.step, level) && at(round.remote?.step, level)
  }

  private canSurrender(id: string, session: LinkSession, snapshot: PoolSnapshot): boolean {
    if (session.revision < poolSurrenderSince) return false
    const members = snapshot.roster.members
    return snapshot.roster.edges.some(
      ([a, b]) =>
        (members[a]!.runnerId === this.options.self && members[b]!.runnerId === id) ||
        (members[b]!.runnerId === this.options.self && members[a]!.runnerId === id),
    )
  }

  /** A saved revision or an indirect report never proves this live edge's support. */
  supportsSurrender(id: string): boolean {
    const round = this.rounds.get(id)
    const snapshot = this.options.journal.current()
    return (
      round !== undefined &&
      snapshot !== undefined &&
      this.valid(id, round) &&
      this.canSurrender(id, round.session, snapshot) &&
      round.surrender &&
      round.remote?.surrender === true
    )
  }

  replayed(id: string): boolean {
    const round = this.rounds.get(id)
    return !!round && this.both(id, round, "revoked") && !this.revokes(id)
  }

  ready(id: string, level: Step = "synced"): boolean {
    const round = this.rounds.get(id)
    if (!round || this.options.fenced() || !this.both(id, round, level)) return false
    if ((level === "revoked" || level === "synced") && this.revokes(id)) return false
    if (level !== "synced") return true
    const row = this.options.state.state(round.tx)
    return (
      !!row &&
      !!this.options.state.devicePool() &&
      round.synced === fingerprint(row) &&
      this.canRelease(row)
    )
  }

  private clear(peer: string): void {
    clearTimeout(this.rounds.get(peer)?.retry)
    this.rounds.delete(peer)
  }

  reset(): void {
    for (const peer of this.rounds.keys()) this.clear(peer)
    // Receipt proof remains valid only while every canonical state field still matches.
  }

  close(): void {
    this.closed = true
    this.reset()
    this.confirmed = undefined
  }

  sync(id: string): void {
    if (this.closed) return
    const session = this.options.session(id)
    const snapshot = this.options.journal.current()
    if (this.closed || !session?.channel.open || session.revision < 52 || !snapshot?.roster.head) {
      this.clear(id)
      return
    }
    let round = this.rounds.get(id)
    if (!round || !this.valid(id, round)) {
      this.clear(id)
      round = {
        session,
        hash: snapshot.hash,
        tx: poolNonce(),
        step: "offer",
        surrender: false,
        probed: false,
        generation: 0,
        old: new Set(),
        retired: new Set(),
        switched: undefined,
        sent: undefined,
        synced: undefined,
        rebuilt: undefined,
        sending: false,
        wake: false,
        notified: false,
        failures: 0,
        waiting: undefined,
      }
      this.rounds.set(id, round)
    }
    if (round.retry !== undefined && round.waiting === this.work(id, round)) return
    if (!round.sending && (this.options.self < id || this.begun.has(session)))
      this.pump(id, round, snapshot)
  }

  private wake(id: string, round: Round, snapshot: PoolSnapshot): void {
    round.failures = 0
    if (round.sending) round.wake = true
    else queueMicrotask(() => this.pump(id, round, snapshot))
  }

  private pump(id: string, round: Round, snapshot: PoolSnapshot): void {
    if (round.sending || !this.valid(id, round)) return
    round.sending = true
    round.wake = false
    const generation = round.generation
    const progress = this.progress(id, round)
    clearTimeout(round.retry)
    delete round.retry
    void this.advance(id, round, snapshot, generation)
      .catch(() => undefined)
      .finally(() => {
        round.sending = false
        if (!this.valid(id, round)) return
        if (round.wake || round.generation !== generation) {
          round.wake = false
          queueMicrotask(() => this.pump(id, round, snapshot))
          return
        }
        if (this.ready(id)) {
          if (!round.notified) {
            round.notified = true
            this.options.changed()
          }
          return
        }
        if (progress !== this.progress(id, round)) round.failures = 0
        const delay = Math.min(15_000 * 2 ** round.failures, 180_000)
        round.failures = Math.min(round.failures + 1, 4)
        round.waiting = this.work(id, round)
        round.retry = setTimeout(() => {
          delete round.retry
          this.sync(id)
        }, delay)
        round.retry.unref()
      })
  }

  private canRelease(row: State): boolean {
    return (
      !this.options.fenced() &&
      row.origin !== null &&
      row.epoch !== null &&
      !this.options.state.retired(row.head.slot, row.epoch) &&
      row.nextEpoch === null &&
      (this.options.tunnel.confirmed() || this.confirmed === fingerprint(row))
    )
  }

  private pending(id: string) {
    const slot = this.options.journal.current()?.roster.head?.slot
    return this.options.devices.pendingKeys(id).filter((item) => item.input.key.slot === slot)
  }

  private revokes(id: string): boolean {
    // Every current-slot revoke blocks the barrier, including one whose session is absent.
    return this.pending(id).some((item) => item.input.key.kind === "revoke")
  }

  private work(id: string, round: Round): string {
    const row = this.options.state.state(round.tx)
    return digest([
      row ? fingerprint(row) : null,
      row ? this.canRelease(row) : false,
      this.options.fenced(),
      !!this.options.state.devicePool(),
      this.options.capabilities?.(id) ?? [],
      this.pending(id).map((item) => item.input),
    ])
  }

  private progress(id: string, round: Round): string {
    return digest([
      round.step,
      round.remote?.step,
      round.sent,
      round.synced,
      round.retired.size,
      this.pending(id).map((item) => item.input),
    ])
  }

  private async advance(
    id: string,
    round: Round,
    snapshot: PoolSnapshot,
    generation: number,
  ): Promise<void> {
    const { self, store, state, delivery } = this.options
    const tx = round.tx
    const current = () =>
      this.valid(id, round) && round.generation === generation && round.tx === tx
    const send = async (input: Packet, accepted?: (answer: LinkTunnelAnswer) => void) => {
      if (!current() || input.tx !== tx) return false
      if (input.kind === "state") {
        const row = state.state(tx)
        if (
          !row ||
          !this.canRelease(row) ||
          fingerprint(row) !== fingerprint(input) ||
          !this.both(id, round, "revoked") ||
          this.revokes(id)
        )
          return false
      }
      const answer = await this.options.send(id, input)
      if (!current() || answer.result !== "kept") return false
      accepted?.(answer)
      return true
    }
    const barrier = async (phase: Exclude<Step, "offer">) => {
      if (!(await send({ kind: "barrier", tx, phase, by: self }))) return false
      round.step = phase
      return true
    }
    const capabilities = this.options.capabilities?.(id)
    const capable = this.canSurrender(id, round.session, snapshot)
    let surrender = capable && round.probed
    let announced = digest([capabilities ?? [], surrender])
    const offer = (enabled: boolean): Packet => ({
      kind: "offer",
      tx,
      roster: snapshot.roster,
      ...(enabled && { surrender: true as const }),
      ...(capabilities && { capabilities }),
    })
    if (round.step === "offer" || round.announced !== announced) {
      if (
        !(await send(offer(surrender), (answer) => {
          if (surrender || !capable) return
          round.probed =
            linkTunnelAnswer.safeParse(answer).success &&
            answer.tx === tx &&
            answer.coordinator === self &&
            answer.by === id &&
            answer.version === snapshot.roster.version &&
            answer.digest === surrenderProof(tx, self, id, snapshot.hash)
        }))
      )
        return
      if (!surrender && round.probed) {
        surrender = true
        if (!(await send(offer(true)))) return
        announced = digest([capabilities ?? [], true])
      }
      round.announced = announced
      if (round.surrender !== surrender) {
        round.surrender = surrender
        this.options.changed()
      }
    }
    if (round.step === "offer") {
      for (const drop of snapshot.drops) {
        // eslint-disable-next-line no-await-in-loop -- All drops precede the accepted barrier.
        if (!(await send({ kind: "drop", tx, hash: snapshot.hash, ...drop }))) return
      }
      if (!(await barrier("dropped"))) return
    }
    if (!this.both(id, round, "dropped")) return
    const slot = snapshot.roster.head!.slot
    for (const entry of store.queries
      .all`SELECT epoch FROM tunnel_retired WHERE slot=${slot} ORDER BY epoch`) {
      const epoch = String(entry.epoch)
      if (round.retired.has(epoch)) continue
      // eslint-disable-next-line no-await-in-loop -- Epoch denial precedes state and device enrolment.
      if (!(await send({ kind: "retire", tx, slot, epoch }))) return
      round.retired.add(epoch)
    }
    const replay = state.state(tx)
    if (replay && round.rebuilt !== fingerprint(replay)) {
      this.options.devices.rebuildKeys(id)
      round.rebuilt = fingerprint(replay)
    }
    await delivery.flush(id)
    if (!current() || this.revokes(id)) return
    if (round.step === "dropped" && !(await barrier("revoked"))) return
    if (!this.both(id, round, "revoked")) return
    this.options.observe?.(id, round.remote?.capabilities ?? [], true)
    if (!current()) return
    const row = state.state(tx)
    if (!row || this.options.fenced()) return
    const switched = digest([slot, row.version, row.enabled, row.enabledAt])
    if (round.switched !== switched) {
      if (
        !(await send({
          kind: "switch",
          tx,
          slot,
          version: row.version,
          enabled: row.enabled,
          enabledAt: row.enabledAt,
        }))
      )
        return
      round.switched = switched
    }
    // A public switch may race another setting. Read private state again at its write boundary.
    const shared = state.state(tx)
    if (!shared || !this.canRelease(shared)) return
    const proof = fingerprint(shared)
    if (round.sent !== proof) {
      if (!(await send(shared))) return
      round.sent = proof
    }
    if (!current() || !state.devicePool() || this.options.fenced()) return
    if (round.step === "synced" && round.synced === proof) return
    if (round.rebuilt !== proof) {
      this.options.devices.rebuildKeys(id)
      round.rebuilt = proof
    }
    await delivery.flush(id)
    if (
      !current() ||
      this.options.fenced() ||
      this.pending(id).length ||
      fingerprint(state.state(tx) ?? shared) !== proof
    )
      return
    if (round.step !== "synced" && !(await barrier("synced"))) return
    round.synced = proof
  }

  receive(id: string, input: Packet): LinkTunnelAnswer {
    if (this.closed) return stale
    const { journal, devices, tunnel, state, store } = this.options
    const held = journal.current()
    const session = this.options.session(id)
    if (this.closed || !held?.roster.head || !session?.channel.open || session.revision < 52)
      return stale
    const slot = held.roster.head.slot
    if (input.kind === "offer") {
      if (input.surrender === true && !this.canSurrender(id, session, held)) return stale
      const active = this.rounds.get(id)
      if (active && this.valid(id, active) && active.old.has(input.tx)) return stale
      const mismatched = () => {
        if (active?.remote?.surrender === true && this.valid(id, active)) {
          active.remote.surrender = false
          active.probed = false
          this.options.changed()
        }
        return stale
      }
      // snapshotOf supplies canonical field order; declared drops arrive in their own packets.
      try {
        if (snapshotOf(input.roster, held.drops).hash !== held.hash) return mismatched()
      } catch {
        return mismatched()
      }
      if (input.capabilities) this.options.observe?.(id, input.capabilities, false)
      this.begun.add(session)
      this.sync(id)
      const round = this.rounds.get(id)
      if (!round || !this.valid(id, round)) return pending
      if (round.old.has(input.tx)) return stale
      const answer: LinkTunnelAnswer = this.canSurrender(id, session, held)
        ? {
            ...kept,
            tx: input.tx,
            coordinator: id,
            by: this.options.self,
            version: held.roster.version,
            digest: surrenderProof(input.tx, id, this.options.self, held.hash),
          }
        : kept
      if (round.remote?.tx === input.tx) {
        round.remote.capabilities = input.capabilities
        const surrender = input.surrender === true
        if (round.remote.surrender !== surrender) {
          round.remote.surrender = surrender
          this.options.changed()
        }
        if (this.replayed(id)) this.options.observe?.(id, input.capabilities ?? [], true)
        return answer
      }
      if (round.remote) round.old.add(round.remote.tx)
      round.remote = {
        tx: input.tx,
        step: "offer",
        drops: new Map(),
        capabilities: input.capabilities,
        surrender: input.surrender === true,
      }
      round.generation += 1
      round.surrender = false
      round.probed = false
      round.step = "offer"
      round.switched = undefined
      round.sent = undefined
      round.synced = undefined
      round.rebuilt = undefined
      round.retired.clear()
      round.notified = false
      this.wake(id, round, held)
      this.options.changed()
      return answer
    }
    const round = this.rounds.get(id)
    if (!round || !this.valid(id, round) || round.remote?.tx !== input.tx) return stale
    const remote = round.remote
    if (input.kind === "drop") {
      if (
        input.slot !== slot ||
        input.hash !== held.hash ||
        !held.drops.some(
          (drop) =>
            drop.member === input.member &&
            drop.runnerId === input.runnerId &&
            drop.hostKey === input.hostKey,
        )
      )
        return stale
      remote.drops.set(input.member, {
        slot: input.slot,
        member: input.member,
        runnerId: input.runnerId,
        hostKey: input.hostKey,
      })
      return kept
    }
    if (input.kind === "barrier") {
      if (input.by !== id || steps.indexOf(input.phase) > steps.indexOf(remote.step) + 1)
        return stale
      if (
        remote.drops.size !== held.roster.drops ||
        dropHash([...remote.drops.values()]) !== held.roster.dropHash
      )
        return pending
      if (
        input.phase !== "dropped" &&
        !this.both(id, round, input.phase === "revoked" ? "dropped" : "revoked")
      )
        return pending
      if (!at(remote.step, input.phase)) {
        remote.step = input.phase
        this.wake(id, round, held)
      }
      return kept
    }
    if (!this.both(id, round, "dropped")) return pending
    if (input.kind === "retire") {
      if (input.slot !== slot) return stale
      journal.atomic(() => devices.retireKeys(slot, input.epoch))
      return kept
    }
    if (this.options.fenced()) return pending
    if (!this.both(id, round, "revoked")) return pending
    if (input.kind === "switch" && !state.local(held)) return kept
    const changed = journal.atomic(() => {
      const previous = store.tunnel.get()
      const applied = state.receive(input)
      if (applied && input.kind === "state") {
        if (input.retired) devices.retireKeys(slot, input.retired)
        if (previous?.epoch !== input.epoch || input.nextEpoch !== null)
          devices.clearKeyBinding(slot)
      }
      return applied
    })
    let proved = false
    if (input.kind === "state") {
      const local = state.state(round.tx)
      if (local && fingerprint(local) === fingerprint(input)) {
        proved = this.confirmed !== fingerprint(local)
        this.confirmed = fingerprint(local)
      }
    }
    if (changed) {
      store.tunnel.notify()
      tunnel.reload()
      round.notified = false
    }
    if (changed || proved) for (const [other, entry] of this.rounds) this.wake(other, entry, held)
    return kept
  }
}
