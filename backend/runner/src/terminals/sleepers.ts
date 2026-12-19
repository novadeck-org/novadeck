import { existsSync } from "node:fs"

import {
  agentSessionId,
  isAgentName,
  type AgentName,
  type TerminalSummary,
} from "@novadeck/protocol"

import { withoutLaunch } from "../harnesses/bindings.js"
import { harnesses } from "../harnesses/registry.js"
import { logs } from "../log.js"
import type { Inbox } from "../messaging/inbox.js"
import { agentLabel } from "../messaging/messages.js"
import type { Messaging } from "../messaging/messaging.js"
import { standingDone } from "../messaging/peers.js"
import type { PeerRecord } from "./peers-host.js"
import type { Record } from "./record.js"
import { novaOffReason, stuckReason, wakeRefusal, type Claims } from "./resumes.js"
import type { ListedTerminal } from "./saved-terminals.js"
import type { Saves } from "./saving.js"
import { StoreTurns } from "./store-turns.js"
import { savedSummaryOf, type AgentSummary } from "./summary.js"
import { WakeAsks, type OwedWake } from "./wake-asks.js"

const log = logs.for("terminals")

/**
 * How long the person's keys are dropped while a woken shell has not yet read its resume
 * command, in milliseconds: a slow rc file can't lock the terminal for longer.
 */
export const keysHeldMs = 10_000

/**
 * How long a wake waits for a client to create the terminal before the runner does it
 * itself, in milliseconds: a client's own `create`s come a few at a time (the adapter's
 * start throttle), and there may be no window at all, as on macOS after the last one closed.
 */
export const graceMs = 5_000

/** How many creates of its own the runner has under way at once, and the gap between starts. */
export const aloneLimit = 3
export const aloneGapMs = 150

/** How each harness's connection changes, as `Harnesses` follows it (`harnesses/service.ts`). */
export type Connections = {
  /**
   * Whether the harness was found disconnected at its last look, read without looking again:
   * an agent of it put to sleep now couldn't be woken.
   */
  readonly disconnected: (agent: AgentName) => boolean
  /** Agents of the harness sleep that can't be woken, as it isn't connected: the person is told. */
  readonly strand: (agent: AgentName) => void
  /**
   * Follows each change of a harness's connection, `lost` where it went outside Novadeck;
   * returns its end.
   */
  readonly follow: (
    listener: (change: {
      readonly agent: AgentName
      readonly connected: boolean
      readonly lost: boolean
    }) => void,
  ) => () => void
}

export type SleepersHost = {
  readonly messaging: () => Messaging
  readonly saves: () => Saves
  readonly inbox: () => Inbox
  readonly claims: () => Claims
  /** Whether Novadeck is connected to the harness, whose sessions it may resume. */
  readonly connected: (agent: AgentName) => Promise<boolean>
  /** How each harness's connection changes; none is ever found disconnected when omitted. */
  readonly connections?: Connections
  /** Whether shells here can run a resume command: with the integration, and no custom arguments. */
  readonly resumes: () => boolean
  /** The project a session belongs to; undefined when the session is gone. */
  readonly projectOf: (sessionId: string) => string | undefined
  /** The runner holds a record of the terminal, running or exited. */
  readonly held: (terminalId: string) => boolean
  /** The terminal was closed in this runner's lifetime. */
  readonly closed: (terminalId: string) => boolean
  /** The terminal's record, if the runner holds one. */
  readonly record: (terminalId: string) => Record | undefined
  readonly stopping: () => boolean
  /**
   * How long Novadeck was gone before this runner, in milliseconds; null where nothing says,
   * which counts as long.
   */
  readonly away: () => number | null
  /** Starts the terminal's shell resuming its agent, as a client's restore does. */
  readonly create: (row: ListedTerminal, agent: AgentName) => Promise<unknown>
  /** Whether an agent's session could be restored from History if its terminal closed (`ClosedTerminals.restorable`). */
  readonly restorable: (agent: AgentName, sessionId: string, settled: boolean) => Promise<boolean>
  /** Tells every watcher of a terminal kept only as saved. */
  readonly changed: (row: ListedTerminal) => void
  /** The terminal is not a sleeper any more and was not started: its message watchers end. */
  readonly ended: (terminalId: string) => void
}

/** The agent a saved terminal's last program was, if it was one (the sampler names an npm Codex `codex`). */
const programAgent = (
  row: Pick<ListedTerminal, "lastProgram" | "agents">,
): AgentName | undefined => {
  const program = row.lastProgram
  return isAgentName(program) ? program : undefined
}

/** A sleeper as the agent layer reads a terminal: its saved row, shaped as a record's half. */
export type Sleeper = PeerRecord & { readonly summary: AgentSummary }

/**
 * Terminals whose agents sleep: saved, no process, their session resting in messaging
 * (`Messaging.rest`) until someone needs them. Messaging holds who rests where; this holds
 * which of them are being woken, and what a wake asks of the terminal it starts.
 */
export class Sleepers {
  /** The turns of Novadeck's own stops and wakes of an agent that shares its store. */
  readonly turns = new StoreTurns()
  /** The terminals whose wake is wanted: their `create` is expected, so they are not asleep. */
  private readonly wakes = new Set<string>()
  /** Wakes being judged, so each is asked once; settles with why it was refused, if it was. */
  private readonly judging = new Map<string, Promise<string | undefined>>()
  /** The grace of each wake that waits for a client's `create`: one timer for each terminal. */
  private readonly timers = new Map<string, NodeJS.Timeout>()
  /** The gaps between the runner's own creates. */
  private readonly gaps = new Set<{ readonly timer: NodeJS.Timeout; readonly end: () => void }>()
  /** The terminals a `create` is under way for, a wake's or a restore's, so none is doubled. */
  private readonly creating = new Set<string>()
  /** The records the runner started itself, which no client's `create` has met yet. */
  private readonly alones = new WeakSet<Record>()
  /** Whether each sleeper's session could be restored if its terminal closed, as History judged it. */
  private readonly restorables = new Map<string, boolean>()
  /** The session of each terminal rested here, to find its row. */
  private readonly sessions = new Map<string, string>()
  /**
   * The sleepers a wake was refused for as their agent's harness isn't connected, by that
   * agent: their messages wait, and a wake is asked again once it is (`connected`).
   */
  private readonly stuck = new Map<string, AgentName>()
  /** The runner's own creates under way, and those waiting for a place among them. */
  private starting = 0
  private readonly queued: (() => void)[] = []
  private stopped = false
  private gate: Promise<void> = Promise.resolve()
  /** The end of following the harnesses' connections. */
  private unfollow: (() => void) | undefined
  /** The end of following Nova's switch. */
  private unfollowNova: (() => void) | undefined

  /** The wakes owed as the runner started, which the person is asked about first. */
  readonly asks: WakeAsks

  constructor(private readonly host: SleepersHost) {
    this.asks = new WakeAsks({
      messaging: host.messaging,
      record: host.record,
      forgetTurns: (id) => host.saves().forgetTurns(id),
      wake: (id) => void this.ask(id),
    })
  }

  /**
   * Rests every saved terminal whose agent can resume. The wakes already owed, for a turn the
   * stop cut short or agents' messages waiting for a session, wait on the person where Novadeck
   * was gone briefly, and are let go where it was gone longer (`WakeAsks`); the person's own
   * message starts its wake at once. Before any client lists.
   */
  start(): void {
    const { messaging } = this.host
    // An agent connected again, however it was, wakes its sleepers that waited for it.
    // One lost outside Novadeck makes its sleepers stuck at once, so the first message to one
    // and every listing say so. (The person's own disconnect forgets them instead.)
    this.unfollow = this.host.connections?.follow((change) => {
      if (this.stopped) return
      if (change.connected) this.connected(change.agent)
      else if (change.lost) this.lost(change.agent)
    })
    // Nova switched on wakes its sleepers that waited for it, as a harness connected again does.
    this.unfollowNova = this.host.claims().followNova(() => {
      if (!this.stopped) this.novaSwitched()
    })
    const owed = new Map<string, OwedWake>()
    const now = Date.now()
    const wanted = messaging().wakesWanted()
    const agents = new Set<AgentName>()
    for (const row of this.host.saves().terminals()) {
      const resting = this.rest(row)
      if (resting) agents.add(resting.agent)
      // What was sent before, held or not, wakes no one by itself.
      if (resting) messaging().quiet(row.id, now)
      const turn = resting && row.agents[resting.agent]?.turn
      if (resting && (turn !== undefined || wanted.has(row.id)))
        owed.set(row.id, { agent: resting.agent, ...(turn && { turn }) })
    }
    // A harness that went while no runner looked: its sleepers are stuck from the start.
    if (this.host.connections)
      for (const agent of agents)
        void this.host
          .connected(agent)
          .then((connected) => {
            if (!connected && !this.stopped && !this.host.stopping()) this.lost(agent)
          })
          .catch(() => undefined)
    this.asks.begin(owed, this.host.away(), now)
    for (const id of messaging().wakesWanted()) this.ask(id)
  }

  /**
   * Rests the terminal's saved row if its agent can resume there: the program last in its
   * foreground is an agent whose session it reported, and a shell here can run the resume.
   * Not one whose record the runner holds, nor a closed one.
   */
  rest(row: ListedTerminal): { agent: AgentName; sessionId: string } | undefined {
    const { id } = row
    if (!this.host.resumes() || this.host.held(id) || this.host.closed(id)) return undefined
    const agent = programAgent(row)
    if (!agent || !harnesses[agent].launch.resume) return undefined
    const sessionId = row.agents[agent]?.sessionId
    if (sessionId === undefined || !agentSessionId.safeParse(sessionId).success) return undefined
    const projectId = this.host.projectOf(row.sessionId)
    if (projectId === undefined) return undefined
    const resting = { agent, sessionId }
    this.sessions.set(id, row.sessionId)
    this.host
      .messaging()
      .rest(id, { projectId, sessionId: row.sessionId }, row.handle, row.ledBy, resting)
    this.judgeRestorable(row, resting)
    return resting
  }

  /**
   * Judges whether the sleeper's session could be restored, as History does for a running
   * agent; watchers hear of it once known. Unknown, it counts as not restorable, so a close
   * asks rather than loses a session.
   */
  private judgeRestorable(
    row: ListedTerminal,
    resting: { agent: AgentName; sessionId: string },
  ): void {
    const { id } = row
    const settled = row.agents[resting.agent]?.endedAt !== undefined
    void this.host
      .restorable(resting.agent, resting.sessionId, settled)
      .then((value) => {
        if (this.stopped || this.sessions.get(id) !== row.sessionId) return
        if (this.host.messaging().resting(id)?.sessionId !== resting.sessionId) return
        if (this.restorables.get(id) === value) return
        this.restorables.set(id, value)
        const current = this.row(id, row.sessionId)
        if (current) this.host.changed(current)
      })
      .catch(() => undefined)
  }

  /**
   * Whether a running terminal's agent would rest as a sleeper if it stopped now (`rest`):
   * its harness resumes the session it reported, a shell here can run the resume, and a
   * saved row and project keep it. Asked before a hibernation ends anything.
   */
  restable(
    record: { readonly summary: Pick<AgentSummary, "id" | "sessionId"> } & Pick<Record, "agents">,
    agent: AgentName,
  ): boolean {
    const { id, sessionId } = record.summary
    if (!this.host.resumes() || this.host.closed(id) || !harnesses[agent].launch.resume)
      return false
    // Asleep, it couldn't be woken until its harness is connected again; Nova
    // needs no connection of the person's, but its switch on.
    const transcript = record.agents[agent]?.transcript
    const claims = this.host.claims()
    if (
      claims.isNova(agent, transcript)
        ? claims.novaOff(id, agent, transcript)
        : this.host.connections?.disconnected(agent) === true
    )
      return false
    const session = record.agents[agent]?.sessionId
    if (session === undefined || !agentSessionId.safeParse(session).success) return false
    return this.host.projectOf(sessionId) !== undefined && this.host.saves().saved(id) !== undefined
  }

  /** The shell integration did not come up: no shell can run a resume, so none rests. */
  integrationFailed(): void {
    for (const id of Array.from(this.sessions.keys())) {
      if (this.host.held(id)) continue
      const session = this.sessions.get(id)
      this.host
        .messaging()
        .unregister(
          id,
          false,
          "Novadeck's shell integration did not start, so nothing there can be woken.",
        )
      this.forget(id)
      this.host.ended(id)
      const row = this.row(id, session)
      if (row) this.host.changed(row)
    }
  }

  /**
   * `agent` is disconnected and `forgetRows` makes the saved rows forget its sessions:
   * the terminals that slept on one rest no more, and watchers hear of each.
   */
  forgetAgent(agent: AgentName, forgetRows: () => void): void {
    const ids = [...this.sessions.keys()].filter(
      (id) => !this.host.held(id) && this.host.messaging().resting(id)?.agent === agent,
    )
    const sessions = new Map(ids.map((id) => [id, this.sessions.get(id)]))
    for (const id of ids) {
      this.host
        .messaging()
        .unregister(
          id,
          false,
          `Novadeck was disconnected from ${agentLabel(agent)}, so it can't be woken.`,
        )
      this.forget(id)
      this.host.ended(id)
    }
    forgetRows()
    for (const [id, session] of sessions) {
      const row = this.row(id, session)
      if (row) this.host.changed(row)
    }
  }

  /** What rests on the terminal's session with no record to run it; undefined for any other. */
  resting(terminalId: string): { agent: AgentName; sessionId: string } | undefined {
    if (this.host.held(terminalId)) return undefined
    return this.host.messaging().resting(terminalId)
  }

  /** The terminal resting on that session, asleep or waking, with its handle, for History to say who holds it. */
  holder(
    agent: AgentName,
    sessionId: string,
  ): { readonly handle: string; readonly terminalId: string } | undefined {
    const terminalId = this.host.messaging().holder(agent, sessionId)
    const handle = terminalId && this.host.saves().saved(terminalId)?.handle
    return terminalId && handle ? { handle, terminalId } : undefined
  }

  /** Whether the terminal's agent sleeps: resting with no record, not being woken. */
  asleep(terminalId: string): boolean {
    return this.resting(terminalId) !== undefined && !this.wakes.has(terminalId)
  }

  /**
   * Asks for the terminal's wake: its summary stops saying it sleeps, and a client that
   * lists it creates it. A wake that carries messages is judged first, as its `create`
   * would be: not ok, the messages are gone and the terminal stays asleep. Once for each
   * wake. Whether it is being woken: true also for one already asked.
   */
  ask(terminalId: string): boolean {
    if (this.wakes.has(terminalId) || this.judging.has(terminalId)) return true
    const resting = this.resting(terminalId)
    if (!resting || this.host.stopping()) return false
    const judged = this.judge(terminalId, resting).finally(() => {
      if (this.judging.get(terminalId) === judged) this.judging.delete(terminalId)
    })
    this.judging.set(terminalId, judged)
    return true
  }

  /** Judges a wake: why it is refused, or undefined when it is under way or no longer wanted. */
  private async judge(
    terminalId: string,
    resting: { agent: AgentName; sessionId: string },
  ): Promise<string | undefined> {
    const { agent, sessionId } = resting
    const connected = await this.host.connected(agent).catch(() => false)
    // Gone, woken by another path, or resting on another session meanwhile.
    const now = this.resting(terminalId)
    if (this.host.stopping() || now?.agent !== agent || now.sessionId !== sessionId) return
    // Judged with the flags its session was launched with, as the create that follows is.
    const report = this.row(terminalId, this.sessions.get(terminalId))?.agents[agent]
    const claims = this.host.claims()
    // Nova switched off: its launcher would refuse, so its messages wait for it switched on.
    if (claims.novaOff(terminalId, agent, report?.transcript)) {
      this.stick(terminalId, agent, novaOffReason)
      return novaOffReason
    }
    const check = claims.check(
      terminalId,
      agent,
      sessionId,
      connected,
      undefined,
      report?.launch,
      report?.transcript,
    )
    if (check.ok) {
      this.unstick(terminalId)
      return void this.wake(terminalId)
    }
    // Only the person can connect it again: its messages wait for that, as the agent sleeps on.
    if (check.reason === "not-connected") {
      this.stick(terminalId, agent)
      this.host.connections?.strand(agent)
      return stuckReason(agent)
    }
    this.unstick(terminalId)
    const why = wakeRefusal(agent, check.reason, check.nova === true)
    this.host.messaging().wakeFailed(terminalId, why)
    return why
  }

  /**
   * `agent` isn't connected, and Novadeck didn't disconnect it: every sleeper of it is stuck
   * now, its messages kept and told why, before any wake is tried; the person is told too.
   */
  private lost(agent: AgentName): void {
    let any = false
    for (const id of this.sessions.keys()) {
      if (this.resting(id)?.agent !== agent || this.wakes.has(id)) continue
      // Nova's sessions wake without the person's connection.
      const transcript = this.row(id, this.sessions.get(id))?.agents[agent]?.transcript
      if (this.host.claims().isNova(agent, transcript)) continue
      any = true
      this.stick(id, agent)
    }
    if (any) this.host.connections?.strand(agent)
  }

  /**
   * The sleeper can't be woken until `agent` is connected, or Nova switched on (`why` says
   * which): told once.
   */
  private stick(terminalId: string, agent: AgentName, why = stuckReason(agent)): void {
    if (this.stuck.get(terminalId) === agent) return
    this.stuck.set(terminalId, agent)
    this.host.messaging().stuck(terminalId, why)
    log.info("sleepers.stuck", "A sleeping agent can't be woken now.", {
      data: { terminal: terminalId, agent, why },
    })
    this.publish(terminalId)
  }

  /** The sleeper can be woken again, or isn't one: its messages are judged as any wake's. */
  private unstick(terminalId: string): void {
    if (!this.stuck.delete(terminalId)) return
    this.host.messaging().stuck(terminalId, null)
  }

  /**
   * `agent` is connected again: each of its sleepers that couldn't be woken is woken now, judged
   * afresh, for the messages that waited or the turn a stop cut short, as at `start`.
   */
  connected(agent: AgentName): void {
    for (const [id, stuck] of this.stuck) {
      if (stuck !== agent) continue
      const turn = this.row(id, this.sessions.get(id))?.agents[agent]?.turn
      const cut = turn !== undefined && !this.asks.has(id)
      if (cut || this.host.messaging().wakeWanted(id)) this.ask(id)
      else this.unstick(id)
    }
  }

  /**
   * Nova was switched on or off: each of its sleepers that couldn't be woken while it was off
   * is woken now where it can start, for the messages that waited or the turn a stop cut
   * short, as `connected` does.
   */
  private novaSwitched(): void {
    const claims = this.host.claims()
    for (const [id, agent] of this.stuck) {
      const report = this.row(id, this.sessions.get(id))?.agents[agent]
      if (
        !claims.isNova(agent, report?.transcript) ||
        claims.novaOff(id, agent, report?.transcript)
      )
        continue
      const cut = report?.turn !== undefined && !this.asks.has(id)
      if (cut || this.host.messaging().wakeWanted(id)) this.ask(id)
      else this.unstick(id)
    }
  }

  /** Whether the sleeper can't be woken now, as its agent's harness isn't connected. */
  stuckOn(terminalId: string): boolean {
    return this.stuck.has(terminalId)
  }

  private wake(terminalId: string): void {
    this.wakes.add(terminalId)
    this.publish(terminalId)
    this.arm(terminalId)
  }

  /**
   * The runner creates the terminal itself after a short grace unless a client's `create`
   * came, watched or not: a window may be closed (macOS keeps the app up), or first list the
   * terminal as waking. One timer for each terminal.
   */
  private arm(terminalId: string): void {
    if (this.stopped || this.timers.has(terminalId)) return
    const timer = setTimeout(() => {
      this.timers.delete(terminalId)
      void this.alone(terminalId)
    }, graceMs)
    timer.unref()
    this.timers.set(terminalId, timer)
  }

  private disarm(terminalId: string): void {
    clearTimeout(this.timers.get(terminalId))
    this.timers.delete(terminalId)
  }

  /**
   * A `create` of the terminal is under way; the runner starts none of its own meanwhile.
   * Returns its end, which arms the grace again should the wake still be wanted.
   */
  creates(terminalId: string): () => void {
    this.creating.add(terminalId)
    return () => {
      this.creating.delete(terminalId)
      if (this.wakes.has(terminalId)) this.arm(terminalId)
    }
  }

  /**
   * The runner's own creates go a few at a time with a gap between, as the adapter's
   * do: a crowd of wakes would otherwise start every shell at once.
   */
  private async alone(terminalId: string): Promise<void> {
    if (this.starting < aloneLimit) this.starting += 1
    else await new Promise<void>((resolve) => this.queued.push(resolve))
    try {
      const turn = this.gate
      this.gate = turn.then(() => this.pause(aloneGapMs))
      await turn
      await this.createAlone(terminalId)
    } finally {
      const next = this.queued.shift()
      if (next) next()
      else this.starting -= 1
    }
  }

  /** A gap that ends early at `stop`, which starts no new one. */
  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      if (this.stopped) return resolve()
      const gap = {
        timer: setTimeout(() => {
          this.gaps.delete(gap)
          resolve()
        }, ms),
        end: resolve,
      }
      gap.timer.unref()
      this.gaps.add(gap)
    })
  }

  /**
   * The runner is stopping: no grace or gap fires after it, and the creates
   * waiting for a place go on to find the runner stopping (`createAlone`).
   */
  stop(): void {
    this.stopped = true
    this.asks.close()
    this.unfollow?.()
    this.unfollowNova?.()
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    for (const { timer, end } of this.gaps) {
      clearTimeout(timer)
      end()
    }
    this.gaps.clear()
    for (const next of this.queued.splice(0)) next()
  }

  private async createAlone(terminalId: string): Promise<void> {
    const resting = this.resting(terminalId)
    if (
      !this.wakes.has(terminalId) ||
      this.creating.has(terminalId) ||
      this.stopped ||
      this.host.stopping() ||
      !resting
    )
      return
    const row = this.row(terminalId, this.sessions.get(terminalId))
    if (!row) return
    // An unattended create that fails is reported by `create` itself (see `failedStart`).
    await this.host.create(row, resting.agent).catch(() => undefined)
    const record = this.host.record(terminalId)
    if (record) this.alones.add(record)
  }

  /**
   * The running record of a terminal the runner woke itself, for a client's `create` of it
   * to answer with, once; undefined for any other.
   */
  metAlone(terminalId: string): Record | undefined {
    const record = this.host.record(terminalId)
    return record && this.alones.delete(record) ? record : undefined
  }

  /**
   * A `create` of the terminal failed before any shell: the wake is over and its messages
   * are gone, as the terminal stays asleep as it was.
   */
  failedStart(terminalId: string, why: string): void {
    const woke = this.wakes.delete(terminalId)
    this.judging.delete(terminalId)
    this.disarm(terminalId)
    if (!woke && !this.resting(terminalId)) return
    this.host.messaging().wakeFailed(terminalId, why)
    this.publish(terminalId)
  }

  /** Tells watchers the terminal's summary as its row and resting state say it now. */
  publish(terminalId: string): void {
    const row = this.row(terminalId, this.sessions.get(terminalId))
    if (row) this.host.changed(row)
  }

  /** The terminal is not a sleeper any more, or was started: its wake, if any, is over. */
  forget(terminalId: string): void {
    this.unstick(terminalId)
    this.asks.forget(terminalId)
    this.wakes.delete(terminalId)
    this.judging.delete(terminalId)
    this.disarm(terminalId)
    this.sessions.delete(terminalId)
    this.restorables.delete(terminalId)
  }

  /** A saved terminal's summary: with its agent's sleep, wake and standing report. */
  summaryOf(row: ListedTerminal, delivered = this.deliveries()): TerminalSummary {
    const resting = this.resting(row.id)
    if (!resting) return savedSummaryOf(row)
    const reported = this.reported(row, delivered)
    return savedSummaryOf(row, {
      agent: resting.agent,
      nova: this.host.claims().isNova(resting.agent, row.agents[resting.agent]?.transcript),
      waking: this.wakes.has(row.id),
      reported,
      lastTurnAt: this.lastTurnAt(row, resting, reported),
      lastTurnFailed: this.restsFailed(row, resting, delivered),
      restorable: this.restorables.get(row.id) ?? false,
    })
  }

  /**
   * When each terminal was last delivered a message, read from the messages only when a
   * sleeper has a done mark or a failed turn to judge, and once for everything one listing shows.
   */
  deliveries(): () => ReadonlyMap<string, number> {
    let all: ReadonlyMap<string, number> | undefined
    return () => (all ??= this.host.messaging().deliveredAt())
  }

  /**
   * When the sleeper's agent last ended a turn: the end its row kept with the session, else
   * its stored finished turn, or its standing done, the later.
   */
  private lastTurnAt(
    row: ListedTerminal,
    resting: { agent: AgentName; sessionId: string },
    reported: TerminalSummary["reported"],
  ): number | null {
    const report = row.agents[resting.agent]
    const kept = report?.sessionId === resting.sessionId ? report.endedAt : undefined
    const turn = kept ?? this.host.inbox().lastTurnAt(row.id)
    return turn === null ? (reported?.at ?? null) : Math.max(turn, reported?.at ?? 0)
  }

  /**
   * Whether the sleeper's agent rests on a turn that failed: its session's latest finished
   * turn, unless the person's prompt or a message delivered to it came after, as a `done`
   * stands (`standingDone`).
   */
  private restsFailed(
    row: ListedTerminal,
    resting: { agent: AgentName; sessionId: string },
    delivered: () => ReadonlyMap<string, number>,
  ): boolean {
    const turn = this.host
      .inbox()
      .happenings(row.id, resting)
      .findLast((happening) => happening.kind === "turn")
    if (turn?.kind !== "turn" || turn.outcome !== "failed") return false
    return turn.at > Math.max(row.work?.personAt ?? 0, delivered().get(row.id) ?? 0)
  }

  /** The agent's standing `done`, as a terminal that runs shows it (`standingDone`). */
  private reported(
    row: ListedTerminal,
    delivered: () => ReadonlyMap<string, number>,
  ): TerminalSummary["reported"] {
    const reports = this.host.inbox().reports(row.id)
    if (!reports.done) return null
    const done = standingDone(reports, row.work?.personAt, delivered().get(row.id) ?? null)
    return done && { subject: done.subject, at: done.at }
  }

  /** The saved row of a terminal known by its session. */
  private row(terminalId: string, sessionId: string | undefined): ListedTerminal | undefined {
    return this.host
      .saves()
      .terminals(sessionId)
      .find(({ id }) => id === terminalId)
  }

  /** The person ended a sleeper's lead: kept in its row, told to messaging and to watchers. */
  endLead(terminalId: string): void {
    this.host.saves().endLead(terminalId)
    this.host.messaging().endLead(terminalId)
    this.publish(terminalId)
  }

  /** A sleeper's lead is another terminal now, as an agent's team change set it: kept like `endLead`. */
  setLead(terminalId: string, leadId: string): void {
    this.host.saves().setLead(terminalId, leadId)
    this.host.messaging().setLead(terminalId, leadId)
    this.publish(terminalId)
  }

  /** Whether the sleeper is being woken, or a `create` of it is under way: it can't be moved. */
  waking(terminalId: string): boolean {
    return (
      this.wakes.has(terminalId) || this.judging.has(terminalId) || this.creating.has(terminalId)
    )
  }

  /**
   * A sleeper's row moved to another session of its project, and was saved there: its session
   * for the wake follows, and watchers hear of it. Its place in messaging is `Moves`'s, which
   * moves every member alike. Whether it was a sleeper.
   */
  move(row: ListedTerminal): boolean {
    if (!this.resting(row.id)) return false
    this.sessions.set(row.id, row.sessionId)
    this.publish(row.id)
    return true
  }

  /** The sleeper as the agent layer reads a terminal; undefined for any other. */
  peer(terminalId: string): Sleeper | undefined {
    const row = this.resting(terminalId) && this.row(terminalId, this.sessions.get(terminalId))
    return row ? this.peerOf(row) : undefined
  }

  /** The sleepers of a session. */
  sleepersOf(sessionId: string): readonly Sleeper[] {
    const delivered = this.deliveries()
    return this.host
      .saves()
      .terminals(sessionId)
      .filter(({ id }) => this.resting(id) !== undefined)
      .map((row) => this.peerOf(row, delivered))
  }

  private peerOf(row: ListedTerminal, delivered = this.deliveries()): Sleeper {
    const {
      cols: _cols,
      rows: _rows,
      exit: _exit,
      run: _run,
      ...summary
    } = this.summaryOf(row, delivered)
    return { summary, naming: row.naming, work: row.work, openedBy: row.openedBy, bound: null }
  }

  /**
   * A `create` started the terminal's shell: its wake is over, whether it resumes the
   * agent (`agent`, the one resumed) or starts a plain shell, which keeps the row's lead
   * and says why on its screen. A woken shell is `woken` until the agent shows.
   */
  started(record: Record, agent: AgentName | undefined, why: string): void {
    const { id } = record.summary
    const { messaging } = this.host
    this.wakes.delete(id)
    this.judging.delete(id)
    this.disarm(id)
    this.asks.started(record)
    if (!messaging().resting(id)) return
    // Woken whatever came of it: the row keeps its program and its lead, the person looking.
    record.woken = Date.now()
    // A seen wake that judged not ok is a plain shell: nothing waits for an agent there.
    if (agent === undefined) messaging().wakeEnded(id, why)
  }

  /**
   * The woken shell's prompt came back with no session bound: the agent failed (an expired
   * login, a crash). The row stays resumable and the shell shows why; the messages that
   * woke it are gone.
   */
  failed(record: Record, why: string): void {
    const { id } = record.summary
    this.host.messaging().wakeEnded(id, why)
    // A flag the harness rejected would fail every wake: the next goes bare.
    const agent = record.resumeClaim?.split(":", 1)[0]
    if (agent !== undefined && isAgentName(agent) && record.agents[agent]?.launch) {
      record.agents = withoutLaunch(record.agents, agent)
      record.changed = true
      this.host.saves().save(record, false)
    }
  }

  /**
   * Whether the woken shell has yet to read its resume command and drops the person's
   * keys meanwhile, which would take the command's place at the prompt: for `keysHeldMs`.
   */
  holdsKeys(record: Pick<Record, "woken" | "resumeFile">): boolean {
    const { woken, resumeFile } = record
    if (woken === undefined || Date.now() - woken >= keysHeldMs) return false
    // The command goes as an argument where no file is read (Windows cmd): no prompt takes
    // a key's place, so none is held.
    return resumeFile !== undefined && existsSync(resumeFile)
  }
}
