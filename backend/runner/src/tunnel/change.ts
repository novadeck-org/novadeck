import { performance } from "node:perf_hooks"

import {
  linkTunnelAnswer,
  poolRevokes,
  poolRecoverySince,
  poolSurrenderSince,
  type LinkTunnelAnswer,
  type LinkTunnelPayload,
  type PoolDeviceRevoke,
  type PoolHandoffReceipt,
} from "@novadeck/protocol"

import { isSurrender, proposalDigest, type PoolPlan } from "./graph.js"
import {
  handoffReceiptMatches,
  revokeSummary,
  type HandoffContext,
  type PoolHandoffs,
} from "./handoff.js"
import type { PoolJournal, PoolWork } from "./journal.js"

type Prepare = LinkTunnelPayload<"prepare">
type ChangeInput = LinkTunnelPayload<"prepare" | "commit" | "abort" | "status">
type Ref = { readonly tx: string; readonly coordinator: string }
type Vote = {
  readonly revokes: { readonly count: number; readonly hash: string }
  readonly handoff: PoolHandoffReceipt | null
}

export type PoolChangesOptions = {
  readonly runner: string
  readonly now?: () => number
  readonly send: (to: string, input: ChangeInput) => Promise<LinkTunnelAnswer>
  /** Runtime verifies the authenticated route, complete staged transition and current input. */
  readonly validate: (peer: string, input: Prepare) => PoolPlan
  readonly validPath: (plan: PoolPlan, tx: string) => boolean
  readonly context: (work: PoolWork, voter: string) => HandoffContext
  readonly pending: (slot: string) => readonly PoolDeviceRevoke[]
  /** On unchanged input, real revokes are durably queued on ordinary routes and acknowledged. */
  readonly abortDrained?: (work: PoolWork) => boolean
  /** Capture the exact credentials in the vote transaction, before the first network effect. */
  readonly retain?: (work: PoolWork) => void
  readonly fence: (work: PoolWork, uncertain: boolean) => void
  /** Synchronous database work, including roster installation and credential/route fencing. */
  readonly apply: (work: PoolWork) => void
  readonly resume: (work: PoolWork) => void
  readonly progressed?: (tx: string) => void
  readonly currentVersion?: () => string | undefined
}

const revision = poolSurrenderSince
const retryMs = 15_000
const deadlineMs = 60_000
const decided = (work: PoolWork): work is PoolWork & { readonly phase: "committed" | "aborted" } =>
  work.phase === "committed" || work.phase === "aborted"
const compare = (a: Ref, b: Ref): number =>
  Buffer.compare(Buffer.from(a.tx, "base64url"), Buffer.from(b.tx, "base64url")) ||
  (a.coordinator < b.coordinator ? -1 : a.coordinator > b.coordinator ? 1 : 0)

/** A durable vote never times itself out. Only its coordinator chooses a deadline decision. */
export class PoolChanges {
  private readonly now: () => number
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly deadlines = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly started = new Map<string, number>()
  private readonly driving = new Set<string>()
  private readonly requested = new Set<string>()
  private readonly waiters = new Map<string, ((answer: LinkTunnelAnswer) => void)[]>()
  private closed = false

  constructor(
    private readonly journal: PoolJournal,
    private readonly handoffs: PoolHandoffs,
    private readonly options: PoolChangesOptions,
  ) {
    this.now = options.now ?? (() => performance.now())
  }

  coordinate(tx: string, plan: PoolPlan): LinkTunnelAnswer {
    const input: Prepare = {
      kind: "prepare",
      tx,
      coordinator: this.options.runner,
      to: this.options.runner,
      digest: proposalDigest(tx, this.options.runner, plan.proposal),
      proposal: plan.proposal,
      ...(isSurrender(plan) && { surrender: true }),
    }
    return this.receive(this.options.runner, input)
  }

  wait(tx: string): Promise<LinkTunnelAnswer> {
    const work = this.journal.work(tx)
    if (work === undefined) return Promise.resolve({ result: "conflict" })
    if (decided(work)) return Promise.resolve(this.answer(work))
    if (this.closed) return Promise.resolve({ result: "pending" })
    return new Promise((resolve) =>
      this.waiters.set(tx, [...(this.waiters.get(tx) ?? []), resolve]),
    )
  }

  /** Wrap in the outer Forget transaction that installs the fresh slot and local cleanup. */
  leaveForForget(tx: string): void {
    this.journal.atomic(() => {
      const work = this.journal.work(tx)
      if (
        work === undefined ||
        work.revision > revision ||
        work.coordinator === this.options.runner
      )
        throw new Error("Only an understood uncertain voter can leave through Forget.")
      if (work.metadata.leftForForget === true) return
      if (decided(work)) throw new Error("A decided change cannot leave as an uncertain voter.")
      this.handoffs.freeze(this.options.context(work, this.options.runner), "final")
      this.journal.save({ ...work, pending: [this.options.runner] })
      const departed = this.journal.leaveForForget(tx)
      this.journal.afterCommit(() => {
        const timer = this.deadlines.get(tx)
        if (timer !== undefined) clearTimeout(timer)
        this.deadlines.delete(tx)
        this.started.delete(tx)
        this.options.fence(departed, true)
        this.kick(tx)
      })
    })
  }

  /** The authenticated probe supplies the floor only when no vote has been recorded. */
  receive(
    peer: string,
    input: ChangeInput,
    rejectRevision: number = poolRecoverySince,
  ): LinkTunnelAnswer {
    if (this.closed || input.to !== this.options.runner) return { result: "conflict" }
    const rejected = this.journal.rejected(input.tx)
    if (rejected !== undefined) {
      if (rejected.coordinator !== input.coordinator || rejected.digest !== input.digest)
        return { result: "conflict" }
      if (rejected.revision > revision) return { result: "outdated" }
      return input.kind === "prepare" ? { result: "conflict" } : this.unknown(input)
    }
    const work = this.journal.work(input.tx)
    if (
      work !== undefined &&
      (work.coordinator !== input.coordinator || work.digest !== input.digest)
    )
      return { result: "conflict" }
    if (work !== undefined && work.revision > revision) return { result: "outdated" }
    if (work === undefined && rejectRevision > revision) return { result: "outdated" }
    if (input.kind === "prepare") return this.prepare(peer, input, work)
    if (work === undefined) {
      if (input.kind === "abort")
        this.journal.reject(input.tx, input.coordinator, input.digest, rejectRevision)
      return this.unknown(input)
    }
    const plan = this.planOf(work)
    if (!plan.participants.includes(peer)) return { result: "conflict" }
    if (input.kind === "status") {
      if (input.contender !== undefined && !decided(work)) this.contender(work, input.contender)
      else if (!decided(work) && work.coordinator === this.options.runner) this.kick(work.tx)
      return this.answer(this.journal.work(work.tx)!)
    }
    const phase = input.kind === "commit" ? "committed" : "aborted"
    if (
      phase === "committed" &&
      !decided(work) &&
      work.metadata.leftForForget !== true &&
      this.handoffs.evidence(this.options.context(work, this.options.runner)) === undefined
    )
      return this.answer(work)
    if (decided(work)) {
      if (work.phase !== phase) return { result: "conflict" }
      if (work.pending.length) this.kick(work.tx)
      return this.answer(work)
    }
    if (work.coordinator === this.options.runner && peer !== this.options.runner)
      return { result: "conflict" }
    this.decide(work, phase)
    this.kick(work.tx)
    return this.answer(this.journal.work(work.tx)!)
  }

  /** Restore every fence before starting any network work. Coordinator restart aborts no-decision work. */
  recover(): void {
    if (this.closed) return
    const work = this.journal.outstanding()
    for (const held of work) {
      if (!decided(held) || held.revision > revision || held.metadata.leftForForget === true)
        this.options.fence(held, true)
    }
    for (const held of work) {
      if (held.revision > revision) continue
      if (held.metadata.leftForForget === true) {
        if (held.pending.length > 0) this.kick(held.tx)
        continue
      }
      if (!decided(held) && held.coordinator === this.options.runner) this.decide(held, "aborted")
      else if (!decided(held)) this.arm(held, true)
      this.kick(held.tx)
    }
  }

  close(): void {
    this.closed = true
    for (const timer of [...this.timers.values(), ...this.deadlines.values()]) clearTimeout(timer)
    this.timers.clear()
    this.deadlines.clear()
    this.started.clear()
    for (const waiters of this.waiters.values())
      for (const resolve of waiters) resolve({ result: "pending" })
    this.waiters.clear()
  }

  /** Reconnects may drive the same immutable proposal immediately. One driver per change. */
  async advance(tx: string): Promise<void> {
    if (this.closed) return
    if (this.driving.has(tx)) {
      this.requested.add(tx)
      return
    }
    this.driving.add(tx)
    const wasDecided = this.journal.work(tx)?.phase
    try {
      const work = this.journal.work(tx)
      if (work === undefined || work.revision > revision) return
      if (work.metadata.leftForForget === true && !decided(work)) await this.deliverDeparture(work)
      else if (decided(work)) await this.deliverDecision(work)
      else if (work.coordinator === this.options.runner) await this.collect(work)
      else await this.follow(work)
    } finally {
      this.driving.delete(tx)
      if (this.requested.delete(tx)) this.kick(tx)
      const held = this.closed ? undefined : this.journal.work(tx)
      if (
        held !== undefined &&
        decided(held) &&
        (wasDecided === "preparing" || wasDecided === "prepared")
      )
        this.kick(tx)
      if (
        !this.closed &&
        held !== undefined &&
        held.revision <= revision &&
        ((!decided(held) && held.metadata.leftForForget !== true) || held.pending.length > 0)
      )
        this.retry(tx)
    }
  }

  private prepare(peer: string, input: Prepare, existing?: PoolWork): LinkTunnelAnswer {
    if (existing !== undefined) {
      if (!this.planOf(existing).participants.includes(peer)) return { result: "conflict" }
      if (existing.metadata.leftForForget === true) return { result: "stale" }
      this.kick(existing.tx)
      return this.answer(existing)
    }
    const local = this.journal.current()
    const departed = this.journal
      .outstanding()
      .find(
        (work) =>
          work.metadata.leftForForget === true &&
          this.options.context(work, this.options.runner).slot ===
            (local?.roster.head?.slot ?? null) &&
          (local?.roster.head !== null || work.input === local?.roster.version),
      )
    if (departed !== undefined && input.proposal.action !== "forget")
      return { result: "conflict", held: { tx: departed.tx, coordinator: departed.coordinator } }
    const held = this.journal.locked()
    if (held !== undefined) {
      if (held.revision > revision) return { result: "outdated" }
      if (held.revision <= revision)
        this.contender(held, { tx: input.tx, coordinator: input.coordinator })
      return { result: "conflict", held: { tx: held.tx, coordinator: held.coordinator } }
    }
    let work: PoolWork
    try {
      work = this.journal.atomic(() => {
        const plan = this.options.validate(peer, input)
        if (
          proposalDigest(input.tx, input.coordinator, plan.proposal) !== input.digest ||
          JSON.stringify(plan.proposal) !== JSON.stringify(input.proposal) ||
          !plan.participants.includes(this.options.runner) ||
          !plan.participants.includes(peer) ||
          !this.options.validPath(plan, input.tx)
        )
          throw new Error("The prepared paths changed.")
        const before = plan.before.find((snapshot) =>
          snapshot.roster.members.some((member) => member.runnerId === this.options.runner),
        )
        if (before === undefined) throw new Error("The voter has no input version.")
        const candidate: PoolWork = {
          tx: input.tx,
          coordinator: input.coordinator,
          digest: input.digest,
          revision: isSurrender(plan) ? poolSurrenderSince : poolRecoverySince,
          input: before.roster.version,
          phase: "preparing",
          proposal: plan.proposal,
          tree: plan.tree,
          pending: plan.participants,
          metadata: { votes: {} },
        }
        this.journal.begin(candidate)
        // Recheck the transition with the durable lock held, inside the same transaction.
        this.options.validate(peer, input)
        const context = this.options.context(candidate, this.options.runner)
        this.handoffs.freeze(
          context,
          "vote",
          context.slot === null ? [] : this.options.pending(context.slot),
        )
        this.options.retain?.(candidate)
        this.journal.afterCommit(() => this.options.fence(candidate, false))
        return candidate
      })
    } catch (error) {
      const saved = this.journal.work(input.tx)
      if (
        saved === undefined ||
        saved.coordinator !== input.coordinator ||
        saved.digest !== input.digest
      ) {
        const result =
          error !== null && typeof error === "object" && "result" in error
            ? error.result
            : undefined
        return {
          result:
            result === "pending" || result === "outdated" || result === "full"
              ? result
              : "conflict",
        }
      }
      // afterCommit can fail after the vote and its lock are durable. Keep driving that vote.
      work = saved
    }
    if (!decided(work)) this.arm(work)
    this.kick(work.tx)
    return this.answer(work)
  }

  /** Rehydrate bounded, separately staged snapshots; the work never duplicates their pages. */
  planOf(work: PoolWork): PoolPlan {
    const load = (hash: string) => {
      const snapshot = this.journal.snapshot(work.tx, hash)
      if (snapshot === undefined) throw new Error("A pool change lost its staged snapshot.")
      return snapshot
    }
    const before = work.proposal.before.map(load)
    const after = work.proposal.after.map(load)
    const previous = new Set(
      before.flatMap((snapshot) => snapshot.drops.map((drop) => `${drop.slot}:${drop.member}`)),
    )
    return {
      proposal: work.proposal,
      before,
      after,
      participants: work.proposal.participants,
      tree: work.tree,
      drops: after
        .flatMap((snapshot) => snapshot.drops)
        .filter((drop) => !previous.has(`${drop.slot}:${drop.member}`)),
    }
  }

  private answer(work: PoolWork): LinkTunnelAnswer {
    const context = this.options.context(work, this.options.runner)
    const evidence = this.handoffs.evidence(context, decided(work) ? "final" : "vote")
    const result = decided(work) ? work.phase : evidence === undefined ? "pending" : "prepared"
    return {
      result,
      tx: work.tx,
      coordinator: work.coordinator,
      digest: work.digest,
      by: this.options.runner,
      version: work.input,
      ...(evidence !== undefined ? evidence : {}),
      ...(decided(work) ? { revokes: this.handoffs.summary(context, "final") } : {}),
    }
  }

  private unknown(input: ChangeInput): LinkTunnelAnswer {
    return {
      result: "unknown",
      tx: input.tx,
      coordinator: input.coordinator,
      digest: input.digest,
      by: this.options.runner,
      version: null,
    }
  }

  private arm(work: PoolWork, uncertain = false): void {
    if (this.deadlines.has(work.tx)) return
    this.started.set(work.tx, this.now())
    if (uncertain) return
    this.deadlines.set(
      work.tx,
      setTimeout(() => {
        this.deadlines.delete(work.tx)
        const held = this.journal.work(work.tx)
        if (this.closed || held === undefined || decided(held)) return
        try {
          if (held.coordinator === this.options.runner) this.decide(held, "aborted")
          else this.options.fence(held, true)
        } catch {
          // A storage/effect failure preserves the durable vote; retry without releasing service.
          this.retry(held.tx)
        }
        this.kick(held.tx)
      }, deadlineMs),
    )
  }

  kick(tx: string): void {
    queueMicrotask(() => {
      if (!this.closed) void this.advance(tx).catch(() => this.retry(tx))
    })
  }

  private retry(tx: string): void {
    if (this.closed || this.timers.has(tx)) return
    this.timers.set(
      tx,
      setTimeout(() => {
        this.timers.delete(tx)
        this.kick(tx)
      }, retryMs),
    )
  }

  private vote(work: PoolWork, by: string, answer: LinkTunnelAnswer): Vote | undefined {
    const checked = linkTunnelAnswer.safeParse(answer)
    if (!checked.success || answer.result !== "prepared" || !this.matches(work, by, answer))
      return undefined
    const summary = poolRevokes.safeParse(answer.revokes)
    if (!summary.success) return undefined
    const context = this.options.context(work, by)
    if (context.slot === null)
      return summary.data.count === 0 &&
        summary.data.hash === revokeSummary([]).hash &&
        answer.handoff === null
        ? { revokes: summary.data, handoff: null }
        : undefined
    const expected = {
      tx: work.tx,
      digest: work.digest,
      slot: context.slot,
      voter: by,
      recipient: context.recipient!,
      phase: "vote" as const,
      ...summary.data,
    }
    return handoffReceiptMatches(answer.handoff, expected)
      ? { revokes: summary.data, handoff: answer.handoff }
      : undefined
  }

  private matches(work: PoolWork, by: string, answer: LinkTunnelAnswer): boolean {
    const version = this.planOf(work).before.find((snapshot) =>
      snapshot.roster.members.some((member) => member.runnerId === by),
    )?.roster.version
    return (
      answer.tx === work.tx &&
      answer.coordinator === work.coordinator &&
      answer.digest === work.digest &&
      answer.by === by &&
      answer.version === version
    )
  }

  private unknownMatches(work: PoolWork, by: string, answer: LinkTunnelAnswer): boolean {
    return (
      linkTunnelAnswer.safeParse(answer).success &&
      Object.keys(answer).length === 6 &&
      answer.result === "unknown" &&
      answer.tx === work.tx &&
      answer.coordinator === work.coordinator &&
      answer.digest === work.digest &&
      answer.by === by &&
      answer.version === null
    )
  }

  private async collect(work: PoolWork): Promise<void> {
    if (
      this.now() - this.started.get(work.tx)! >= deadlineMs ||
      !this.options.validPath(this.planOf(work), work.tx)
    ) {
      this.decide(work, "aborted")
      return
    }
    const context = this.options.context(work, this.options.runner)
    const replies = await Promise.all(
      this.planOf(work).participants.map(async (by) => {
        const answer =
          by === this.options.runner
            ? this.answer(this.journal.work(work.tx)!)
            : await this.options
                .send(by, {
                  kind: "prepare",
                  tx: work.tx,
                  coordinator: work.coordinator,
                  to: by,
                  digest: work.digest,
                  proposal: work.proposal,
                  ...(work.revision === poolSurrenderSince && { surrender: true }),
                })
                .catch(() => ({ result: "pending" as const }))
        return { by, answer }
      }),
    )
    // A remote recipient must first install the proposal so it can authenticate this batch.
    if (this.closed || decided(this.journal.work(work.tx)!)) return
    if (context.slot !== null) {
      await this.handoffs.deliver(work.tx, context.slot, this.options.runner, "vote")
      if (this.closed) return
      const local = replies.find((r) => r.by === this.options.runner)
      if (local) local.answer = this.answer(this.journal.work(work.tx)!)
    }
    let held = this.journal.work(work.tx)!
    if (decided(held)) return
    const votes = { ...(held.metadata.votes as Record<string, Vote>) }
    for (const { by, answer } of replies) {
      if (
        answer.result === "conflict" &&
        answer.held !== undefined &&
        compare(work, answer.held) > 0
      ) {
        this.decide(held, "aborted")
        return
      }
      const vote = this.vote(held, by, answer)
      if (vote !== undefined) votes[by] = vote
    }
    held = {
      ...held,
      phase: votes[this.options.runner] === undefined ? held.phase : "prepared",
      metadata: { ...held.metadata, votes },
    }
    this.journal.save(held)
    if (this.planOf(held).participants.every((by) => votes[by] !== undefined)) {
      this.decide(
        held,
        this.now() - this.started.get(work.tx)! < deadlineMs &&
          this.options.validPath(this.planOf(held), held.tx)
          ? "committed"
          : "aborted",
      )
      this.kick(work.tx)
    }
  }

  private async follow(work: PoolWork): Promise<void> {
    const context = this.options.context(work, this.options.runner)
    if (context.slot !== null)
      await this.handoffs.deliver(work.tx, context.slot, this.options.runner, "vote")
    if (this.closed) return
    const held = this.journal.work(work.tx)!
    if (decided(held)) return
    const preparedNow = this.handoffs.evidence(context) !== undefined && held.phase === "preparing"
    if (preparedNow) this.journal.save({ ...held, phase: "prepared" })
    const contender = held.metadata.contender as Ref | undefined
    const uncertain =
      this.now() - this.started.get(work.tx)! >= deadlineMs || !this.deadlines.has(work.tx)
    // A coordinator which got pending can now retry prepare for the durable vote.
    if (!preparedNow && !uncertain && contender === undefined) return
    const answer = await this.options
      .send(work.coordinator, {
        kind: "status",
        tx: work.tx,
        coordinator: work.coordinator,
        to: work.coordinator,
        digest: work.digest,
        ...(contender !== undefined && { contender }),
      })
      .catch(() => ({ result: "pending" as const }))
    if (this.closed) return
    const current = this.journal.work(work.tx)!
    if (decided(current) || !linkTunnelAnswer.safeParse(answer).success) return
    if (
      (answer.result === "committed" || answer.result === "aborted") &&
      this.matches(current, work.coordinator, answer)
    )
      this.decide(current, answer.result)
    else if (this.unknownMatches(current, work.coordinator, answer)) this.decide(current, "aborted")
  }

  private contender(work: PoolWork, contender: Ref): void {
    if (decided(work) || compare(contender, work) >= 0) return
    if (work.coordinator === this.options.runner) {
      if (contender.coordinator === this.options.runner) return
      this.decide(work, "aborted")
      this.kick(work.tx)
    } else {
      this.journal.save({ ...work, metadata: { ...work.metadata, contender } })
      this.kick(work.tx)
    }
  }

  private decide(work: PoolWork, phase: "committed" | "aborted"): void {
    const current = this.journal.work(work.tx)!
    if (decided(current)) return
    this.journal.atomic(() => {
      const context = this.options.context(current, this.options.runner)
      const local = this.journal.current()
      if (
        phase === "committed" &&
        current.metadata.leftForForget !== true &&
        ((this.options.currentVersion?.() ?? local?.roster.version) !== current.input ||
          (local?.roster.head?.slot ?? null) !== context.slot)
      )
        throw new Error("The committed input version has a successor or a different slot.")
      this.handoffs.freeze(context, "final")
      const next: PoolWork = {
        ...current,
        phase,
        pending:
          current.metadata.leftForForget === true
            ? [this.options.runner]
            : this.planOf(current).participants,
        metadata: { ...current.metadata, applied: current.metadata.leftForForget !== true },
      }
      this.journal.save(next)
      if (phase === "committed" && current.metadata.leftForForget !== true) this.options.apply(next)
      this.journal.afterCommit(() => {
        const timer = this.deadlines.get(next.tx)
        if (timer !== undefined) clearTimeout(timer)
        this.deadlines.delete(next.tx)
        this.started.delete(next.tx)
        const answer = this.answer(next)
        for (const resolve of this.waiters.get(next.tx) ?? []) resolve(answer)
        this.waiters.delete(next.tx)
        if (current.metadata.leftForForget !== true) this.options.resume(next)
      })
    })
  }

  private async deliverDeparture(work: PoolWork): Promise<void> {
    const context = this.options.context(work, this.options.runner)
    if (context.slot !== null)
      await this.handoffs.deliver(work.tx, context.slot, this.options.runner, "final")
    if (this.closed || !this.handoffs.complete(context)) return
    const current = this.journal.work(work.tx)!
    this.journal.save({
      ...current,
      pending: current.pending.filter((by) => by !== this.options.runner),
    })
  }

  private finalDrained(work: PoolWork, context: HandoffContext): boolean {
    if (this.handoffs.complete(context)) return true
    if (work.phase !== "aborted" || work.metadata.leftForForget === true) return false
    const input = this.planOf(work).before.find((snapshot) =>
      snapshot.roster.members.some((member) => member.runnerId === this.options.runner),
    )
    if (input === undefined || this.journal.current()?.hash !== input.hash) return false
    const vote = this.handoffs.summary(context, "vote")
    const final = this.handoffs.summary(context, "final")
    if (vote === undefined || final === undefined) return false
    return (vote.count === 0 && final.count === 0) || this.options.abortDrained?.(work) === true
  }

  private async deliverDecision(work: PoolWork): Promise<void> {
    const context = this.options.context(work, this.options.runner)
    if (context.slot !== null)
      await this.handoffs.deliver(work.tx, context.slot, this.options.runner, "final")
    if (this.closed) return
    const done = new Set<string>()
    const unknown = new Set<string>()
    if (this.finalDrained(work, context)) done.add(this.options.runner)
    if (work.coordinator === this.options.runner) {
      await Promise.all(
        work.pending
          .filter((by) => by !== this.options.runner)
          .map(async (by) => {
            const answer = await this.options
              .send(by, {
                kind: work.phase === "committed" ? "commit" : "abort",
                tx: work.tx,
                coordinator: work.coordinator,
                to: by,
                digest: work.digest,
              })
              .catch(() => ({ result: "pending" as const }))
            if (this.closed) return
            if (answer.result === work.phase && this.matches(work, by, answer)) done.add(by)
            else if (work.phase === "aborted" && this.unknownMatches(work, by, answer))
              unknown.add(by)
          }),
      )
    } else for (const by of work.pending) if (by !== this.options.runner) done.add(by)
    if (this.closed) return
    const current = this.journal.work(work.tx)!
    // A prepared vote may have been recorded while these replies were in flight.
    for (const by of unknown) if (!Object.hasOwn(current.metadata.votes ?? {}, by)) done.add(by)
    this.journal.save({ ...current, pending: current.pending.filter((by) => !done.has(by)) })
    if (current.pending.some((by) => done.has(by))) this.options.progressed?.(current.tx)
  }
}
