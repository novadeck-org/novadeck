import type { AgentName, OwedWakes } from "@novadeck/protocol"
import { Latest } from "@novadeck/wire/server"

import { logs } from "../log.js"
import type { Messaging } from "../messaging/messaging.js"
import { tellApproved, withoutTurns } from "./interrupted.js"
import type { Record } from "./record.js"
import type { AgentTurn } from "./saved-terminals.js"

const log = logs.for("terminals")

/**
 * How long Novadeck may have been gone for the person to be asked whether the agents it cut
 * short carry on, in milliseconds. Gone longer, they rest until someone needs them: the work
 * may be past, and waking an agent spends the person's tokens.
 */
export const askWithinMs = 45 * 60_000

/** A wake owed as the runner starts: what the stop cut short, or, with no turn, messages alone. */
export type OwedWake = { readonly agent: AgentName; readonly turn?: AgentTurn }

export type WakeAsksHost = {
  readonly messaging: () => Pick<Messaging, "quiet" | "unquiet" | "notice">
  /** The terminal's record, if the runner holds one. */
  readonly record: (terminalId: string) => Record | undefined
  /** Forgets what the terminal's agents were doing, so nothing carries them on later. */
  readonly forgetTurns: (terminalId: string) => void
  readonly wake: (terminalId: string) => void
}

/**
 * The sleepers owed a wake as the runner started, until the person says which to wake. One not
 * woken forgets the turn that was cut, so opening it later resumes its session and tells it
 * nothing; messages sent before the answer wait there, and wake it no more. A runner that stops
 * before an answer leaves the turns of those still asleep saved, so the next asks again.
 */
export class WakeAsks {
  private readonly pending = new Map<string, OwedWake>()
  /** Those left asleep whose shell may be starting meanwhile, from the row as it was before. */
  private readonly declined = new Set<string>()
  private readonly readers = new Set<Latest<OwedWakes>>()
  private closed = false

  constructor(private readonly host: WakeAsksHost) {}

  /** Takes what is owed, with how long Novadeck was gone; null where nothing says, as if long. */
  begin(owed: ReadonlyMap<string, OwedWake>, away: number | null, now = Date.now()): void {
    if (owed.size === 0) return
    const ask = away !== null && away <= askWithinMs
    for (const [id, wake] of owed) {
      // While it is asked about, only the person's own message wakes it.
      this.host.messaging().quiet(id, ask ? Number.POSITIVE_INFINITY : now)
      if (ask) this.pending.set(id, wake)
      else this.host.forgetTurns(id)
    }
    log.info("wakes.owed", "Agents were cut short when Novadeck stopped.", {
      data: { agents: owed.size, away, asked: ask },
    })
  }

  has(terminalId: string): boolean {
    return this.pending.has(terminalId)
  }

  list(): OwedWakes {
    return Array.from(this.pending, ([terminalId, { agent, turn }]) => ({
      terminalId,
      agent,
      why: turn ?? "messages",
    }))
  }

  /** The person's answer for the terminals it names; one no longer asked about is ignored. */
  answer(terminalIds: readonly string[], wake: boolean, now = Date.now()): void {
    let any = false
    for (const id of terminalIds) {
      const owed = this.pending.get(id)
      if (!owed) continue
      any = true
      this.pending.delete(id)
      if (wake) this.approve(id, owed)
      else this.decline(id, now)
    }
    if (any) this.changed()
  }

  private decline(terminalId: string, now: number): void {
    const record = this.host.record(terminalId)
    if (!record) {
      this.host.messaging().quiet(terminalId, now)
      this.host.forgetTurns(terminalId)
      this.declined.add(terminalId)
      return
    }
    // Opened meanwhile. Once its session is bound, its turn is this runner's; until then it
    // still holds the one that was cut.
    if (record.bound) return
    this.letGo(record)
    this.host.forgetTurns(terminalId)
  }

  private letGo(record: Pick<Record, "agents" | "changed">): void {
    const agents = withoutTurns(record.agents)
    if (agents === record.agents) return
    record.agents = agents
    record.changed = true
  }

  private approve(terminalId: string, { turn }: OwedWake): void {
    const messaging = this.host.messaging()
    messaging.unquiet(terminalId)
    const record = this.host.record(terminalId)
    if (!record) this.host.wake(terminalId)
    else if (turn) tellApproved(record, turn, messaging)
  }

  /**
   * The terminal's shell started: its messages go as any. Opened before the person answered, its
   * agent isn't told to carry on until they do.
   */
  started(record: Pick<Record, "summary" | "resumeTurn" | "agents" | "changed">): void {
    const { id } = record.summary
    this.host.messaging().unquiet(id)
    const declined = this.declined.delete(id)
    if (declined || this.pending.has(id)) record.resumeTurn = undefined
    if (declined) this.letGo(record)
  }

  /** The terminal closed, or rests no more: nothing to ask. */
  forget(terminalId: string): void {
    this.host.messaging().unquiet(terminalId)
    this.declined.delete(terminalId)
    if (this.pending.delete(terminalId)) this.changed()
  }

  /** What is asked now, then again with each change, until `signal` or the runner stops. */
  async *watch(signal?: AbortSignal): AsyncGenerator<OwedWakes> {
    const reader = new Latest<OwedWakes>()
    this.readers.add(reader)
    reader.push(this.list())
    const abort = () => reader.finish()
    signal?.addEventListener("abort", abort, { once: true })
    if (this.closed || signal?.aborted) reader.finish()
    try {
      while (true) {
        // eslint-disable-next-line no-await-in-loop -- Lists are delivered in order.
        const next = await reader.next()
        if (next === undefined) return
        yield next
      }
    } finally {
      signal?.removeEventListener("abort", abort)
      reader.finish()
      this.readers.delete(reader)
    }
  }

  /** The runner is stopping: what waits stays saved, for the next to ask. */
  close(): void {
    this.closed = true
    for (const reader of this.readers) reader.finish()
    this.readers.clear()
  }

  private changed(): void {
    const list = this.list()
    for (const reader of this.readers) reader.push(list)
  }
}
