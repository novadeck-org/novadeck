// Messages between this runner's agents and a linked runner's (architecture/multi-runner.md,
// "A message across two runners", "Threads: no owner"), as messaging keeps them. The links
// carry them (links/messages.ts); this part judges and keeps:
//
// - as the sender's runner: what a kept message posts (`postOf`), and what its answer and the
//   recipient's runner's later word make of it (`answered`, `followed`);
// - as the recipient's runner: a post, judged as a local send's recipient half is (`arrive`),
//   and where each post from a runner stands (`standing`);
// - on both: the person's release or stop of a thread the two share (`release`, `stop`), and a
//   link's removal, which makes what waits on it gone (`unlinked`).
//
// A message for another runner's terminal is in the state `remote` all its life, which the local
// sweeps (`restored`, the pause, a release) never touch; only the link writes where it stands.
import {
  longHoldMs,
  type FollowChange,
  type LinkPost,
  type LinkPostAnswer,
  type MessageState,
  type PostRefusal,
} from "@novadeck/protocol"

import { DomainError } from "../errors.js"
import { mention } from "../terminals/handles.js"
import { projectWord, type Place } from "./addresses.js"
import type { Waits } from "./delivery.js"
import { holdFact, keptFact, type Holds } from "./holds.js"
import { deliverableAgent } from "./live.js"
import type { Loops } from "./loops.js"
import type { MessageStore } from "./message-store.js"
import {
  address,
  heldPerPair,
  holdOf,
  idleToHold,
  isHanded,
  maxDeliveryBytes,
  maxUndelivered,
  stopBlocks,
  stoppedBetween,
  threadBetween,
  threadMs,
  undelivered,
  waiting,
  type Message,
  type Thread,
} from "./messages.js"
import { untrustedThere } from "./peers.js"
import { knownAgent, longId, type LinkedRunner } from "./remotes.js"
import { deliveredBytes } from "./sending.js"
import type { Sessions } from "./sessions.js"

/** What the linked part of messaging asks of the rest. */
export type LinkedHost = {
  readonly sessions: Sessions
  readonly store: MessageStore
  readonly holds: Holds
  readonly loops: Loops
  readonly now: () => number
  /** This runner's projects, for the word its terminals' project goes by. */
  readonly projects: () => readonly Place[]
  /** A linked runner, by id, as the links know it. */
  readonly runner: (runnerId: string) => LinkedRunner | undefined
}

/** Whether a state is one a message stays in for good. */
const final = (state: MessageState | null): boolean => state === "delivered" || state === "gone"

/** The answer a post refused with. */
const refusal = (
  reason: PostRefusal,
  extra: Omit<Extract<LinkPostAnswer, { ok: false }>, "ok" | "reason"> = {},
): LinkPostAnswer => ({ ok: false, reason, ...extra })

/** What the person did to a shared thread, as a link passes it on. */
export type ThreadAction = "release" | "stop"

// How far a duration heard from a linked runner may move between its words, by the time each
// took to arrive, before it is a new one.
const jitterMs = 5_000

// How long a message for another machine waits here, that machine unreachable, before its
// sender is told (architecture/multi-runner.md, step 2).
const unacceptedMs = 3 * 60_000

/** Whether a thread is between these two terminals, either way round. */
const pairOf = (thread: Thread, a: string, b: string): boolean => {
  const [one, two] = thread.between
  return (one === a && two === b) || (one === b && two === a)
}

/** Messages with agents on linked runners, as messaging keeps them (see the file's head). */
export class Linked {
  /**
   * Why a linked runner refused posts whose send still waits for them, by message id, in the
   * words their sender reads; taken once by the send's answer.
   */
  private readonly refusals = new Map<string, string>()
  /** Which accepted posts woke their recipient, for the send that waits on them. */
  private readonly woken = new Set<string>()
  /** The sends waiting on their posts' answers, by message id: their refusals are said there. */
  private readonly settling = new Set<string>()

  constructor(private readonly host: LinkedHost) {}

  // ---- As the sender's runner ----------------------------------------------------------------

  /** The messages kept for the runner's agents that it hasn't accepted yet, oldest first. */
  unaccepted(runnerId: string): readonly Message[] {
    return [...this.host.store.messages()]
      .filter(
        (message) =>
          isHanded(message) &&
          message.to.runner === runnerId &&
          message.handed.acceptedAt === null &&
          message.handed.state !== "gone",
      )
      .toSorted((a, b) => a.sentAt - b.sentAt)
  }

  /** How many messages wait here for the runner to accept them: a machine's `waiting`. */
  waitingFor(runnerId: string): number {
    return this.unaccepted(runnerId).length
  }

  /** The ids of the messages the runner accepted that aren't yet delivered or gone. */
  open(runnerId: string): readonly string[] {
    return [...this.host.store.messages()]
      .filter(
        (message) =>
          isHanded(message) &&
          message.to.runner === runnerId &&
          message.handed.acceptedAt !== null &&
          !final(message.handed.state),
      )
      .map(({ id }) => id)
  }

  /**
   * What a kept message posts to its runner; undefined for one no longer kept, or no longer
   * waiting to be accepted.
   */
  postOf(messageId: string): LinkPost | undefined {
    const { store, holds, now } = this.host
    const message = store.message(messageId)
    if (!message || !isHanded(message) || message.handed.acceptedAt !== null) return undefined
    // The person's pause keeps it in the queue, held, until they resume.
    if (store.isPaused()) return undefined
    if (message.handed.state === "gone" || message.from.kind !== "agent") return undefined
    const thread = store.thread(message.thread)
    if (!thread?.link) return undefined
    return {
      id: message.id,
      thread: thread.link.thread,
      hop: message.hop,
      run: holds.run(thread.id)?.count ?? 0,
      quiet: holds.wasIdle(message.id),
      from: {
        terminalId: message.from.terminalId,
        handle: message.from.handle,
        projectId: message.projectId,
        project: message.from.project ?? this.wordOf(message.projectId),
        agent: message.from.agent,
      },
      to: { terminalId: message.to.terminalId, handle: message.to.handle },
      text: message.text,
      age: Math.max(0, (now() - message.sentAt) / 1000),
    }
  }

  /** A send waits on these posts' answers: a refusal meanwhile is said in its answer. */
  awaiting(ids: readonly string[]): void {
    for (const id of ids) this.settling.add(id)
  }

  /**
   * The send stopped waiting on a post: why it was refused, if it was (said once, the message
   * forgotten), and whether its recipient was asleep and woken for it.
   */
  settled(id: string): { readonly refused?: string; readonly asleep: boolean } {
    this.settling.delete(id)
    const refused = this.refusals.get(id)
    this.refusals.delete(id)
    const asleep = this.woken.delete(id)
    return { ...(refused !== undefined && { refused }), asleep }
  }

  /**
   * The runner answered a post: accepted, it stands where that runner said; refused while its
   * send waits, nothing of it is kept and the send says why; refused later, it is gone, and its
   * sender is told once. One gone here meanwhile (its thread stopped, its link removed) stays
   * gone, whatever the answer: the stop yet to reach that runner ends it there too.
   */
  answered(messageId: string, answer: LinkPostAnswer, text?: string): void {
    const { store, holds, now } = this.host
    const message = store.message(messageId)
    if (!message || !isHanded(message) || message.handed.state === "gone") return
    if (answer.ok) {
      if (answer.asleep && this.settling.has(messageId)) this.woken.add(messageId)
      holds.setRun(message.thread, { count: answer.run, senders: [] })
      store.put({
        ...message,
        // Delivered by the time it was answered, as a post sent again after a lost answer is.
        deliveredAt: message.deliveredAt ?? (answer.state === "delivered" ? now() : null),
        handed: {
          acceptedAt: now(),
          state: answer.state,
          gone: null,
          ...(answer.held !== null && { held: answer.held }),
        },
      })
      return
    }
    if (this.settling.has(messageId)) {
      this.refusals.set(messageId, text ?? this.refusalText(message, answer))
      store.discard(message)
      return
    }
    store.noteGone(message, `refused-${answer.reason}`)
    store.put({
      ...message,
      notified: false,
      stopped: answer.reason === "stopped",
      handed: { ...message.handed, state: "gone", gone: answer.reason },
    })
  }

  /** What the runner's later word says of a post it accepted, or of a thread the two share. */
  followed(runnerId: string, change: FollowChange): void {
    const { store, now } = this.host
    if (change.type === "thread") {
      const thread = this.shared(runnerId, change.id)
      // A stop there holds here too, should its own call have been lost; nothing passes back.
      if (thread && change.stopped && !stopBlocks(thread, now())) this.stop(thread.id)
      return
    }
    if (change.type !== "message") return
    const message = store.message(change.id)
    if (!message || !isHanded(message) || message.to.runner !== runnerId) return
    const { handed } = message
    // Gone here (its link removed, its thread stopped) is gone for good, whatever that says.
    if (handed.state === "gone") return
    const gone = change.state === "gone"
    // A hold's start as first heard: each later word moves it by the time it took to arrive,
    // which isn't a new hold, so it is told once.
    const heard = change.waits === undefined ? undefined : now() - change.waits.for * 1000
    const kept = handed.waits
    const waits =
      change.waits === undefined || heard === undefined
        ? undefined
        : {
            why: change.waits.why,
            since:
              kept?.why === change.waits.why && Math.abs(kept.since - heard) < jitterMs
                ? kept.since
                : heard,
          }
    const next: Message = {
      ...message,
      ...(gone && { notified: false }),
      ...(gone && change.gone === "stopped" && { stopped: true }),
      // Read once, by this runner's clock: a later word doesn't move it.
      deliveredAt:
        message.deliveredAt ??
        (change.deliveredAgo === null ? null : now() - change.deliveredAgo * 1000),
      handed: {
        acceptedAt: handed.acceptedAt ?? now(),
        state: change.state,
        gone: gone ? (change.gone ?? "unknown") : null,
        ...(change.held !== null && { held: change.held }),
        ...(waits && { waits }),
      },
    }
    if (JSON.stringify(next) !== JSON.stringify(message)) store.put(next)
  }

  /**
   * The link to a runner was removed: what waits on it to accept or deliver it is gone, its
   * sender told once, so nothing waits on a machine that is gone; the release and stop it
   * was yet to hear are dropped.
   */
  unlinked(runnerId: string): void {
    const { store } = this.host
    for (const message of store.messages()) {
      if (!isHanded(message) || message.to.runner !== runnerId) continue
      if (final(message.handed.state)) continue
      store.noteGone(message, "unlinked")
      store.put({
        ...message,
        notified: false,
        handed: { ...message.handed, state: "gone", gone: "unknown" },
      })
    }
    for (const thread of store.threads())
      if (thread.link?.runner === runnerId && thread.link.pending.length > 0)
        store.putThread({ ...thread, link: { ...thread.link, pending: [] } })
  }

  /** The threads shared with a runner with a release or stop it is yet to hear, oldest first. */
  pending(runnerId: string): readonly Thread[] {
    return [...this.host.store.threads()]
      .filter((thread) => thread.link?.runner === runnerId && thread.link.pending.length > 0)
      .toSorted((a, b) => a.lastAt - b.lastAt)
  }

  /** The runner heard the first release or stop a thread held for it. */
  passed(threadId: string, action: ThreadAction): void {
    const thread = this.host.store.thread(threadId)
    if (!thread?.link || thread.link.pending[0] !== action) return
    this.host.store.putThread({
      ...thread,
      link: { ...thread.link, pending: thread.link.pending.slice(1) },
    })
  }

  /**
   * The messages kept for linked runners' agents that a sender's next answer tells it of,
   * held at least `longHoldMs` there, as `Holds.heldFrom` tells of local ones: by recipient,
   * why and since when.
   */
  heldFacts(terminalId: string): readonly string[] {
    const { store, now } = this.host
    type Held = { to: string; ids: string[]; waits: Waits | null; since: number }
    const held = new Map<string, Held>()
    type Kept = { to: string; word: string; ids: string[]; since: number }
    const kept = new Map<string, Kept>()
    for (const message of store.messages()) {
      if (!isHanded(message) || message.from.kind !== "agent") continue
      if (message.from.terminalId !== terminalId) continue
      // Kept here, as its machine can't be reached (not the person's pause): told once, at 3
      // minutes, as the design has it.
      if (message.handed.acceptedAt === null) {
        if (message.handed.state === "gone" || store.isPaused()) continue
        if (now() - message.sentAt < unacceptedMs || !store.tellHold(message.id, message.sentAt))
          continue
        const word =
          (message.to.runner && this.host.runner(message.to.runner)?.word) ?? "that machine"
        const each: Kept = kept.get(message.to.terminalId) ?? {
          to: address(message.to.handle, message.to.project),
          word,
          ids: [],
          since: message.sentAt,
        }
        each.since = Math.min(each.since, message.sentAt)
        each.ids.push(message.id)
        kept.set(message.to.terminalId, each)
        continue
      }
      const waits = message.handed.waits
      if (!waits || message.handed.state !== "queued" || now() - waits.since < longHoldMs) continue
      if (!store.tellHold(message.id, waits.since)) continue
      const each: Held = held.get(message.to.terminalId) ?? {
        to: address(message.to.handle, message.to.project),
        ids: [],
        waits: waits.why === "other" ? null : waits.why,
        since: waits.since,
      }
      each.since = Math.min(each.since, waits.since)
      each.ids.push(message.id)
      held.set(message.to.terminalId, each)
    }
    return [
      ...[...kept.values()].map(({ ids, to, word, since }) => keptFact(ids, to, word, since)),
      ...[...held.values()].map(({ ids, to, waits, since }) => holdFact(ids, to, waits, since)),
    ]
  }

  // ---- As the recipient's runner -------------------------------------------------------------

  /**
   * A linked runner's message for one of this runner's terminals: judged as the recipient half
   * of a local send (the terminal and its agent, a stopped thread, the 50 waiting, the size,
   * the loop rule, the pause), and kept as an ordinary message from a remote sender, or why
   * not. The same id from the same runner answers where it stands now.
   */
  arrive(post: LinkPost, runner: LinkedRunner): LinkPostAnswer {
    const { sessions, store, holds, loops, now } = this.host
    if (store.closed) return refusal("closing")
    const known = store.message(post.id)
    if (known) {
      if (
        known.from.kind === "agent" &&
        known.from.runner === runner.id &&
        known.text === post.text
      )
        return this.answerOf(known)
      throw new DomainError("CONFLICT", "Another message has that id.")
    }
    // A runner speaks for its own terminals only, never for one here.
    if (sessions.get(post.from.terminalId))
      throw new DomainError("FORBIDDEN", "That terminal is one of this runner's own.")
    const live = sessions.get(post.to.terminalId)
    if (!live) return refusal("no-terminal")
    if (live.handle !== post.to.handle) {
      const holder = sessions.of(live.projectId).find((each) => each.handle === post.to.handle)
      return refusal("handle-moved", {
        ...(holder && {
          holder: { terminalId: holder.terminalId, handle: holder.handle, title: null },
        }),
      })
    }
    const deliverable = deliverableAgent(live)
    if (!deliverable.ok)
      return deliverable.code === "untrusted" && live.untrusted
        ? refusal("untrusted", { agent: live.untrusted })
        : refusal("no-agent")
    const at = now()
    // Only the threads shared with that runner: a post never reaches into one between this
    // runner's own terminals, or with another runner's.
    const shared = [...store.threads()].filter((thread) => thread.link?.runner === runner.id)
    const stopped = stoppedBetween(shared, post.from.terminalId, live.terminalId, at)
    if (stopped)
      return refusal("stopped", {
        for: Math.max(0, (threadMs - (at - Math.max(stopped.lastAt, stopped.stoppedAt!))) / 1000),
      })
    const waitingThere = [...store.messages()].filter(
      (each) => !each.response && each.to.terminalId === live.terminalId && undelivered(each),
    ).length
    if (waitingThere >= maxUndelivered) return refusal("full")
    // The pair's live thread first, which both ends settle on by the smaller id, though one end
    // let the thread lapse and began another meanwhile; else the one the post names, should it
    // have lapsed here.
    const named = this.shared(runner.id, post.thread)
    if (named && !pairOf(named, post.from.terminalId, live.terminalId))
      throw new DomainError("CONFLICT", "That thread is another pair's.")
    const known2 = threadBetween(shared, post.from.terminalId, live.terminalId, at) ?? named
    // The recipient's half of the loop rule, added to the sender's: idle when neither end
    // worked since the thread's previous message, each judged by its own runner's clock.
    const quietHere =
      known2 !== undefined && loops.worked(live.terminalId, known2.lastAt, at) === false
    const idle = post.quiet && quietHere
    const before = Math.max(post.run, (known2 && holds.run(known2.id)?.count) ?? 0)
    const run = known2?.heldFrom != null ? before : idle ? before + 1 : 0
    const starts = known2?.heldFrom == null && run >= idleToHold
    const heldFrom = starts ? post.hop : (known2?.heldFrom ?? null)
    const heldFor = starts ? ("loop" as const) : (known2?.heldFor ?? null)
    const ownWord = this.wordOf(live.projectId)
    // Both ends started a thread at once: the smaller id wins on both sides. A thread here that
    // lapsed with that id gives it up, as no other end goes by it any more.
    const linkId =
      known2?.link && known2.link.thread < post.thread ? known2.link.thread : post.thread
    const lapsed = this.shared(runner.id, linkId)
    if (lapsed && lapsed.id !== known2?.id)
      store.putThread({ ...lapsed, link: { ...lapsed.link!, thread: longId() } })
    const link = {
      thread: linkId,
      runner: runner.id,
      project: post.from.projectId,
      word: projectWord(post.from.project),
      pending: known2?.link?.pending ?? [],
    }
    const thread: Thread = known2
      ? {
          ...known2,
          hops: Math.max(known2.hops, post.hop),
          heldFrom,
          heldFor,
          lastAt: at,
          link,
        }
      : {
          id: store.freshThreadId(),
          between: [post.from.terminalId, live.terminalId],
          projects: [live.projectId, live.projectId],
          hops: post.hop,
          heldFrom,
          heldFor,
          lastAt: at,
          stoppedAt: null,
          link,
        }
    const message: Message = {
      id: post.id,
      projectId: live.projectId,
      thread: thread.id,
      hop: post.hop,
      from: {
        kind: "agent",
        terminalId: post.from.terminalId,
        handle: post.from.handle,
        agent: post.from.agent,
        sessionId: null,
        project: projectWord(post.from.project),
        runner: runner.id,
      },
      to: {
        terminalId: live.terminalId,
        handle: live.handle,
        agent: deliverable.agent,
        sessionId: deliverable.sessionId,
        project: ownWord,
      },
      text: post.text,
      // This runner's clock: its holds and waits compare only its own instants.
      // As old as its sender's runner says, up to a month: no older than a kept message gets.
      sentAt: at - Math.min(post.age, 30 * 24 * 3600) * 1000,
      state: waiting({ hop: post.hop }, thread, store.isPaused()),
      deliveredAt: null,
      notified: false,
      stopped: false,
      fromLead: false,
      toLead: false,
    }
    if (deliveredBytes(message) > maxDeliveryBytes) return refusal("too-large")
    if (
      holdOf(message, thread, store.isPaused()) === "release" &&
      holds.heldBetween(post.from.terminalId, live.terminalId) >= heldPerPair
    ) {
      if (known2 && starts) {
        store.putThread({ ...known2, heldFrom, heldFor })
        holds.setRun(known2.id, { count: run, senders: [] })
      }
      return refusal("held-full")
    }
    holds.setRun(thread.id, { count: run, senders: [] })
    if (idle) holds.idle(message.id)
    store.putThread(thread)
    store.put(message)
    return this.answerOf(store.message(message.id) ?? message, run)
  }

  /** Where each post from the runner stands now, of those named, and the threads they share. */
  standing(runnerId: string, ids: readonly string[]): readonly FollowChange[] {
    const { store, now } = this.host
    const messages: FollowChange[] = ids.map((id) => {
      const message = store.message(id)
      return message && message.from.kind === "agent" && message.from.runner === runnerId
        ? this.changeOf(message)
        : { type: "message", id, state: "gone", held: null, deliveredAgo: null, gone: "unknown" }
    })
    const threads: FollowChange[] = [...store.threads()]
      .filter(
        (thread) =>
          thread.link?.runner === runnerId &&
          (thread.heldFrom !== null || stopBlocks(thread, now())),
      )
      .map((thread) => this.threadChange(thread))
    return [...messages, ...threads]
  }

  /** Where every post from the runner stands, and the threads the two share, for the follow. */
  everything(runnerId: string): ReadonlyMap<string, FollowChange> {
    const { store } = this.host
    const all = new Map<string, FollowChange>()
    for (const message of store.messages())
      if (message.from.kind === "agent" && message.from.runner === runnerId)
        all.set(`m:${message.id}`, this.changeOf(message))
    for (const thread of store.threads())
      if (thread.link?.runner === runnerId)
        all.set(`t:${thread.link.thread}`, this.threadChange(thread))
    return all
  }

  /** A post from a runner, as the follow says where it stands. */
  private changeOf(message: Message): FollowChange {
    const { now, sessions, holds } = this.host
    const state = message.state === "remote" ? "queued" : message.state
    const live = sessions.get(message.to.terminalId)
    const since = live ? holds.heldSince(live, message) : undefined
    const waits: Waits | null = live ? holds.waitsOf(live) : null
    return {
      type: "message",
      id: message.id,
      state,
      held: state === "held" ? (this.host.store.holdOf(message) ?? "release") : null,
      deliveredAgo:
        message.deliveredAt === null ? null : Math.max(0, (now() - message.deliveredAt) / 1000),
      ...(state === "gone" && { gone: this.goneWhy(message) }),
      ...(since !== undefined &&
        state === "queued" && {
          waits: { why: waits ?? "other", for: Math.max(0, (now() - since) / 1000) },
        }),
    }
  }

  private threadChange(thread: Thread): FollowChange {
    return {
      type: "thread",
      id: thread.link!.thread,
      held: thread.heldFrom !== null,
      stopped: stopBlocks(thread, this.host.now()),
    }
  }

  /** Why a post this runner accepted won't arrive, as the follow names it. */
  private goneWhy(message: Message): "closed" | "session-ended" | "stopped" {
    if (message.stopped) return "stopped"
    return this.host.sessions.has(message.to.terminalId) ? "session-ended" : "closed"
  }

  /** What a post answers of the message it made, or found by its id. */
  private answerOf(message: Message, run?: number): LinkPostAnswer {
    const { sessions, store, holds } = this.host
    const state = message.state === "remote" ? "queued" : message.state
    return {
      ok: true,
      state,
      held: state === "held" ? (store.holdOf(message) ?? "release") : null,
      run: run ?? holds.run(message.thread)?.count ?? 0,
      asleep: state === "queued" && sessions.asleep(message.to.terminalId),
    }
  }

  // ---- The person's release and stop ---------------------------------------------------------

  /**
   * The person released or stopped a thread on a linked runner, which passed it on: this
   * runner does the same to what it holds of it, and passes nothing back. Idempotent; a thread
   * it doesn't have is nothing to do.
   */
  passedOn(runnerId: string, linkThread: string, action: ThreadAction): void {
    const thread = this.shared(runnerId, linkThread)
    if (!thread) return
    if (action === "release") this.host.holds.release(thread.id)
    else this.stop(thread.id)
  }

  /**
   * Stops a thread here: as `Holds.stop`, and its messages kept for the linked runner that it
   * hasn't accepted are gone at once, so nothing in the post queue goes out after the stop.
   */
  stop(threadId: string): void {
    const { store, holds } = this.host
    holds.stop(threadId)
    for (const message of store.messages()) {
      if (message.thread !== threadId || !isHanded(message)) continue
      if (message.handed.acceptedAt !== null || message.handed.state === "gone") continue
      store.noteGone(message, "thread-stopped")
      store.put({
        ...message,
        notified: false,
        stopped: true,
        handed: { ...message.handed, state: "gone", gone: "stopped" },
      })
    }
  }

  /** Notes the person's release or stop of a shared thread for its runner to hear, in order. */
  pass(threadId: string, action: ThreadAction): boolean {
    const thread = this.host.store.thread(threadId)
    if (!thread?.link) return false
    this.host.store.putThread({
      ...thread,
      link: { ...thread.link, pending: [...thread.link.pending, action] },
    })
    return true
  }

  // ---- Shared ---------------------------------------------------------------------------------

  /** The thread shared with a runner by the id the two know it by. */
  private shared(runnerId: string, linkThread: string): Thread | undefined {
    for (const thread of this.host.store.threads())
      if (thread.link?.runner === runnerId && thread.link.thread === linkThread) return thread
    return undefined
  }

  /** The word this runner's project goes by in an address. */
  private wordOf(projectId: string): string {
    const place = this.host.projects().find(({ id }) => id === projectId)
    return projectWord(place?.name ?? projectId)
  }

  /** Why a linked runner refused a post, in the words its sender reads. */
  private refusalText(message: Message, answer: Extract<LinkPostAnswer, { ok: false }>): string {
    const named = mention(address(message.to.handle, message.to.project))
    const word = (message.to.runner && this.host.runner(message.to.runner)?.word) ?? "that machine"
    switch (answer.reason) {
      case "no-terminal":
        return `${named} is no longer open on ${word}. Call agents to see who is there now.`
      case "handle-moved":
        return (
          `${named} is another terminal now on ${word}` +
          (answer.holder?.title ? ` ("${answer.holder.title}")` : "") +
          ". Call agents to see who is there now."
        )
      case "untrusted":
        return untrustedThere(named, knownAgent(answer.agent ?? null), word)
      case "stopped":
        return (
          `The user stopped your thread with ${named} in Novadeck. ` +
          `Don't message ${named} about it again unless the user asks.`
        )
      case "full":
        return (
          `${named} already has ${maxUndelivered} messages waiting; wait for it to take them ` +
          "before sending more."
        )
      case "held-full":
        return (
          `refused: you and ${named} already have ${heldPerPair} messages waiting for the ` +
          "user's release; this one wasn't kept. Wait for the user rather than messaging " +
          `${named} again.`
        )
      case "too-large":
        return (
          `Delivered, this message would be too large for ${named}'s agent. ${named} is on ` +
          `${word}, another machine, where a path on this one is no use: send it in parts, or ` +
          "commit and push it so it can fetch it."
        )
      case "no-agent":
        return `${named} has no agent running there that Novadeck can deliver to.`
      default:
        return `${word} is stopping and couldn't keep the message; send it again once it's back.`
    }
  }
}
