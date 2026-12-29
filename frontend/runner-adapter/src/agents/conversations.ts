import {
  noConversation,
  type ChatAction,
  type ChatAnswer,
  type ChatBox,
  type ChatDialog,
  type ChatRecords,
  type ChatItem,
  type ChatPrompt,
  type ChatPermit,
  type ChatRequest,
  conflictFailure,
  InDoubt,
  notCleared,
  SettleInTerminal,
  withReturned,
  WordsLost,
  type Conversation,
  type Conversations,
} from "@novadeck/core/conversation"
import { promptRefusal } from "@novadeck/core/conversation/prompt-refusal"
import { doorbellOf, type MessagesState, type TerminalThreads } from "@novadeck/core/messages"
import { createStore, type MutableStore, type Store } from "@novadeck/core/store"
import { terminalKeyPath, type TerminalKey } from "@novadeck/core/types"
import {
  conflictReason,
  maxPromptImages,
  maxUploadBytes,
  newer,
  normalisedText,
  promptImageTypes,
  promptFailure,
  promptRefusal as protocolRefusal,
  transcriptLimits,
  type AgentDetail,
  type SliceChange,
  type RequestAnswer,
  type TranscriptChange,
  type TranscriptImageResult,
  type TranscriptItem,
} from "@novadeck/protocol"
import { hasCode } from "@novadeck/runner-client"
import { readTolerantly } from "@novadeck/wire"

import { permitsOf, samePermits, takeBackOf } from "./permits"

// The runner's conversations: each terminal's agent as `agents.detail` follows it, and
// the root agent's transcript as `agents.transcript` streams it. Reading a terminal
// starts with its first subscriber and stops a while after its last leaves, so
// switching views or sessions doesn't start it over; stopping always ends both streams.

export type ConversationStreams = {
  readonly detail: (terminalId: string) => AsyncIterableIterator<AgentDetail, undefined>
  // With `screen`, each change carries the agent's whole screen too.
  readonly slice: (
    terminalId: string,
    screen?: boolean,
  ) => AsyncIterableIterator<SliceChange, undefined>
  readonly transcript: (
    terminalId: string,
    actor: string,
  ) => AsyncIterableIterator<TranscriptChange, undefined>
  // The picture of a prompt image an item lists, by its session, offset and index.
  readonly transcriptImage: (
    terminalId: string,
    image: { readonly sessionId: string; readonly offset: number; readonly index: number },
  ) => Promise<TranscriptImageResult>
  readonly prompt: (
    terminalId: string,
    text: string,
    options?: {
      readonly automatic?: true
      readonly along?: true
      readonly setAside?: readonly string[]
      readonly ref?: string
      readonly images?: readonly string[]
      readonly at?: readonly number[]
    },
  ) => Promise<{
    readonly ref: string
    readonly tracked: boolean
    readonly returned?: string | null | undefined
  }>
  // Saves a pasted image on the runner's machine; resolves with its path there.
  readonly upload: (
    terminalId: string,
    file: { readonly name: string; readonly data: Uint8Array },
  ) => Promise<string>
  readonly interrupt: (
    terminalId: string,
    options?: { readonly setAside?: readonly string[] },
  ) => Promise<{
    readonly returned: string | null
    readonly images?: readonly string[] | undefined
    readonly at?: readonly number[] | undefined
  }>
  readonly keys: (terminalId: string, keys: string) => Promise<void>
  readonly takeBox: (terminalId: string) => Promise<{
    readonly returned: string | null
    readonly images?: readonly string[] | undefined
    readonly at?: readonly number[] | undefined
  }>
  readonly putBox: (terminalId: string, text: string) => Promise<{ readonly placed: boolean }>
  readonly clearBox: (terminalId: string, seen: string) => Promise<{ readonly cleared: boolean }>
  readonly answer: (terminalId: string, request: string, answer: RequestAnswer) => Promise<void>
  readonly saveDialog: (terminalId: string, request: string) => Promise<{ readonly path: string }>
  // Takes a shipping permit back; absent where the runner has no such call.
  readonly takeBack?: (terminalId: string, permit: string) => Promise<{ readonly ended: boolean }>
}

export type RunnerConversations = Conversations & {
  // The terminal moved to another session, still running, under `key` now: its conversation
  // goes on, and its doorbell follows its messages there.
  readonly moved: (key: TerminalKey) => void
  // The runner has the terminal's shell again, as a sleeper woke: its conversation, where one
  // is read and waits to open again, opens at once rather than on its next try.
  readonly ready: (key: TerminalKey) => void
  // Stops reading every terminal at once.
  readonly stop: () => void
}

// How long Enter waits behind the keys before it, in milliseconds: Codex reads an Enter right
// behind text as part of a paste, and puts a line break in its box.
export const enterGapMs = 150

// How long a terminal keeps being read after its last subscriber left, in milliseconds.
export const graceMs = 30_000

// How long a read again after a reset, or a long record still being read, may be quiet before
// what came of it shows, in milliseconds.
export const settleMs = 500

// How long a record still being read keeps what came of it from showing at most, in milliseconds:
// over a slow link a long one takes a while, and the chat fills in as it does.
export const holdMs = 2000

// How long a read that failed waits before it asks again, doubling with each failure up to the
// longest, in milliseconds.
export const retryMs = 1000
export const retryMaxMs = 15_000

// How many failed reads in a row it takes for a conversation that showed nothing to count as
// lost: until then it is loading, as the runner may not yet know where the transcript is.
export const failuresToLoaded = 3

// How long a turn may run before its session counts as having turned with no item to show for
// it, in milliseconds: the transcript's first line takes a moment to follow a prompt typed in
// the terminal.
export const turnGraceMs = 5000

// How long the agent's screen must stay something other than its idle box, with something drawn,
// before the chat counts it as that, in milliseconds: it is blank or still drawing as an agent
// starts, and a dialog that wants the person stays well past it.
export const screenGraceMs = 1500

// How long a transcript may be open with no word on what the record holds and no item before it
// counts as lost, in milliseconds: the runner always says once it has read it.
export const readMs = 10_000

type Stream<T> = AsyncIterableIterator<T, undefined>

const end = (stream: Stream<unknown> | undefined): void => {
  void stream?.return?.()?.catch?.(() => {})
}

// An item of a role or kind a newer runner tells of that this build doesn't know keeps its
// place, as a quiet row with its text: never dropped, so the chat never looks emptier than it is.
const itemOf = (session: string, item: TranscriptItem): ChatItem =>
  item.role === newer || item.kind === newer
    ? {
        ...knownItemOf(session, { ...item, role: "note", kind: "text", note: undefined }),
        run: null,
        outcome: null,
        note: { type: "newer" },
      }
    : knownItemOf(session, { ...item, role: item.role, kind: item.kind })

const knownItemOf = (
  session: string,
  item: TranscriptItem & {
    readonly role: Exclude<TranscriptItem["role"], typeof newer>
    readonly kind: Exclude<TranscriptItem["kind"], typeof newer>
  },
): ChatItem => ({
  id: `${session}:${item.index}`,
  at: item.at,
  role: item.role,
  kind: item.kind,
  text: item.text,
  truncated: item.truncated,
  tool: item.tool,
  call: item.call,
  author: item.author,
  run: item.run,
  outcome: item.outcome,
  scripted: item.scripted,
  interrupted: item.interrupted,
  ring: item.ring,
  note: item.note,
  ...(item.thinking && { thinking: item.thinking }),
  ...(item.images && { images: item.images }),
})

// The items once a batch arrived: each item at an index replaces everything from there on.
export const withBatch = (
  items: readonly ChatItem[],
  session: string,
  batch: readonly TranscriptItem[],
): readonly ChatItem[] => {
  const next = [...items]
  for (const item of batch) {
    if (item.index < next.length) next.length = item.index
    next.push(itemOf(session, item))
  }
  return next
}

// The root agent's ref in the agent's detail, or null before it has one.
export const rootOf = (detail: AgentDetail): string | null =>
  detail.actors.find((actor) => actor.role === "root")?.ref ?? null

// A request of the agent's detail, as the chat has it; `root` is the root agent's ref. One
// that asks without holding the agent (Codex's async questions) is marked `detached`.
export const requestOf = (
  request: AgentDetail["requests"][number],
  root: string | null,
): ChatRequest => ({
  id: request.ref,
  kind: request.kind,
  tool: request.tool,
  subject: request.subject,
  choices: request.choices,
  subagent: request.actor !== root,
  dialog: request.dialog,
  answered: request.answered,
  askedAt: request.askedAt,
  ...(request.detached && { detached: true as const }),
})

const none: readonly ChatPermit[] = []

const requestsOf = (detail: AgentDetail, root: string | null): readonly ChatRequest[] =>
  detail.requests.map((request) => requestOf(request, root))

// The receipts of the prompts given in the session, as the chat has them. A settled one
// keeps the words its receipt carried while pending, as the runner drops them, so the chat
// can show it until its item arrives.
const promptsOf = (detail: AgentDetail, before: readonly ChatPrompt[]): readonly ChatPrompt[] =>
  (detail.prompts ?? []).map(({ ref, text, sentAt, state, item }) => ({
    ref,
    text:
      text ??
      (state === "settled" ? (before.find((prompt) => prompt.ref === ref)?.text ?? null) : null),
    sentAt,
    state,
    item,
  }))

const samePrompts = (a: readonly ChatPrompt[], b: readonly ChatPrompt[]): boolean =>
  a.length === b.length &&
  a.every(
    (prompt, index) =>
      prompt.ref === b[index]!.ref &&
      prompt.text === b[index]!.text &&
      prompt.sentAt === b[index]!.sentAt &&
      prompt.state === b[index]!.state &&
      prompt.item === b[index]!.item,
  )

const sameBox = (a: ChatBox | null, b: ChatBox | null): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.text === b.text &&
    a.mode === b.mode &&
    a.tail === b.tail &&
    a.known === b.known)

// Dialogs are plain data a snapshot sends again whole, so they are the same when they read
// the same.
const sameDialog = (a: ChatDialog | null, b: ChatDialog | null): boolean =>
  a === b || (a !== null && b !== null && JSON.stringify(a) === JSON.stringify(b))

const sameRequests = (a: readonly ChatRequest[], b: readonly ChatRequest[]): boolean =>
  a.length === b.length &&
  a.every(
    (request, index) =>
      request.id === b[index]!.id &&
      request.kind === b[index]!.kind &&
      request.tool === b[index]!.tool &&
      request.subject === b[index]!.subject &&
      request.subagent === b[index]!.subagent &&
      request.answered === b[index]!.answered &&
      request.askedAt === b[index]!.askedAt &&
      request.choices.length === b[index]!.choices.length &&
      request.choices.every((choice, at) => choice === b[index]!.choices[at]) &&
      sameDialog(request.dialog, b[index]!.dialog),
  )

// The runner's own words for why it refused, where it gave any beyond its code.
const said = (error: unknown): string | undefined =>
  error instanceof Error &&
  error.message.trim() !== "" &&
  error.message !== (error as { code?: unknown }).code
    ? error.message
    : undefined

// Why the runner says a CONFLICT is one, where it says and this client knows the reason.
const conflictReasonOf = (error: { readonly data: unknown }) =>
  readTolerantly(conflictReason, error.data)?.reason

// The words a prompt took out of the agent's box before it failed, where it says.
// A conflict's data has its own `reason`, so only `returned` is read, whatever else is there.
const wordsOf = (error: { readonly data: unknown }): string | undefined => {
  const { returned } = (error.data ?? {}) as { readonly returned?: unknown }
  return typeof returned === "string" ? returned : undefined
}

// What the person is told when the agent can't take what they sent.
const failure = (
  error: unknown,
  what: string,
  action: ChatAction,
  // Whether the prompt carried images, whose refusal is about them.
  images = false,
): Error => {
  if (hasCode(error, "DISCONNECTED", "CLOSED")) return new Error("The runner is offline.")
  if (images && hasCode(error, "PROMPT_REFUSED"))
    return new Error("An image couldn't be sent. Remove it and paste it again.")
  // The agent never showed an image in its box: it came back out, with the words.
  if (
    hasCode(error, "PROMPT_FAILED") &&
    readTolerantly(promptFailure, (error as { data?: unknown }).data)?.reason === "image-not-shown"
  )
    return withReturned(
      new Error("The agent didn't accept the image. It is back in the box."),
      wordsOf(error),
    )
  // Refused before anything was written: the text has a shape the agent reads as more than
  // a message, or the agent can't take one now, for the reason the runner gives.
  if (hasCode(error, "PROMPT_REFUSED")) return new Error(said(error) ?? promptRefusal)
  if (hasCode(error, "CONFLICT"))
    return withReturned(conflictFailure(conflictReasonOf(error), action), wordsOf(error))
  // Stopped, but the words queued behind the turn stay in the agent's own box.
  if (hasCode(error, "BOX_NOT_CLEARED")) return notCleared()
  if (hasCode(error, "PROMPT_FAILED"))
    return withReturned(
      new SettleInTerminal("The prompt didn't reach the agent's box. It may be there as a draft."),
      wordsOf(error),
    )
  // Keys went to set a question aside and it didn't go as expected: the question may still be
  // up, or no longer readable, and the terminal is where it is settled.
  if (hasCode(error, "ANSWER_FAILED", "DIALOG_CHANGED"))
    return withReturned(
      new SettleInTerminal(
        `The question couldn't be set aside. Answer it in the terminal, then ${action === "stop" ? "stop it" : "send"} again.`,
      ),
      wordsOf(error),
    )
  return new Error(`Couldn't ${what} the agent.`)
}

// The protocol's answer for the chat's, whose lists are read-only.
const requestAnswerOf = (answer: ChatAnswer): RequestAnswer => {
  if (answer.type === "choice") return { ...answer }
  if (answer.type === "chat") return { ...answer }
  if (answer.type === "form") return { ...answer, values: { ...answer.values } }
  return {
    type: "questions",
    dialog: answer.dialog,
    answers: answer.answers.map((each) => ({ ...each, options: [...each.options] })),
  }
}

// What the person is told when a request couldn't be answered.
const refusal = (error: unknown): Error => {
  if (hasCode(error, "DISCONNECTED", "CLOSED")) return new Error("The runner is offline.")
  if (hasCode(error, "PROMPT_REFUSED")) return new Error(said(error) ?? promptRefusal)
  if (hasCode(error, "DIALOG_CHANGED"))
    return new Error("The dialog changed — check it and answer again.")
  if (hasCode(error, "CONFLICT")) {
    const reason = conflictReasonOf(error)
    return reason
      ? conflictFailure(reason, "answer")
      : new Error("Couldn't answer that here. Answer it in the terminal.")
  }
  if (hasCode(error, "WORDS_NOT_SENT")) return new WordsLost()
  if (hasCode(error, "ANSWER_FAILED"))
    return new Error("That answer didn't go through. Answer it in the terminal.")
  if (hasCode(error, "NOT_FOUND")) return new Error("That request is already answered.")
  return new Error("Couldn't answer for the agent.")
}

type Reading = {
  // Ends both streams; the reading is over.
  readonly stop: () => void
  // The terminal has a shell again: a detail waiting to be opened again opens now.
  readonly ready: () => void
}

const read = (
  streams: ConversationStreams,
  terminalId: string,
  store: MutableStore<Conversation>,
): Reading => {
  let alive = true
  // What the transcript now read belongs to, and its stream.
  let following: string | null = null
  let transcript: Stream<TranscriptChange> | undefined
  let detail: Stream<AgentDetail> | undefined
  let slices: Stream<SliceChange> | undefined
  // Settles a read again after a reset once it has been quiet.
  let settling: ReturnType<typeof setTimeout> | undefined
  // Reads that failed in a row without getting further than the one before, when the last
  // began, and the timer of the next, with when it is due.
  let failures = 0
  let lastAttempt = Number.NEGATIVE_INFINITY
  let retrying: ReturnType<typeof setTimeout> | undefined
  let due = Number.POSITIVE_INFINITY

  // What the runner said of the record, which settles the conversation as read.
  const recordsAre = (records: ChatRecords): void => {
    store.update((current) => ({ ...current, loaded: true, records }))
  }

  // Whether the slice stream carries the whole screen: it does while there is nothing to show,
  // which is when the chat may show the agent's own screen in its place.
  let wholeScreen = false
  // What the screen last drew that isn't the idle box, and the wait before it counts.
  let drawn = false
  let unidling: ReturnType<typeof setTimeout> | undefined
  const followSlices = (screen: boolean): void => {
    end(slices)
    wholeScreen = screen
    let sliced: Stream<SliceChange>
    try {
      sliced = streams.slice(terminalId, screen)
    } catch {
      slices = undefined
      store.update((current) => ({ ...current, slice: null, rest: false, screen: null }))
      return
    }
    slices = sliced
    clearTimeout(unidling)
    unidling = undefined
    void (async () => {
      try {
        for await (const change of sliced) {
          if (!alive || slices !== sliced) return
          // A runner that says nothing of its screen's rest doesn't say it is at rest.
          const idle = change.rest ?? false
          // Something drawn that isn't its idle box counts as that only once it has stayed:
          // until then the chat doesn't know (`rest` null), and a blank screen never counts.
          drawn = !idle && (change.slice !== null || (change.screen ?? null) !== null)
          if (idle || !drawn) {
            clearTimeout(unidling)
            unidling = undefined
          } else if (unidling === undefined) {
            unidling = setTimeout(() => {
              unidling = undefined
              if (alive && slices === sliced && drawn)
                store.update((current) =>
                  current.rest === false ? current : { ...current, rest: false },
                )
            }, screenGraceMs)
          }
          store.update((current) => ({
            ...current,
            slice: change.slice,
            rest: idle ? true : drawn && current.rest === false ? false : null,
            screen: change.screen ?? null,
          }))
        }
      } catch {
        // The terminal is gone, or the runner closed: `detail` tells the same.
      }
      // What its stream last said no longer holds, and nothing says the agent is at rest.
      if (alive && slices === sliced) {
        clearTimeout(unidling)
        unidling = undefined
        store.update((current) => ({ ...current, slice: null, rest: false, screen: null }))
      }
    })()
  }
  const syncScreen = (): void => {
    const wants = store.getSnapshot().items.length === 0
    if (wants !== wholeScreen && slices !== undefined) followSlices(wants)
  }

  const stopRetrying = (): void => {
    clearTimeout(retrying)
    retrying = undefined
    due = Number.POSITIVE_INFINITY
  }

  // Asks again at `at` (epoch milliseconds), unless a sooner ask is already due.
  const retryAt = (session: string, root: string, at: number): void => {
    if (retrying !== undefined && due <= at) return
    clearTimeout(retrying)
    due = at
    retrying = setTimeout(
      () => {
        stopRetrying()
        if (alive && transcript === undefined && following === `${session}/${root}`)
          follow(session, root)
      },
      Math.max(0, at - Date.now()),
    )
  }

  // A read that threw or was lost while the snapshot still names its session and root: the
  // runner may not know the transcript yet, so it asks again, a fresh read from the first
  // item replacing what shows, and the chat stays loading until a few reads have failed.
  const failed = (session: string, root: string): void => {
    failures += 1
    if (failures >= failuresToLoaded) recordsAre({ state: "lost" })
    retryAt(session, root, lastAttempt + Math.min(retryMs * 2 ** (failures - 1), retryMaxMs))
  }

  const follow = (session: string, root: string): void => {
    lastAttempt = Date.now()
    stopRetrying()
    // What shows now, which a read again must reach before it replaces it.
    const shown = store.getSnapshot().items.length
    let stream: Stream<TranscriptChange>
    try {
      stream = streams.transcript(terminalId, root)
    } catch {
      failed(session, root)
      return
    }
    transcript = stream
    // The runner always says once it has read the record: not within a generous while, and with
    // no item, it is lost, never empty.
    const unsaid = setTimeout(() => {
      if (alive && transcript === stream && !store.getSnapshot().loaded)
        recordsAre({ state: "lost" })
    }, readMs)
    // After a reset, or a read again over items on show, it builds here while they stay. So does
    // a long record as it is read: drawing the chat at each of its batches would hold up the page.
    let pending: readonly ChatItem[] | null = shown > 0 ? [] : null
    // Whether what builds there replaces what shows, rather than going on from it.
    let again = shown > 0
    // When the first of what builds there came.
    let since: number | null = null
    const swap = (): void => {
      clearTimeout(settling)
      settling = undefined
      const items = pending
      pending = null
      again = false
      since = null
      if (items !== null) {
        store.update((current) => ({
          ...current,
          loaded: current.loaded || items.length > 0,
          items,
        }))
        syncScreen()
      }
    }
    void (async () => {
      let lost = false
      try {
        for await (const change of stream) {
          if (!alive || transcript !== stream) return
          if (change.type === "reset") {
            clearTimeout(settling)
            settling = undefined
            pending = []
            again = true
            since = null
            continue
          }
          // Read to its end with no item: nothing is there, as the runner counts it. A record
          // rewritten empty beneath items on show replaces them.
          if (change.type === "read") {
            failures = 0
            swap()
            recordsAre(
              change.found
                ? { state: "read", lines: change.lines, unread: change.unread }
                : { state: "absent" },
            )
            continue
          }
          // Further than the read before got: the failures so far were of another kind.
          if (change.items.some((each) => each.index >= shown)) failures = 0
          // The record is there, however long the rest of it takes to read.
          clearTimeout(unsaid)
          const { items } = store.getSnapshot()
          pending = withBatch(pending ?? items, session, change.items)
          clearTimeout(settling)
          // The runner fills each batch while it has more to read, and sends what is left once it
          // has read it all: a full one waits for the next, though not past `holdMs`. A read again
          // also waits until it is as long as what shows. Either shows once it is quiet for a while.
          since ??= Date.now()
          const more = change.items.length === transcriptLimits.items
          const ready = !more || Date.now() - since >= holdMs
          if (ready && (!again || pending.length >= items.length)) swap()
          else settling = setTimeout(swap, settleMs)
        }
      } catch {
        // Not found, or lost: the conversation is what arrived, and it is read again.
        lost = true
      }
      // Ended, as when the agent left the session: the next snapshot says what follows.
      if (!alive || transcript !== stream) return
      clearTimeout(unsaid)
      transcript = undefined
      // A read lost before it got as far as what shows leaves that as it is.
      if (lost && pending !== null && pending.length < store.getSnapshot().items.length)
        pending = null
      swap()
      // Not a record read to its end either way: it is asked for again.
      failed(session, root)
    })()
  }

  // Whether the agent has a turn running, since when, and whether one has ended, as `detail` last
  // said; `turned` is the store's word on it, which a running turn earns after its grace.
  let working: number | null = null
  let ended = false
  let turning: ReturnType<typeof setTimeout> | undefined
  const turnedNow = (): boolean =>
    ended || (working !== null && Date.now() - working >= turnGraceMs)
  const setTurned = (): void => {
    const turned = turnedNow()
    store.update((current) => (current.turned === turned ? current : { ...current, turned }))
  }
  const watchTurn = (activity: AgentDetail["activity"]): void => {
    const running = activity?.state === "working"
    working = running ? (working ?? Date.now()) : null
    ended = activity?.lastTurn != null
    clearTimeout(turning)
    turning = undefined
    if (working !== null && !ended)
      turning = setTimeout(setTurned, Math.max(0, working + turnGraceMs - Date.now()))
  }

  const apply = (snapshot: AgentDetail): void => {
    const session = snapshot.agent === null ? null : snapshot.sessionId
    const root = rootOf(snapshot)
    const key = session !== null && root !== null ? `${session}/${root}` : null
    const changed = key !== following
    if (changed) {
      following = key
      end(transcript)
      transcript = undefined
      clearTimeout(settling)
      settling = undefined
      stopRetrying()
      failures = 0
      lastAttempt = Number.NEGATIVE_INFINITY
    }
    const requests = requestsOf(snapshot, root)
    const prompts = promptsOf(snapshot, changed ? [] : store.getSnapshot().prompts)
    const box = snapshot.box ?? null
    // Where the runner can't take them back, no permit shows.
    const standing = streams.takeBack ? permitsOf(snapshot) : none
    // Whether a turn of this session was seen, as its hooks and records tell.
    if (changed) working = null
    watchTurn(snapshot.activity)
    const turned = turnedNow()
    store.update((current) => {
      const same =
        !changed &&
        current.agent === snapshot.agent &&
        current.session === session &&
        current.turned === turned &&
        sameBox(current.box, box) &&
        samePermits(current.permits, standing) &&
        sameRequests(current.requests, requests) &&
        samePrompts(current.prompts, prompts)
      if (same) return current
      return {
        agent: snapshot.agent,
        session,
        turned,
        slice: current.slice,
        rest: current.rest,
        screen: current.screen,
        doorbell: current.doorbell,
        box: sameBox(current.box, box) ? current.box : box,
        requests: sameRequests(current.requests, requests) ? current.requests : requests,
        permits: samePermits(current.permits, standing) ? current.permits : standing,
        prompts: samePrompts(current.prompts, prompts) ? current.prompts : prompts,
        ...(changed
          ? { loaded: false, records: { state: "reading" as const }, items: [] }
          : { loaded: current.loaded, records: current.records, items: current.items }),
      }
    })
    if (changed) syncScreen()
    if (session === null || root === null) return
    if (changed) {
      follow(session, root)
      return
    }
    // A read that ended or failed meanwhile is asked again, as the snapshot may be what the
    // runner now knows the transcript by, but no oftener than the wait between reads.
    if (transcript !== undefined) return
    const at = lastAttempt + retryMs
    if (Date.now() >= at) follow(session, root)
    else retryAt(session, root, at)
  }

  // The detail's stream ends once the runner has no terminal by this id, as while its agent
  // sleeps or after the runner restarted: the conversation empties, and the stream is opened
  // again, backing off, for as long as anyone reads it, since the terminal may come back under
  // the same id. As the Inbox's own reader of the detail does.
  let reopening: ReturnType<typeof setTimeout> | undefined
  let backoff = retryMs
  let emptied = false
  const reopen = (): void => {
    reopening = setTimeout(() => {
      reopening = undefined
      if (alive) connect()
    }, backoff)
    backoff = Math.min(backoff * 2, retryMaxMs)
  }

  const connect = (): void => {
    let stream: Stream<AgentDetail>
    try {
      stream = streams.detail(terminalId)
    } catch {
      detail = undefined
      reopen()
      return
    }
    detail = stream
    followSlices(true)
    void (async () => {
      try {
        for await (const snapshot of stream) {
          if (!alive || detail !== stream) return
          backoff = retryMs
          emptied = false
          apply(snapshot)
        }
      } catch {
        // The terminal is gone, or the runner closed.
      }
      // Its terminal went: so did its conversation, and what waited on it hears so.
      if (!alive || detail !== stream) return
      detail = undefined
      following = null
      end(slices)
      slices = undefined
      end(transcript)
      transcript = undefined
      clearTimeout(settling)
      clearTimeout(turning)
      clearTimeout(unidling)
      stopRetrying()
      // Emptied once: a stream that keeps ending as the terminal stays away tells nobody again.
      if (!emptied) store.update((now) => ({ ...noConversation, doorbell: now.doorbell }))
      emptied = true
      reopen()
    })()
  }
  connect()

  return {
    ready: () => {
      if (!alive || reopening === undefined) return
      clearTimeout(reopening)
      reopening = undefined
      backoff = retryMs
      connect()
    },
    stop: () => {
      alive = false
      clearTimeout(reopening)
      end(detail)
      end(slices)
      end(transcript)
      transcript = undefined
      clearTimeout(settling)
      clearTimeout(turning)
      clearTimeout(unidling)
      stopRetrying()
    },
  }
}

type Entry = {
  readonly store: MutableStore<Conversation>
  readonly conversation: Store<Conversation>
  // The terminal is now under this key, as after it moved to another session: its doorbell
  // follows the messages there.
  readonly rekey: (key: TerminalKey) => void
}

export const createRunnerConversations = (
  streams: ConversationStreams,
  // Keeps a call the backend waits for before it stops, as its other calls are.
  track: <T>(work: Promise<T>) => Promise<T> = (work) => work,
  // The terminals' messages, whose doorbell each conversation carries.
  messages?: Store<MessagesState>,
  // Resolves once the runner is reachable again, or closed for good: a prompt or a Stop whose
  // answer the link lost is said to be in doubt only then, so the conversation has caught up.
  connected: () => Promise<void> = async () => {},
): RunnerConversations => {
  // A call the link dropped under, the runner going on with it as it does: in doubt once the
  // link is back (see `InDoubt`).
  const lost = async (error: unknown): Promise<boolean> => {
    if (!hasCode(error, "DISCONNECTED", "CLOSED")) return false
    await connected()
    return true
  }
  const entries = new Map<string, Entry>()
  const readings = new Map<string, Reading>()

  const entryOf = (key: TerminalKey): Entry => {
    const { terminalId } = key
    const known = entries.get(terminalId)
    if (known) return known
    const store = createStore<Conversation>(noConversation)
    let subscribers = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let stopRinging: (() => void) | undefined
    // Where the terminal's messages are kept: by its session too, which a move changes.
    let path = terminalKeyPath(key)
    let seen: TerminalThreads | undefined
    const look = (): void => {
      const terminal = messages?.getSnapshot().terminals[path]
      if (terminal === seen) return
      seen = terminal
      store.update((now) => ({ ...now, doorbell: doorbellOf(terminal) }))
    }
    // Follows the terminal's messages for its doorbell, for as long as anyone reads it.
    const followRinging = (): void => {
      if (!messages || stopRinging) return
      seen = undefined
      stopRinging = messages.subscribe(look)
      look()
    }
    const halt = (): void => {
      clearTimeout(timer)
      timer = undefined
      stopRinging?.()
      stopRinging = undefined
      const reading = readings.get(terminalId)
      readings.delete(terminalId)
      reading?.stop()
      store.update(() => noConversation)
    }
    const entry: Entry = {
      store,
      rekey: (next) => {
        const moved = terminalKeyPath(next)
        if (moved === path) return
        path = moved
        if (stopRinging) look()
      },
      conversation: {
        getSnapshot: store.getSnapshot,
        subscribe: (listener) => {
          const unsubscribe = store.subscribe(listener)
          subscribers += 1
          clearTimeout(timer)
          timer = undefined
          if (!readings.has(terminalId)) readings.set(terminalId, read(streams, terminalId, store))
          followRinging()
          let subscribed = true
          return () => {
            if (!subscribed) return
            subscribed = false
            unsubscribe()
            subscribers -= 1
            if (subscribers === 0) timer = setTimeout(halt, graceMs)
          }
        },
      },
    }
    entries.set(terminalId, entry)
    stoppers.set(terminalId, halt)
    return entry
  }
  const stoppers = new Map<string, () => void>()
  // The keys on their way to each terminal, and when the last went.
  const passing = new Map<string, { readonly done: Promise<void>; at: number }>()

  return {
    // The runner's terminal ids are unique, so the id alone names the terminal.
    conversation: (key) => entryOf(key).conversation,
    uploadImage: ({ terminalId }, file) =>
      track(streams.upload(terminalId, file)).catch((error: unknown) => {
        if (hasCode(error, "DISCONNECTED", "CLOSED")) throw new Error("The runner is offline.")
        if (hasCode(error, "UPLOAD_TOO_LARGE"))
          throw new Error("It's larger than the runner accepts.")
        throw new Error("The runner couldn't save it.")
      }),
    // A picture the runner can't show is none. One it could not be asked for, or that its session
    // no longer has (rebound, resumed, the record rewritten), is a failure, so the chat asks again.
    image: (key, { offset, index }) => {
      const { session } = entryOf(key).conversation.getSnapshot()
      if (session === null) return Promise.reject(new Error("The conversation isn't open."))
      return track(
        streams.transcriptImage(key.terminalId, { sessionId: session, offset, index }),
      ).then(
        (found) => (found.state === "ready" ? found.src : null),
        () => {
          throw new Error("The runner couldn't show it.")
        },
      )
    },
    imageMaxBytes: maxUploadBytes,
    imageTypes: promptImageTypes,
    maxImages: maxPromptImages,
    send: ({ terminalId }, text, options) =>
      track(streams.prompt(terminalId, text, options)).then(
        ({ tracked, returned }) => ({ tracked, returned: returned ?? null }),
        async (error: unknown) => {
          // Only a prompt named by its ref can be told by its receipt.
          if (options?.ref !== undefined && (await lost(error))) throw new InDoubt()
          throw failure(error, "reach", "send", (options?.images?.length ?? 0) > 0)
        },
      ),
    // Nothing here is the person's to act on: words not moved stay where they are.
    keys: ({ terminalId }, keys) => {
      // In order, each after the one before; Enter on its own, a moment behind them.
      const last = passing.get(terminalId) ?? { done: Promise.resolve(), at: 0 }
      const done = last.done
        .catch(() => {})
        .then(async () => {
          const wait = keys === "\r" ? last.at + enterGapMs - Date.now() : 0
          if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
          await track(streams.keys(terminalId, keys))
          entry.at = Date.now()
        })
      const entry = { done, at: last.at }
      passing.set(terminalId, entry)
      return done.catch((error: unknown) => {
        throw failure(error, "reach", "send")
      })
    },
    takeBox: ({ terminalId }) =>
      track(streams.takeBox(terminalId)).then(
        ({ returned, images, at }) => ({
          words: returned,
          ...(images && { images }),
          ...(images && at && { at }),
        }),
        () => ({ words: null }),
      ),
    putBox: ({ terminalId }, text) =>
      track(streams.putBox(terminalId, text)).then(
        ({ placed }) => placed,
        () => false,
      ),
    clearBox: ({ terminalId }, seen) =>
      track(streams.clearBox(terminalId, seen)).then(
        ({ cleared }) => cleared,
        (error: unknown) => {
          throw failure(error, "reach", "send")
        },
      ),
    interrupt: ({ terminalId }, options) =>
      track(streams.interrupt(terminalId, options)).then(
        ({ returned, images, at }) => ({
          words: returned,
          ...(images && { images }),
          ...(images && at && { at }),
        }),
        async (error: unknown) => {
          if (await lost(error)) throw new InDoubt()
          throw failure(error, "stop", "stop")
        },
      ),
    answer: ({ terminalId }, request, answer) =>
      track(streams.answer(terminalId, request, requestAnswerOf(answer))).catch(
        (error: unknown) => {
          throw refusal(error)
        },
      ),
    ...(streams.takeBack && {
      takeBack: ({ terminalId }: TerminalKey, permit: string) =>
        takeBackOf(streams.takeBack!, track)(terminalId, permit),
    }),
    saveDialog: ({ terminalId }, request) =>
      track(streams.saveDialog(terminalId, request)).then(
        ({ path }) => path,
        (error: unknown) => {
          if (hasCode(error, "DISCONNECTED", "CLOSED")) throw new Error("The runner is offline.")
          if (hasCode(error, "NOT_FOUND")) throw new Error("That request is already answered.")
          throw new Error("Couldn't save the dialog.")
        },
      ),
    // The protocol's rule, which the runner refuses by; blank text has nothing to warn of yet.
    refused: (text, options) =>
      normalisedText(text).trim() !== "" && protocolRefusal(text, options) !== undefined,
    moved: (key) => entries.get(key.terminalId)?.rekey(key),
    ready: ({ terminalId }) => readings.get(terminalId)?.ready(),
    stop: () => {
      for (const halt of stoppers.values()) halt()
    },
  }
}
