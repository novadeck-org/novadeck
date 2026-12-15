import { statusHoldMs } from "@novadeck/core/agents/status-hold"
import type { ChatAnswer, ChatPermit, ChatRequest } from "@novadeck/core/conversation"
import {
  emptyInbox,
  type Inbox,
  type InboxAnswer,
  type InboxBinding,
  type InboxFinish,
  type InboxEntry,
  type InboxSource,
  type InboxState,
  type InboxTurn,
} from "@novadeck/core/inbox"
import {
  approvalEntryId,
  approvalLine,
  dialogMs,
  inboxEntries,
  type Asked,
  type WrittenEntry,
} from "@novadeck/core/inbox/entries"
import {
  answerLine,
  createInboxHistory,
  keptEntry,
  parseHistory,
  type InboxHistory,
} from "@novadeck/core/inbox/history"
import { answerEntry, createInboxTracker, keepInbox, keyOf } from "@novadeck/core/inbox/tracker"
import type { MessagesState } from "@novadeck/core/messages"
import type { Approval } from "@novadeck/core/port"
import { createStore, type Store } from "@novadeck/core/store"
import type { TerminalKey, TerminalMetadata, Workspace } from "@novadeck/core/types"
import {
  longHoldMs,
  type AgentDetail,
  type AskAnswer,
  type InboxEntry as WireEntry,
  type QuestionsAnswer,
} from "@novadeck/protocol"

import { reportCaught } from "../streams"
import { requestOf, rootOf } from "./conversations"
import { permitsOf, samePermits, takeBackOf } from "./permits"

// The runner's Inbox: what every agent terminal waits on the person for, as Inbox entries, built from what the UI already has: the terminals' statuses (a finished turn,
// its error, a usage limit), the messages held for release, and the requests of the agents
// that ask (read from `agents.detail`, opened only while one waits). Core's `inboxEntries` is
// the pure derivation; `createRunnerInbox` keeps it current and answers through the runner.

// How long a terminal's detail stays open once nothing waits on it, so a request that
// comes straight after is not missed, and how soon a lost one is opened again.
export const detailGraceMs = 5000
export const retryMs = 1000
const retryCapMs = 10_000
const replyTrackingLimit = 1000
// As many ids as the runner takes in one `read`.
const idsPerCall = 1000
const batchesOf = (ids: readonly string[]): string[][] =>
  Array.from({ length: Math.ceil(ids.length / idsPerCall) }, (_, index) =>
    ids.slice(index * idsPerCall, (index + 1) * idsPerCall),
  )
// How long an answer to trouble may leave its item standing before it can be answered again.
// Antigravity marks a turn's start at its first model call, which can take a while.
export const settleMs = 15_000
// How long after the connection came back the runner's streams are given to list what is there
// again, before an entry that is missing is taken to have ended.
export const relistMs = 3000

// An ask's answer as the runner takes it: several questions' answers by their own procedure.
const answerAsk = (
  streams: InboxStreams,
  id: string,
  answer: Extract<InboxAnswer, { kind: "ask" }>["answer"],
): Promise<void> =>
  answer.type === "questions"
    ? streams.inbox.answerQuestions(
        id,
        answer.answers.map(({ options, text }) => ({ options: [...options], text })),
      )
    : streams.inbox.answer(id, answer)

// The streams and calls the Inbox needs of the runner.
export type InboxStreams = {
  readonly person?: () => string | undefined
  readonly acting?: () => boolean
  readonly actingDisplay?: Store<boolean>
  readonly inbox: {
    readonly watch: () => AsyncIterableIterator<WireEntry[], undefined>
    readonly answer: (id: string, answer: AskAnswer) => Promise<void>
    readonly answerQuestions: (id: string, answers: QuestionsAnswer) => Promise<void>
    readonly read: (ids: readonly string[]) => Promise<void>
    readonly dismiss: (id: string) => Promise<void>
  }
  readonly detail: (terminalId: string) => AsyncIterableIterator<AgentDetail, undefined>
  // Where the runner keeps the shipping gate's standing permits and takes one back, and whether
  // the gate is on: while it is, every running agent's detail is followed for its permits.
  // Absent where it has none, and no permit shows.
  readonly takeBack?: (terminalId: string, permit: string) => Promise<{ readonly ended: boolean }>
  readonly gate?: Store<boolean>
  // Agents' requests waiting for the person's approval, and how one is answered. Absent where
  // the runner asks none.
  readonly approvals?: {
    readonly pending: Store<readonly Approval[]>
    // `failed` hears of an answer the runner refused, which waits on the person again.
    readonly answer: (requestId: string, approved: boolean, failed?: () => void) => void
  }
  readonly answer: (key: TerminalKey, request: string, answer: ChatAnswer) => Promise<void>
  readonly send: (
    key: TerminalKey,
    text: string,
    options?: { readonly automatic?: true; readonly by?: "agent" },
  ) => Promise<unknown>
  readonly interrupt: (key: TerminalKey) => Promise<string | null>
  // The messages' own, which track their progress in the messages state.
  readonly release: (thread: string) => void
  readonly stop: (thread: string) => void
}

export type RunnerInbox = Inbox & {
  readonly bind: NonNullable<Inbox["bind"]>
  readonly turns: NonNullable<Inbox["turns"]>
  readonly readFinishes: NonNullable<Inbox["readFinishes"]>
  // Says what the person answered a dialog with, which a chat answers too, for the entry it
  // resolves.
  readonly answered: (requestId: string, request: ChatRequest, answer: ChatAnswer) => void
  // Says the person took a permit back from the chat, for the entry it resolves; `failed` when
  // the call did not end it, which forgets that again.
  readonly takenBack: (terminalId: string, permit: string, failed?: true) => void
  // Says the person answered an approval in its dialog, for the entry it resolves; `failed` when
  // the runner refused the answer, which forgets that again.
  readonly approved: (requestId: string, approved: boolean, failed?: true) => void
  // Ends every stream it opened; the backend is stopping.
  readonly end: () => void
  // Opens them again, for the binding there is; the backend started again after `end`.
  readonly follow: () => void
}

type Reading = {
  alive: boolean
  requests: readonly Asked[]
  permits: readonly ChatPermit[]
  stream: AsyncIterableIterator<AgentDetail, undefined> | undefined
  closing: ReturnType<typeof setTimeout> | undefined
  retrying: ReturnType<typeof setTimeout> | undefined
  backoff: number
}

// The entries that are an ask, a tell or a done; a finished turn is `turnOf`.
type NotATurn = WireEntry & { readonly content: WrittenEntry["content"] }
const notATurn = (entry: WireEntry): entry is NotATurn => entry.content.kind !== "turn"

const turnOf = (entry: WireEntry): InboxTurn | undefined => {
  const { content } = entry
  if (content.kind !== "turn") return undefined
  return {
    id: entry.id,
    projectId: entry.projectId,
    workspaceSessionId: entry.workspaceSessionId,
    terminalId: entry.terminalId,
    handle: entry.handle,
    agent: entry.agent,
    at: entry.at,
    outcome: content.outcome,
    reply: content.reply,
    error: content.error,
    files: content.files,
  }
}

const sameTurns = (
  a: readonly InboxTurn[] | undefined,
  b: readonly InboxTurn[] | undefined,
): boolean => a === b || (!!a && !!b && JSON.stringify(a) === JSON.stringify(b))

const askedOf = (detail: AgentDetail): readonly Asked[] => {
  const root = rootOf(detail)
  return detail.requests.map((request) => ({
    request: requestOf(request, root),
    askedAt: request.askedAt,
  }))
}

export const createRunnerInbox = (
  streams: InboxStreams,
  messages: Store<MessagesState>,
  {
    now = Date.now,
    // Keeps a call the backend waits for before it stops, as its other calls are.
    track = (work) => work,
    // The resolved entries it made, as the runner kept them (`JSON` each), and how it keeps them.
    history: savedEntries = [],
    saveHistory = () => {},
    status,
  }: {
    now?: () => number
    track?: <T>(work: Promise<T>) => Promise<T>
    history?: readonly string[]
    saveHistory?: (entries: readonly string[]) => void
    // The connection's status, where the backend has one: while it is down, and until the
    // streams have listed again once it is back, no entry that is missing has ended.
    status?: () => AsyncIterableIterator<{ readonly state: string }>
  } = {},
): RunnerInbox => {
  const state = createStore<InboxState>(emptyInbox)
  // What it kept of the entries that ended, which the runner can't tell of, and how each ended.
  const endings: InboxHistory = createInboxHistory({
    saved: parseHistory(savedEntries),
    save: (entries) => saveHistory(entries.map(keptEntry)),
    now,
  })
  let binding: InboxBinding | null = null
  // Whether the runner's entries are listed now: until they are again, an entry of theirs that
  // is missing has not ended.
  let streaming = false
  // Whether the connection is up, whether the entries were listed since it last came back, and
  // until when its other streams are given to list again.
  let linked = true
  let relisted = true
  let relistedBy = 0
  let statuses: AsyncIterableIterator<{ readonly state: string }> | undefined
  // Asks and tells, as the runner last listed them, and its finished turns (undefined until
  // the first listing, and after the listing ended for good).
  let entries: readonly NotATurn[] = []
  // When each of them and each turn came, on this clock: what an agent writes and how its turn
  // ended wait `statusHoldMs` to show, as its status does; the first listing of a watch was
  // there before, and shows at once.
  const arrived = new Map<string, number>()
  let listed: readonly InboxTurn[] | undefined
  const turns = createStore<readonly InboxTurn[] | undefined>(undefined)
  // The turn entries read on the person's looking: out of `turns` at once, until a listing no
  // longer holds them. `inflight` the ones whose read is on its way; `queued` the ones to
  // send at the end of this tick.
  const hidden = new Set<string>()
  const inflight = new Set<string>()
  let queued: string[] = []
  let readRetry: ReturnType<typeof setTimeout> | undefined
  let backoff = retryMs
  let entriesStream: AsyncIterableIterator<WireEntry[], undefined> | undefined
  const stopEntries = (): void => {
    const stream = entriesStream
    entriesStream = undefined
    streaming = false
    entries = []
    forgetTurns()
    void stream?.return?.()?.catch?.(() => {})
  }
  const forgetTurns = (): void => {
    listed = undefined
    hidden.clear()
    inflight.clear()
    queued = []
    clearTimeout(readRetry)
    readRetry = undefined
    backoff = retryMs
  }
  let unsubscribe: (() => void)[] = []
  const readings = new Map<string, Reading>()
  // What the person answered, what failed, and when an answer is given up on.
  const tracker = createInboxTracker({ settleMs, changed: () => recompute(), track })
  // Keep recent replies until delivery is known, their terminal closes or observed history goes.
  const replies = new Map<
    string,
    { readonly thread: string; readonly source: InboxSource; readonly observed: boolean }
  >()
  // Set while the backend is stopped: nothing opens or recomputes until it follows again.
  let ended = false

  const close = (id: string): void => {
    const reading = readings.get(id)
    if (!reading) return
    readings.delete(id)
    reading.alive = false
    clearTimeout(reading.closing)
    clearTimeout(reading.retrying)
    const { stream } = reading
    reading.stream = undefined
    void stream?.return?.()?.catch?.(() => {})
  }

  const connect = (id: string, reading: Reading): void => {
    if (ended) return
    let stream: AsyncIterableIterator<AgentDetail, undefined>
    try {
      stream = streams.detail(id)
    } catch {
      return retry(id, reading)
    }
    reading.stream = stream
    void (async () => {
      try {
        for await (const snapshot of stream) {
          if (!reading.alive || reading.stream !== stream) return
          reading.requests = askedOf(snapshot)
          const standing = permitsOf(snapshot)
          if (!samePermits(reading.permits, standing)) reading.permits = standing
          reading.backoff = retryMs
          recompute()
        }
      } catch {
        // The terminal is gone, or the runner is: opened again while something waits on it.
      }
      if (!reading.alive || reading.stream !== stream) return
      reading.stream = undefined
      retry(id, reading)
    })()
  }

  const retry = (id: string, reading: Reading): void => {
    reading.retrying = setTimeout(() => {
      reading.retrying = undefined
      if (reading.alive) connect(id, reading)
    }, reading.backoff)
    reading.backoff = Math.min(reading.backoff * 2, retryCapMs)
  }

  // Details stay open for the terminals whose agent has a request waiting, and a while
  // after; with the shipping gate on, for those whose summary says permits stand there, which
  // only the detail lists.
  const follow = (workspace: Workspace): void => {
    const waiting = new Set<string>()
    const permitting = !!streams.takeBack && streams.gate?.getSnapshot() === true
    for (const project of workspace.projects)
      for (const session of project.history)
        for (const terminal of session.state.roster.terminals)
          if (
            terminal.state === "running" &&
            terminal.agent &&
            (terminal.agent.attention || (permitting && !!terminal.agent.permits))
          )
            waiting.add(terminal.id)
    for (const id of waiting) {
      const known = readings.get(id)
      if (known) {
        clearTimeout(known.closing)
        known.closing = undefined
        continue
      }
      const reading: Reading = {
        alive: true,
        requests: [],
        permits: [],
        stream: undefined,
        closing: undefined,
        retrying: undefined,
        backoff: retryMs,
      }
      readings.set(id, reading)
      connect(id, reading)
    }
    for (const [id, reading] of readings)
      if (!waiting.has(id) && reading.closing === undefined)
        reading.closing = setTimeout(() => {
          close(id)
          recompute()
        }, detailGraceMs)
  }

  // Sends the reads of turn entries, as many ids at a time as the runner takes. A failed one is
  // tried again with the next listing, or after a backoff, never because of its own change.
  const sendReads = (ids: readonly string[]): void => {
    const next = binding
    if (!next || ended) return
    const fresh = ids.filter((id) => !inflight.has(id))
    for (const batch of batchesOf(fresh)) {
      for (const id of batch) inflight.add(id)
      track(Promise.resolve().then(() => streams.inbox.read(batch))).then(
        () => {
          if (binding !== next) return
          for (const id of batch) inflight.delete(id)
          backoff = retryMs
        },
        () => {
          if (binding !== next) return
          for (const id of batch) inflight.delete(id)
          clearTimeout(readRetry)
          readRetry = setTimeout(() => {
            readRetry = undefined
            retryReads()
          }, backoff)
          backoff = Math.min(backoff * 2, retryCapMs)
        },
      )
    }
  }

  // Sends again the reads that are still listed and not on their way.
  const retryReads = (): void => {
    if (!listed) return
    const held = new Set(listed.map(({ id }) => id))
    sendReads([...hidden].filter((id) => held.has(id)))
  }

  // Hides turn entries at once and reads them; an entry already hidden is left to its retry.
  const hide = (ids: readonly string[]): void => {
    const fresh = ids.filter((id) => !hidden.has(id))
    if (fresh.length === 0) return
    for (const id of fresh) hidden.add(id)
    if (queued.length === 0)
      queueMicrotask(() => {
        const send = queued
        queued = []
        sendReads(send)
      })
    queued.push(...fresh)
    recompute()
  }

  // A change that a subscriber to `turns` answers with a read (the UI's view-read) recomputes
  // inside this one: it is run again after, not nested, so what publishes is the latest.
  let computing = false
  let dirty = false
  const recompute = (): void => {
    if (computing) {
      dirty = true
      return
    }
    computing = true
    try {
      do {
        dirty = false
        compute()
      } while (dirty)
    } finally {
      computing = false
    }
  }

  const noteArrivals = (listing: readonly { readonly id: string }[], at: number): void => {
    const ids = new Set(listing.map(({ id }) => id))
    for (const id of arrived.keys()) if (!ids.has(id)) arrived.delete(id)
    for (const id of ids) if (!arrived.has(id)) arrived.set(id, at)
  }
  // How long an entry still waits to show.
  const heldFor = ({ id }: { readonly id: string }, at: number): number =>
    Math.max(0, (arrived.get(id) ?? -Infinity) + statusHoldMs - at)

  const compute = (): void => {
    if (!binding || ended) return
    const workspace = binding.workspace.getSnapshot()
    const at = now()
    const visible = listed?.filter((turn) => !hidden.has(turn.id) && heldFor(turn, at) === 0)
    if (!sameTurns(turns.getSnapshot(), visible)) turns.update(() => visible)
    follow(workspace)
    const requests = Object.fromEntries(
      [...readings].map(([id, reading]) => [id, reading.requests] as const),
    )
    // Permits only show while the gate is on, as the runner sends none otherwise.
    const permits = Object.fromEntries(
      streams.takeBack && streams.gate?.getSnapshot() === true
        ? [...readings].map(([id, reading]) => [id, reading.permits] as const)
        : [],
    )
    const found = inboxEntries({
      workspace,
      turns: visible ?? [],
      messages: messages.getSnapshot(),
      entries: entries.filter((entry) => heldFor(entry, at) === 0),
      requests,
      permits,
      approvals: streams.approvals?.pending.getSnapshot() ?? [],
      now: at,
      longHoldMs,
    })
    const resolved = endings.view(
      found,
      { workspace, messages: messages.getSnapshot() },
      streaming && listed !== undefined && linked && relisted && at >= relistedBy,
    )
    // The failed turns whose agent moved on are resolved: their stored entries are read.
    if (resolved.read.length > 0) hide(resolved.read)
    const { items, answering, failed: shown } = tracker.view(resolved.entries)

    // A held thread's release or stop is tracked with the messages, so a pane's counts too.
    const { releasing, failed: refused } = messages.getSnapshot()
    const rest: Record<string, string> = shown
    const threads = new Map(
      Object.values(messages.getSnapshot().terminals).flatMap((listing) =>
        listing.threads.map((thread) => [thread.id, thread] as const),
      ),
    )
    for (const [id, reply] of replies) {
      const history = threads.get(reply.thread)
      const lost = history?.messages.some(
        (message) =>
          message.inboxState === "undelivered" ||
          (message.inbox === "answer" && message.state === "gone" && message.deliveredAt === null),
      )
      if (
        history?.messages.some(
          (message) => message.inbox === "answer" && message.state === "delivered",
        )
      ) {
        replies.delete(id)
      } else if (lost || !terminalOf(reply.source)) {
        const message = "Your reply was not delivered because the agent's session ended."
        tracker.note(id, message)
        rest[id] = message
        replies.delete(id)
      } else if (!history && reply.observed) {
        replies.delete(id)
      } else if (history && !reply.observed) {
        replies.set(id, { ...reply, observed: true })
      }
    }
    for (const item of items)
      if (item.kind === "held") {
        const thread = item.held.threadId
        if (releasing[thread]) answering[item.id] = true
        if (refused[thread]) rest[item.id] = refused[thread]
      }
    state.update((current) => keepInbox(current, { items, answering, failed: rest }))

    // A request whose dialog is unread shows anyway once it has waited long enough, and a
    // hold once it has held long enough.
    tracker.wake([
      ...(resolved.wake === undefined ? [] : [resolved.wake]),
      ...[...entries, ...(listed ?? [])]
        .map((each) => heldFor(each, at))
        .filter((left) => left > 0),
      ...(relistedBy > at ? [relistedBy - at] : []),
      ...Object.values(requests)
        .flat()
        .filter(({ request }) => request.dialog === null)
        .map(({ askedAt }) => askedAt + dialogMs - at),
      ...Object.values(messages.getSnapshot().terminals).map(({ waitsSince }) =>
        waitsSince == null ? 0 : waitsSince + longHoldMs - at,
      ),
    ])
  }

  // Follows the runner's entries for the binding, until it is unbound or the backend stops. A
  // listing whose handling throws is reported, and the next one handled as usual.
  const watchEntries = (next: InboxBinding): void => {
    stopEntries()
    if (ended) return
    const stream = streams.inbox.watch()
    entriesStream = stream
    void (async () => {
      try {
        let first = true
        for await (const snapshot of stream) {
          if (entriesStream !== stream || binding !== next || ended) return
          try {
            streaming = true
            relisted = true
            entries = snapshot.filter(notATurn)
            listed = snapshot.flatMap((entry) => turnOf(entry) ?? [])
            noteArrivals([...entries, ...listed], first ? -Infinity : now())
            first = false
            const held = new Set(listed.map(({ id }) => id))
            for (const id of hidden) if (!held.has(id)) hidden.delete(id)
            recompute()
            retryReads()
          } catch (error) {
            reportCaught(error)
          }
        }
      } catch {
        // The client opens the stream again after a reconnection; one closed for good drops
        // its entries.
      }
      if (entriesStream !== stream) return
      entriesStream = undefined
      streaming = false
      entries = []
      forgetTurns()
      recompute()
    })()
  }

  const takeBack = streams.takeBack && takeBackOf(streams.takeBack, track)

  const find = (id: string): InboxEntry | undefined =>
    state.getSnapshot().items.find((item) => item.id === id)

  const terminalOf = (source: InboxSource): TerminalMetadata | undefined =>
    binding?.workspace
      .getSnapshot()
      .projects.find((project) => project.id === source.projectId)
      ?.history.find((session) => session.id === source.workspaceSessionId)
      ?.state.roster.terminals.find((terminal) => terminal.id === source.terminalId)

  // Only clear our own refusal, never a later answer's failure.
  const refused = new Map<string, string>()
  const blocked = (id: string): boolean => {
    const why = streams.person?.()
    if (!why) return false
    refused.set(id, why)
    tracker.fail(id, why)
    return true
  }
  const clearRefusals = () => {
    if (streams.actingDisplay?.getSnapshot() || !refused.size) return
    for (const [id, why] of refused) if (state.getSnapshot().failed[id] === why) tracker.forgive(id)
    refused.clear()
    recompute()
  }
  const answer = (id: string, given: InboxAnswer): void => {
    const item = find(id)
    // A resolved entry is no longer the agent's to be answered.
    if (!item || item.settled || !binding || state.getSnapshot().answering[id]) return
    if (given.kind === "ask" || given.kind === "request" || given.kind === "approval") {
      if (blocked(id)) return
    }
    const agent = streams.acting?.()
    const key = keyOf(item)
    if (item.kind === "ask" && given.kind === "ask") {
      replies.delete(id)
      replies.set(id, {
        thread: `t-${id.replaceAll("-", "")}`,
        source: item.source,
        observed: false,
      })
      if (replies.size > replyTrackingLimit) replies.delete(replies.keys().next().value!)
      return tracker.call(id, () => answerAsk(streams, id, given.answer), {
        onError: () => replies.delete(id),
      })
    }
    if (
      item.kind === "update" &&
      given.kind === "update" &&
      (item.update.type === "told" || item.update.type === "done")
    )
      return tracker.call(id, () => streams.inbox.read([id]))
    if (item.kind === "permit") endings.note(id, "takenBack")
    answerEntry(tracker, item, given, {
      request: (_, { request }, chat) => {
        endings.note(id, "answered", answerLine(request, chat))
        return streams.answer(key, request.id, chat).catch((error: unknown) => {
          endings.forget(id)
          throw error
        })
      },
      release: (thread) => {
        endings.note(id, "released")
        streams.release(thread)
      },
      stop: (thread) => {
        endings.note(id, "stopped")
        streams.stop(thread)
      },
      read: (ids) => {
        for (const each of ids) tracker.call(each, () => streams.inbox.read([each]))
      },
      forget: hide,
      send: (at, text, options) =>
        streams.send(at, text, agent ? { ...options, by: "agent" } : options),
      interrupt: (at) => streams.interrupt(at),
      approve: (requestId, approved) => {
        endings.note(id, "answered", approvalLine(approved))
        streams.approvals?.answer(requestId, approved, () => endings.forget(id))
      },
      takeBack: async (at, permit) => {
        if (!takeBack) throw new Error("This runner can't take a permit back.")
        try {
          await takeBack(at.terminalId, permit)
        } catch (error) {
          endings.forget(id)
          throw error
        }
      },
      terminal: () => terminalOf(item.source),
    })
  }

  // Reads told and done entries together, as Mark all read does: one runner call per batch
  // the runner takes, where answering each would be a save and a listing for every one.
  const read = (ids: readonly string[]): void => {
    if (!binding) return
    const { answering } = state.getSnapshot()
    const readable = ids.filter((id) => {
      const item = find(id)
      return (
        item?.kind === "update" &&
        !item.settled &&
        !answering[id] &&
        (item.update.type === "told" || item.update.type === "done")
      )
    })
    for (const batch of batchesOf(readable)) tracker.callAll(batch, () => streams.inbox.read(batch))
  }

  return {
    state,
    answer,
    read,
    see: (id) => {
      if (find(id)) tracker.see(id)
    },
    turns,
    answered: (requestId, request, chat) => {
      endings.note(`request:${requestId}`, "answered", answerLine(request, chat))
    },
    takenBack: (terminalId, permit, failed) => {
      const id = `permit:${terminalId}:${permit}`
      if (failed) endings.forget(id)
      else endings.note(id, "takenBack")
    },
    approved: (requestId, approved, failed) => {
      const id = approvalEntryId(requestId)
      if (failed) endings.forget(id)
      else endings.note(id, "answered", approvalLine(approved))
    },
    readFinishes: (finishes: readonly InboxFinish[]) => {
      if (!listed) return
      const wanted = new Set(finishes.map(({ context, terminalId }) => `${context}/${terminalId}`))
      hide(
        listed
          .filter((entry) =>
            wanted.has(`${entry.projectId}/${entry.workspaceSessionId}/${entry.terminalId}`),
          )
          .map(({ id }) => id),
      )
    },
    dismiss: (id) => {
      const item = find(id)
      // Only an open Novadeck ask: a harness's own question is answered in its dialog.
      if (
        !item ||
        item.kind !== "ask" ||
        item.settled ||
        !binding ||
        state.getSnapshot().answering[id]
      )
        return
      if (blocked(id)) return
      tracker.call(id, () => streams.inbox.dismiss(id), { silent: true })
    },
    bind: (next) => {
      binding = next
      unsubscribe = [
        next.workspace.subscribe(recompute),
        messages.subscribe(recompute),
        ...(streams.actingDisplay ? [streams.actingDisplay.subscribe(clearRefusals)] : []),
        ...(streams.gate ? [streams.gate.subscribe(recompute)] : []),
        ...(streams.approvals ? [streams.approvals.pending.subscribe(recompute)] : []),
      ]
      watchEntries(next)
      if (status) {
        const stream = status()
        statuses = stream
        void (async () => {
          try {
            for await (const each of stream) {
              if (statuses !== stream) return
              if (each.state === "connected") {
                if (!linked) {
                  linked = true
                  relistedBy = now() + relistMs
                }
              } else {
                linked = false
                relisted = false
              }
              recompute()
            }
          } catch {
            // The status ends with the connection; the next binding watches it again.
          }
        })()
      }
      recompute()
      return () => {
        if (binding !== next) return
        const watching = statuses
        statuses = undefined
        void watching?.return?.()?.catch?.(() => {})
        stopEntries()
        binding = null
        for (const stop of unsubscribe) stop()
        unsubscribe = []
        tracker.reset()
        for (const id of readings.keys()) close(id)
        replies.clear()
        turns.update(() => undefined)
        state.update(() => emptyInbox)
      }
    },
    follow: () => {
      if (!ended) return
      ended = false
      if (!binding) return
      watchEntries(binding)
      recompute()
    },
    end: () => {
      ended = true
      stopEntries()
      tracker.stop()
      for (const id of readings.keys()) close(id)
    },
  }
}
