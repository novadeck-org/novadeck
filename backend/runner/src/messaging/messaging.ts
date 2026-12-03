import type { ActivityEvent, HarnessEvent } from "@novadeck/harness-core/events"
import { hookShellSlackMs } from "@novadeck/harness-core/hook-command"
import type { AgentName, MessageState, TerminalMessages, TerminalRings } from "@novadeck/protocol"
import type { KeyKind } from "@novadeck/tui-input"

import type { Binding } from "../harnesses/bindings.js"
import type { RootChange } from "../harnesses/roots.js"
import { Deliveries } from "./deliveries.js"
import type { Delivery, Waits } from "./delivery.js"
import { Holds } from "./holds.js"
import { HookAnswers, type Answer } from "./hook-answers.js"
import { Leading } from "./leading.js"
import { Leasing, type LeasingHost } from "./leasing.js"
import { Linked } from "./linked.js"
import { deliverableAgent, type Deliverable, type Live, type Scope } from "./live.js"
import { Loops } from "./loops.js"
import { MessageStore, type MessagingChange } from "./message-store.js"
import { isHanded, type Held, type Message } from "./messages.js"
import type { About } from "./peers.js"
import { memoryMessages, type MessageRecords } from "./records.js"
import { Relays, type InboxOwner } from "./relays.js"
import { postBudgetMs, type Remotes } from "./remotes.js"
import { RingNotes, startRing } from "./ring-notes.js"
import {
  Sending,
  type AgentsAnswer,
  type PeerAnswer,
  type RecipientAnswer,
  type SendAnswer,
  type OnTheWay,
  type TeamAnswer,
} from "./sending.js"
import { Sessions } from "./sessions.js"
import { LongWaits } from "./waits.js"
import { Wakes } from "./wakes.js"
import { Withdrawals, type Person } from "./withdrawals.js"

/** A terminal as a link's roster lists it, from what messaging knows (`Messaging.rostered`). */
export type Rostered = {
  readonly terminalId: string
  readonly handle: string
  readonly projectId: string
  readonly sessionId: string
  readonly agent: AgentName | null
  readonly expecting: AgentName | null
  readonly asleep: boolean
  readonly takes: boolean
  readonly lead: string | null
}

export type MessagingOptions = {
  /** Where messages, threads and the pause are kept; in memory when omitted. */
  readonly records?: MessageRecords
  readonly now?: () => number
  /** How long a lease waits for its hook's acknowledgement, in milliseconds. */
  readonly leaseMs?: number
  /** How often messages past retention are deleted, in milliseconds. */
  readonly sweepMs?: number
  /** How often long waits are looked for, for the log, in milliseconds; 0 for never. */
  readonly waitsMs?: number
  /**
   * How long after the runner starts its terminals have to be restored and their agents
   * resumed, in milliseconds: then messages for a session not running are gone, until it
   * runs again.
   */
  readonly restoreMs?: number
  /** Whether a terminal exists, running or kept; one running counts when omitted. */
  readonly exists?: (terminalId: string) => boolean
  /**
   * Whether the agent's activity says a turn or subagents run there, as the doorbell judges
   * it: no hold counts while one does, though delivery may take the agent for idle (Unknown
   * after an Escape that only closed a popup). Never, when omitted.
   */
  readonly busy?: (terminalId: string) => boolean
  /**
   * A Stop ended a turn there, whatever it changed: the screen may say what runs now, which
   * a turn the queue started tells of no other way (`queueLook`).
   */
  readonly stopped?: (terminalId: string) => void
  /**
   * The platform the harnesses' hooks run on, whose shells may hold a hook back (see
   * `hookShellSlackMs`); the runner's own when omitted.
   */
  readonly platform?: NodeJS.Platform
  /** What each terminal's agent did, for the loop hold; a new tracker when omitted. */
  readonly loops?: Loops
  /** The notes a root session holds grew, for the terminals to keep (`LeasingHost.held`). */
  readonly held?: LeasingHost["held"]
  /** How the user has agents work together, and whether the shipping gate covers a harness: what delivery notes follow. */
  readonly mode?: LeasingHost["mode"]
  readonly gated?: LeasingHost["gated"]
  /**
   * A terminal resting with no process gained a message that will be delivered, so its agent
   * is to be woken (`wakeWanted`). Called once for each time it rests, while it is asked.
   */
  readonly onWake?: (terminalId: string) => void
}

/**
 * Messages between the agents in Novadeck's terminals (see dev-docs/agent-messaging.md). The
 * terminal manager owns the terminals, their handles, roots and work, tells it what their
 * agents and people do, and asks it what each hook prints. This class is the hub that
 * builds the parts and answers for them:
 *
 * - `MessageStore` (`message-store.ts`): every message and thread, and the pause;
 * - `Sessions` (`sessions.ts`): the running terminals and their root sessions;
 * - `Deliveries` (`deliveries.ts`): each terminal's delivery state, and the doorbell's view;
 * - `HookAnswers` (`hook-answers.ts`): what each hook prints;
 * - `Leasing` (`leasing.ts`): the leases of what hooks print, and their confirmation;
 * - `Withdrawals` (`withdrawals.ts`): the asks the person's own prompts take out;
 * - `Holds` (`holds.ts`): threads held for release, and messages held long;
 * - `Leading` (`leading.ts`): leads, their briefs, and the person's release;
 * - `Sending` (`sending.ts`): agents' messages, the peers listing, and the runner's listing;
 * - `Relays` (`relays.ts`): the person's replies and Novadeck's notices;
 * - `Wakes` (`wakes.ts`): the messages that wake a terminal asleep, and fail with its wake;
 * - `LongWaits` (`waits.ts`): the log of messages that wait long.
 *
 * Its parts reach each other through narrow hosts; this class's methods only hand on.
 */
export class Messaging {
  private readonly store: MessageStore
  private readonly sessions: Sessions
  private readonly deliveries: Deliveries
  private readonly leasing: Leasing
  private readonly ringNotes: RingNotes
  private readonly withdrawals: Withdrawals
  private readonly hookAnswers: HookAnswers
  private readonly holds: Holds
  private readonly leading: Leading
  private readonly sending: Sending
  /** Messages with agents on linked runners: see `Linked`. */
  readonly linked: Linked
  /** The links, once they start (`connectLinks`); messages to linked runners wait for them. */
  private remotes: Remotes | undefined
  private readonly relays: Relays
  private readonly waits: LongWaits
  private readonly wakes: Wakes
  private readonly sweeper: ReturnType<typeof setInterval> | undefined
  private readonly restoring: ReturnType<typeof setTimeout> | undefined
  private readonly waitWatch: ReturnType<typeof setInterval> | undefined

  constructor(options: MessagingOptions = {}) {
    const now = options.now ?? Date.now
    const loops = options.loops ?? new Loops(now)
    const step: Deliveries["step"] = (live, event) => this.deliveries.step(live, event)
    const records = options.records ?? memoryMessages()
    // Built first, it reads the records; what it forgets, the other parts forget too.
    const store = new MessageStore(records, now, {
      exists: options.exists ?? ((terminalId) => this.sessions.has(terminalId)),
      forgot: (messageId) => {
        this.leading.forgot(messageId)
        this.holds.forgot(messageId)
      },
      forgotThread: (threadId) => this.holds.forgotThread(threadId),
    })
    this.store = store
    const sessions = new Sessions({
      store,
      loops,
      now,
      step,
      letBriefGo: (terminalId) => this.leading.letBriefGo(terminalId),
    })
    this.sessions = sessions
    this.ringNotes = new RingNotes((terminalId) => store.changed(terminalId), now)
    const leasing = {
      sessions,
      store,
      loops,
      now,
      step,
      held: options.held,
      mode: options.mode,
      gated: options.gated,
      notes: this.ringNotes,
    }
    this.leasing = new Leasing(options.leaseMs ?? 5_000, leasing)
    this.deliveries = new Deliveries({
      sessions,
      store,
      loops,
      now,
      slackMs: hookShellSlackMs(options.platform ?? process.platform),
      leftBehind: (terminalId) => this.leasing.forget(terminalId),
      ...(options.stopped && { stopped: options.stopped }),
    })
    this.withdrawals = new Withdrawals({ sessions, closed: () => store.closed })
    this.holds = new Holds({
      sessions,
      store,
      loops,
      now,
      busy: options.busy ?? (() => false),
      remoteHeld: (terminalId) => this.linked.heldFacts(terminalId),
    })
    this.leading = new Leading({
      sessions,
      store,
      send: (terminalId, request) => this.send(terminalId, request),
    })
    this.sending = new Sending({
      sessions,
      store,
      loops,
      now,
      holds: this.holds,
      leading: this.leading,
      projects: () => records.projects?.() ?? [],
      remotes: () => this.remotes,
    })
    this.linked = new Linked({
      sessions,
      store,
      holds: this.holds,
      loops,
      now,
      projects: () => records.projects?.() ?? [],
      runner: (runnerId) => this.remotes?.runner(runnerId),
    })
    this.relays = new Relays({ sessions, store, now })
    this.hookAnswers = new HookAnswers({
      sessions,
      store,
      loops,
      now,
      deliveries: this.deliveries,
      leasing: this.leasing,
      withdrawals: this.withdrawals,
      heldFrom: (terminalId) => this.heldFrom(terminalId),
    })
    this.waits = new LongWaits({ sessions, store, now })
    this.wakes = new Wakes({ sessions, store, onWake: options.onWake })
    this.sweep()
    if (options.sweepMs !== 0) {
      this.sweeper = setInterval(() => this.sweep(), options.sweepMs ?? 60 * 60_000)
      this.sweeper.unref()
    }
    if (options.restoreMs !== 0) {
      this.restoring = setTimeout(() => sessions.restored(), options.restoreMs ?? 120_000)
      this.restoring.unref()
    }
    if (options.waitsMs !== 0) {
      this.waitWatch = setInterval(() => this.tellWaits(), options.waitsMs ?? 60_000)
      this.waitWatch.unref()
    }
  }

  /**
   * Stops its timers and changes no message from then on, nor leases one: leases left, and
   * every message waiting, wait again with the next runner, for their sessions resumed there.
   */
  close(): void {
    this.store.close()
    clearInterval(this.sweeper)
    clearInterval(this.waitWatch)
    clearTimeout(this.restoring)
    this.leasing.clear()
  }

  // The message store: see `MessageStore`.

  subscribe(listener: (change: MessagingChange) => void): () => void {
    return this.store.subscribe(listener)
  }

  isPaused(): boolean {
    return this.store.isPaused()
  }

  pause(paused: boolean): void {
    this.store.pause(paused)
    // What the pause kept in the links' queues goes once it ends.
    if (!paused) this.remotes?.resume()
  }

  /** Where the message is now; undefined once it is forgotten. */
  stateOf(messageId: string): MessageState | undefined {
    const message = this.store.message(messageId)
    // One handed to a linked runner stands where that runner said, queued until it accepted it.
    return message?.state === "remote" ? (message.handed?.state ?? "queued") : message?.state
  }

  /** Whether the message was sent by its recipient's running lead, so it is marked so. */
  isFromLead(messageId: string): boolean {
    return this.store.message(messageId)?.fromLead === true
  }

  inboxReply(askId: string): Message | undefined {
    return this.store.inboxReply(askId)
  }

  forgetResponses(ids: readonly string[]): void {
    this.store.forgetResponses(ids)
  }

  forgetProject(projectId: string): void {
    this.store.forgetProject(projectId)
  }

  sweep(): void {
    this.store.sweep()
  }

  // The running terminals and their root sessions: see `Sessions`.

  register(terminalId: string, scope: Scope, handle: string, ledBy: string | null): void {
    this.sessions.register(terminalId, scope, handle, ledBy)
  }

  unregister(terminalId: string, forGood = false, reason?: string): void {
    this.sessions.unregister(terminalId, forGood, reason)
    if (forGood) this.ringNotes.forget(terminalId)
  }

  /** The terminal moves to another session of its project (see `Sessions.move`). */
  move(terminalId: string, scope: Scope, handle: string, ledBy: string | null): void {
    this.sessions.move(terminalId, scope, handle, ledBy)
  }

  /**
   * A terminal rests on its saved session with no process: asleep. Its messages are kept
   * for the session; `register` starts it, `unregister` ends it.
   */
  rest(
    terminalId: string,
    scope: Scope,
    handle: string,
    ledBy: string | null,
    resting: NonNullable<Live["resting"]>,
  ): void {
    this.sessions.rest(terminalId, scope, handle, ledBy, resting)
  }

  /** The agent session the terminal rests on, asleep or waking until a session binds. */
  resting(terminalId: string): NonNullable<Live["resting"]> | undefined {
    return this.sessions.get(terminalId)?.resting ?? undefined
  }

  /** The terminal that rests on that session, if one does. */
  holder(agent: AgentName, sessionId: string): string | undefined {
    return this.sessions.holder(agent, sessionId)
  }

  /** Whether a queued message addressed to the terminal is held back by nothing: wake it. */
  wakeWanted(terminalId: string): boolean {
    return this.wakes.wanted(terminalId)
  }

  /** Every terminal `wakeWanted` holds for, found in one pass over the messages. */
  wakesWanted(): ReadonlySet<string> {
    return this.wakes.allWanted()
  }

  /** The sleeper can't be woken now, for `why` (its messages wait), or can again for null. */
  stuck(terminalId: string, why: string | null): void {
    this.sessions.setStuck(terminalId, why)
  }

  /** The terminal's wake failed: its waiting messages are gone, for `reason`; it still rests. */
  wakeFailed(terminalId: string, reason: string): void {
    this.wakes.failed(terminalId, reason)
  }

  /**
   * The wake ended with its shell left and no agent bound: as `wakeFailed`, and the
   * terminal rests on its session no more. A terminal still asleep rests on, as it was.
   */
  wakeEnded(terminalId: string, reason: string): void {
    this.wakes.failed(terminalId, reason)
    this.sessions.endRest(terminalId)
  }

  rooted(terminalId: string, changes: readonly RootChange[], held?: Held): void {
    this.sessions.rooted(terminalId, changes, held)
  }

  awaits(terminalId: string, sessionId: string): boolean {
    return this.sessions.awaits(terminalId, sessionId)
  }

  // Each terminal's delivery state: see `Deliveries`.

  delivery(terminalId: string): Delivery | undefined {
    return this.deliveries.delivery(terminalId)
  }

  expect(terminalId: string, agent: AgentName | null): void {
    this.deliveries.expect(terminalId, agent)
  }

  shown(
    terminalId: string,
    agent: AgentName,
    prefix: string | null,
    replaces?: boolean,
    at?: number,
    firedAt?: number,
  ): void {
    this.deliveries.shown(terminalId, agent, prefix, replaces, at, firedAt)
  }

  escaped(terminalId: string, binding: Binding): ActivityEvent | undefined {
    return this.deliveries.escaped(terminalId, binding)
  }

  untrustedAgent(terminalId: string): AgentName | undefined {
    return this.deliveries.untrustedAgent(terminalId)
  }

  shownAgent(terminalId: string): AgentName | undefined {
    return this.deliveries.shownAgent(terminalId)
  }

  expected(terminalId: string): AgentName | null {
    return this.deliveries.expected(terminalId)
  }

  untrusted(terminalId: string, agent: AgentName): void {
    this.deliveries.untrusted(terminalId, agent)
  }

  unshown(terminalId: string): void {
    this.deliveries.unshown(terminalId)
  }

  keys(terminalId: string, kinds: readonly KeyKind[], asked: boolean): void {
    this.deliveries.keys(terminalId, kinds, asked)
  }

  pressing(terminalId: string, press: () => void): void {
    this.deliveries.pressing(terminalId, press)
  }

  emptied(terminalId: string, epoch: number, readAt?: number): void {
    this.deliveries.emptied(terminalId, epoch, readAt)
  }

  stalled(terminalId: string): boolean {
    return this.deliveries.stalled(terminalId)
  }

  /** See `Deliveries.queueLook`. */
  queueLook(terminalId: string): number | undefined {
    return this.deliveries.queueLook(terminalId)
  }

  /** See `Deliveries.queueSeen`. */
  queueSeen(terminalId: string, stop: number, runs: boolean): void {
    this.deliveries.queueSeen(terminalId, stop, runs)
  }

  queueBar(terminalId: string): number {
    return this.deliveries.queueBar(terminalId)
  }

  blocked(terminalId: string, waits: Waits | null): void {
    this.deliveries.blocked(terminalId, waits)
  }

  askedCleared(terminalId: string): void {
    this.deliveries.askedCleared(terminalId)
  }

  ringable(terminalId: string): boolean {
    return this.deliveries.ringable(terminalId)
  }

  senders(terminalId: string): readonly string[] {
    return this.deliveries.senders(terminalId)
  }

  replyLine(terminalId: string): ((nonce: string) => string) | undefined {
    return this.deliveries.replyLine(terminalId)
  }

  /** The doorbell made its line under `nonce`: what it says is kept for the terminal's view (`RingNotes`). */
  noteRing(terminalId: string, nonce: string, replies: boolean): void {
    this.ringNotes.ring(terminalId, nonce, this.deliveries.ringMessages(terminalId, replies))
  }

  /** A task's start prompt, typed by the command line, says `text`, from the handle that opened it. */
  noteStart(terminalId: string, nonce: string, from: string, text: string): void {
    this.ringNotes.ringOf(terminalId, nonce, startRing(from, text))
  }

  /** The rings and deliveries of the terminal after sequence `since`, for its view. */
  rings(terminalId: string, since: number): TerminalRings {
    return this.ringNotes.since(terminalId, since)
  }

  personPrompt(terminalId: string): string | undefined {
    return this.deliveries.personPrompt(terminalId)
  }

  /** The words of the person's own root prompt the last turn event brought, once (see `Deliveries.takeSaid`). */
  personSaid(terminalId: string): string | undefined {
    return this.deliveries.takeSaid(terminalId)
  }

  settledSince(terminalId: string): number | undefined {
    return this.deliveries.settledSince(terminalId)
  }

  ready(terminalId: string): boolean {
    return this.deliveries.ready(terminalId)
  }

  byScreen(terminalId: string): boolean {
    return this.deliveries.byScreen(terminalId)
  }

  stamp(terminalId: string): string {
    return this.deliveries.stamp(terminalId)
  }

  idleWaiting(terminalId: string): boolean {
    return this.deliveries.idleWaiting(terminalId)
  }

  pendingSubmission(terminalId: string, startedAt: number, firedAt?: number): number | undefined {
    return this.deliveries.pendingSubmission(terminalId, startedAt, firedAt)
  }

  ring(terminalId: string, nonce: string): boolean {
    return this.deliveries.ring(terminalId, nonce)
  }

  unconfirmed(terminalId: string, nonce: string): boolean {
    return this.deliveries.unconfirmed(terminalId, nonce)
  }

  ringLeftover(terminalId: string, nonce: string): boolean {
    return this.deliveries.ringLeftover(terminalId, nonce)
  }

  ringing(terminalId: string): string | undefined {
    return this.deliveries.ringing(terminalId)
  }

  ringsPlain(terminalId: string, plain: boolean): void {
    this.deliveries.ringsPlain(terminalId, plain)
  }

  ringFailed(terminalId: string, nonce: string): void {
    this.deliveries.ringFailed(terminalId, nonce)
  }

  // What hooks print, and the leases of it: see `HookAnswers`, `Leasing` and `Withdrawals`.

  observe(terminalId: string, events: readonly HarnessEvent[], person?: Person): void {
    this.hookAnswers.observe(terminalId, events, person)
  }

  ask(terminalId: string, report: Parameters<HookAnswers["ask"]>[1]): Answer {
    return this.hookAnswers.ask(terminalId, report)
  }

  acknowledge(terminalId: string, leaseId: string): void {
    this.leasing.acknowledge(terminalId, leaseId)
  }

  lapsed(terminalId: string, binding: Binding, turnAt: number): ActivityEvent | undefined {
    return this.leasing.lapsed(terminalId, binding, turnAt)
  }

  automatic(terminalId: string, text: string): void {
    this.withdrawals.automatic(terminalId, text)
  }

  automaticFailed(terminalId: string, text: string): void {
    this.withdrawals.automaticFailed(terminalId, text)
  }

  // Holds: see `Holds`.

  heldFrom(terminalId: string): readonly string[] {
    return this.holds.heldFrom(terminalId)
  }

  /** The person released a thread; one shared with a linked runner is released there too. */
  release(threadId: string): void {
    this.holds.release(threadId)
    if (this.linked.pass(threadId, "release")) this.remotes?.pass(threadId)
  }

  /** The person stopped a thread; one shared with a linked runner is stopped there too. */
  stop(threadId: string): void {
    this.linked.stop(threadId)
    if (this.linked.pass(threadId, "stop")) this.remotes?.pass(threadId)
  }

  // Leads: see `Leading`.

  endLead(terminalId: string): void {
    this.leading.endLead(terminalId)
  }

  setLead(terminalId: string, leadId: string): void {
    this.leading.setLead(terminalId, leadId)
  }

  sendBrief(terminalId: string, request: unknown): SendAnswer {
    return this.leading.sendBrief(terminalId, request)
  }

  briefOf(terminalId: string): string | undefined {
    return this.leading.briefOf(terminalId)
  }

  dropLeadMessages(terminalId: string): void {
    this.leading.dropLeadMessages(terminalId)
  }

  leadOf(terminalId: string): { readonly terminalId: string; readonly handle: string } | undefined {
    return this.leading.leadPeer(terminalId)
  }

  // Agents' messages and listings: see `Sending`.

  send(terminalId: string, request: unknown, about?: About): SendAnswer {
    return this.sending.send(terminalId, request, about)
  }

  sendAny(terminalId: string, request: unknown, about?: About): SendAnswer | TeamAnswer {
    return this.sending.sendAny(terminalId, request, about)
  }

  /**
   * Every terminal that runs an agent, or was opened to run one, as a link's roster lists it:
   * the agent there, whether a message can reach it now or once it wakes, and its lead.
   */
  rostered(): readonly Rostered[] {
    return [...this.sessions.all()].flatMap((live) => {
      const agent = live.root?.agent ?? live.resting?.agent ?? live.shown?.agent ?? null
      const expecting = agent ? null : live.expecting
      if (!agent && !expecting && !live.untrusted) return []
      return [
        {
          terminalId: live.terminalId,
          handle: live.handle,
          projectId: live.projectId,
          sessionId: live.sessionId,
          agent: agent ?? live.untrusted,
          expecting,
          asleep: this.sessions.asleep(live.terminalId),
          takes: deliverableAgent(live).ok,
          lead: this.leading.leadOf(live.terminalId) ?? null,
        },
      ]
    })
  }

  /** The links started: messages to linked runners' agents go through them. */
  connectLinks(remotes: Remotes): void {
    this.remotes = remotes
  }

  /**
   * `sendAny`, then, for the messages it kept for linked runners' agents, a wait of up to
   * `postBudgetMs` for those runners to answer their posts, so the answer says where each
   * stands there, or why it was refused, as a send to a terminal here would.
   */
  async sendSettled(
    terminalId: string,
    request: unknown,
    about?: About,
  ): Promise<SendAnswer | TeamAnswer> {
    const answer = this.sendAny(terminalId, request, about)
    const remotes = this.remotes
    const each = answer.ok ? ("sent" in answer ? answer.sent : [answer]) : []
    const ids = each.flatMap((one) =>
      one.ok && "id" in one && this.sending.handed(one.id)?.ok && this.isUnaccepted(one.id)
        ? [one.id]
        : [],
    )
    // Paused, the posts wait in the queue, and the answer says they are held.
    if (!remotes || ids.length === 0 || this.store.isPaused()) return answer
    this.linked.awaiting(ids)
    await remotes.settle(ids, postBudgetMs)
    const settled = <T extends SendAnswer | RecipientAnswer>(one: T): T | RecipientAnswer => {
      if (!one.ok || !ids.includes(one.id)) return one
      const { refused, asleep } = this.linked.settled(one.id)
      if (refused !== undefined) return { ok: false, to: one.to, reason: refused }
      const now = this.sending.handed(one.id, asleep)
      return now?.ok ? ({ ...one, ...now } as T) : one
    }
    if ("sent" in answer)
      return { ...answer, sent: answer.sent.map((one) => settled(one) as RecipientAnswer) }
    const one = settled(answer)
    return one.ok ? (one as SendAnswer) : { ok: false, reason: one.reason }
  }

  /** The linked runner a message kept here is for; undefined for any other message. */
  linkedRunnerOf(messageId: string): string | undefined {
    const message = this.store.message(messageId)
    return message && isHanded(message) ? message.to.runner : undefined
  }

  /** The linked runner a thread is shared with; undefined for one between this runner's own. */
  linkedThreadRunner(threadId: string): string | undefined {
    return this.store.thread(threadId)?.link?.runner
  }

  /** Whether a message kept for a linked runner's agent waits for that runner to accept it. */
  unaccepted(messageId: string): boolean {
    return this.isUnaccepted(messageId)
  }

  /** Whether a message kept for a linked runner's agent waits for that runner to accept it. */
  private isUnaccepted(messageId: string): boolean {
    const message = this.store.message(messageId)
    return message !== undefined && isHanded(message) && message.handed.acceptedAt === null
  }

  agentIn(terminalId: string): Deliverable | undefined {
    return this.sending.agentIn(terminalId)
  }

  refusal(terminalId: string, text: string, agent: AgentName): string | undefined {
    return this.sending.refusal(terminalId, text, agent)
  }

  describes(terminalId: string, request: unknown): boolean {
    return this.sending.describes(terminalId, request)
  }

  peer(terminalId: string, to: string, about?: About): PeerAnswer {
    return this.sending.peer(terminalId, to, about)
  }

  reach(terminalId: string, to: string): PeerAnswer {
    return this.sending.reach(terminalId, to)
  }

  beyond(terminalId: string, request: unknown): readonly string[] {
    return this.sending.beyond(terminalId, request)
  }

  agents(terminalId: string, about?: About, request?: unknown): AgentsAnswer {
    return this.sending.agents(terminalId, about, request)
  }

  team(terminalId: string, about?: About, request?: unknown): AgentsAnswer {
    return this.sending.team(terminalId, about, request)
  }

  goneFrom(terminalId: string): ReturnType<Sending["goneFrom"]> {
    return this.sending.goneFrom(terminalId)
  }

  onTheWay(from: string, to: string): readonly OnTheWay[] {
    return this.sending.onTheWay(from, to)
  }

  stillOnTheWay(terminalId: string): ReturnType<Sending["stillOnTheWay"]> {
    return this.sending.stillOnTheWay(terminalId)
  }

  waitingFor(terminalId: string, except: string): number {
    return this.sending.waitingFor(terminalId, except)
  }

  list(terminalId: string, handle: string): TerminalMessages {
    return { ...this.sending.list(terminalId, handle), ...this.ringNotes.listed(terminalId) }
  }

  deliveredAt(): ReadonlyMap<string, number> {
    return this.sending.deliveredAt()
  }

  // The person's replies and Novadeck's notices: see `Relays`.

  inboxOwner(terminalId: string): InboxOwner | undefined {
    return this.relays.inboxOwner(terminalId)
  }

  personReply(...reply: Parameters<Relays["personReply"]>): void {
    this.relays.personReply(...reply)
  }

  personFeedbackRequest(terminalId: string, requestId: string, hint: string): void {
    this.relays.personFeedbackRequest(terminalId, requestId, hint)
  }

  /** Whether a message, lease or typed reply is on its way to the terminal's agent. */
  occupied(terminalId: string): boolean {
    return this.relays.occupied(terminalId)
  }

  notice(terminalId: string, text: string, options?: { always?: boolean }): boolean {
    return this.relays.notice(terminalId, text, options)
  }

  // The log of long waits: see `LongWaits`.

  tellWaits(): void {
    this.waits.tell()
  }

  waitedMs(terminalId: string): number | null {
    return this.waits.waitedMs(terminalId)
  }
}
