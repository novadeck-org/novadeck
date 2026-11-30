import { noDoorbell, type ChatDoorbell } from "./conversation"
import type { Store } from "./store"
import type { TerminalKey } from "./types"
import { counted } from "./units"

// Messages between the agents in a session's terminals, as a backend reports them: each
// terminal's threads with the other terminals, the messages in each and where each is on
// its way, and whether messaging is paused. The terminal's tab counts what waits for its
// agent; its companion pane lists the threads. Agents write the text; Novadeck shows it
// as it is, never formatted or interpreted.

// Where a message is on its way: waiting for its recipient's next hook (`queued`), handed
// to a hook that has yet to confirm it (`leased`), received by the recipient's harness
// (`delivered`), held while messaging is paused or its thread awaits the person's release
// (`held`), or no longer deliverable since its recipient's session ended (`gone`).
export type MessageState = "queued" | "leased" | "delivered" | "held" | "gone"

export type InboxHistory =
  | "open"
  | "answered"
  | "read"
  | "withdrawn"
  | "dismissed"
  | "gone"
  | "undelivered"

// Who a message is from or for: a terminal's agent, by the terminal's id (`terminalId`; its
// `handle` such as `moth` only reads as the party, and may be another terminal's later;
// `agent` is the agent's name, null while none had bound there), or the person. The core
// can't import the protocol's wire contracts, so this mirrors its `MessageParty`. `project`
// is the party's project's word where the other party is in another project.
export type MessageParty =
  | {
      readonly kind: "agent"
      readonly terminalId: string
      readonly handle: string
      readonly agent: string | null
      readonly project?: string
    }
  | { readonly kind: "person" }

// An agent party as the other reads it: its handle, and `@` its project's word where that is
// another project (`moth@api`), so it is never taken for a terminal of this project.
export const partyHandle = (party: Extract<MessageParty, { kind: "agent" }>): string =>
  party.project === undefined ? party.handle : `${party.handle}@${party.project}`

export type AgentMessage = {
  readonly id: string
  // Inbox entries and the person's replies share a thread with You.
  readonly inbox?: "ask" | "tell" | "done" | "answer"
  readonly inboxState?: InboxHistory
  // Its place in its thread, counted from 1.
  readonly hop: number
  readonly from: MessageParty
  readonly to: MessageParty
  readonly text: string
  // Epoch milliseconds.
  readonly sentAt: number
  readonly state: MessageState
  // Why a held message waits: messaging is paused, or its thread awaits release.
  readonly held: "paused" | "release" | null
  readonly deliveredAt: number | null
}

// One of Novadeck's own notices delivered to a terminal's agent inside a delivery of messages: its
// text as sent, `Novadeck · <Kind>` header and all (`./notices` reads it), and when it was sent and
// delivered. Notices stand outside the threads: the Messages pane never lists them, and the chat
// shows each in the ring it came with. The core can't import the protocol's wire contracts, so this
// mirrors its `DeliveredNotice`.
export type DeliveredNotice = {
  readonly id: string
  readonly text: string
  readonly sentAt: number
  readonly deliveredAt: number
}

// One message of a ring or a delivery, as the terminal's view draws it: an agent's with its sender's
// handle, one of Novadeck's own notices (its text as sent, header and all), or the person's Inbox
// reply. Its words are cut for one row. `id` is the message's, which finds a delivery's block in
// the terminal. The core can't import the protocol's wire contracts, so this mirrors its `RingPart`.
export type RingNote =
  | {
      readonly kind: "agent"
      readonly handle: string
      readonly text: string
      readonly id?: string | undefined
    }
  | { readonly kind: "notice" | "person"; readonly text: string; readonly id?: string | undefined }

// What a ring the doorbell typed says, by its nonce; mirrors `RingContent`.
export type RingContent = {
  readonly seq: number
  readonly nonce: string
  readonly at: number
  readonly parts: readonly RingNote[]
  // How many messages it held beyond the parts.
  readonly more?: number | undefined
}

// What the messages a hook printed say, which the harness may show as a block; mirrors
// `DeliveryContent`.
export type DeliveryContent = {
  readonly seq: number
  readonly at: number
  // The ids of all its messages, which a block in the terminal is matched by.
  readonly ids: readonly string[]
  readonly parts: readonly RingNote[]
  readonly more?: number | undefined
}

// A terminal's thread with one other party, a terminal or the person: how many
// messages it has had, how many idle ones in a row (sent while neither end worked), and its
// messages, oldest first. `held` while the thread has a hold, `heldFor` its reason: `loop`,
// or null for a hold carried over from the old rule.
export type MessageThread = {
  readonly id: string
  readonly peer: MessageParty
  // Whether an agent peer's terminal is open now, in whatever session or project: one this
  // session's roster doesn't hold may still be.
  readonly peerOpen?: boolean
  readonly hops: number
  readonly idle: number
  readonly held: boolean
  readonly heldFor: "loop" | null
  readonly messages: readonly AgentMessage[]
}

// Why the doorbell can't wake an idle agent whose messages wait, as it saw: a turn running
// (`working`), a prompt queued in the agent (`queued`), its box in shell mode (`shell`),
// text in its box (`draft`), a dialog or picker over it (`dialog`), or a question it waits
// on the person for (`asking`). The pane says so in plain words.
export type MessageWaits =
  | "working"
  | "queued"
  | "shell"
  | "draft"
  | "dialog"
  | "asking"
  | "failed"
  | "away"

export const waitsText: Readonly<Record<MessageWaits, string>> = {
  working: "It is working, so they wait. They arrive once its turn ends.",
  queued: "A prompt is queued in it, so they wait. They arrive once that prompt has run.",
  shell: "Its box is in shell mode, so they wait. They arrive once it's back to a prompt.",
  draft: "There's text in its box, so they wait. They arrive once the box is empty.",
  dialog: "A dialog or picker is open in its terminal, so they wait. They arrive once it closes.",
  asking: "It is asking you a question, so they wait. They arrive once you answer.",
  failed: "The doorbell failed three times, so they wait. They arrive at its next prompt.",
  away: "Its terminal isn't at the agent's prompt, so they wait. They arrive once it is.",
}

// What the messages wait behind, as the Inbox says it after "N messages for @x wait", and
// where the doorbell hasn't said why it can't wake the idle agent.
export const unsaidWaits = {
  behind: "an idle agent Novadeck can't wake yet",
  text: "It is idle, but Novadeck can't wake it yet, so they wait. They arrive at its next prompt.",
}
export const waitsBehind: Readonly<Record<MessageWaits, string>> = {
  working: "its turn running",
  queued: "a prompt queued in the agent",
  shell: "its box in shell mode",
  draft: "text in its box",
  dialog: "a dialog or picker in its terminal",
  asking: "a question it asks you",
  failed: "a doorbell that failed three times",
  away: "a terminal that isn't at its prompt",
}

// A terminal's messages: its own id and handle, whether an agent is there to take them, why the
// doorbell can't wake it now if its agent is idle and since when (epoch milliseconds), and
// its threads, latest first.
export type TerminalThreads = {
  readonly terminalId: string
  readonly handle: string
  readonly agent: boolean
  readonly waits?: MessageWaits | null
  readonly waitsSince?: number | null
  // Whether the doorbell is ringing its agent now.
  readonly ringing?: boolean
  readonly threads: readonly MessageThread[]
  // The notices Novadeck delivered to its agent, oldest first; no thread holds them.
  readonly notices?: readonly DeliveredNotice[]
  // The latest sequence of its rings and deliveries the runner keeps, as listed.
  readonly ringSeq?: number
  // What its rings and deliveries say, oldest first, for as long as their rows may be in the
  // terminal's scrollback: fetched as `ringSeq` grows, not listed.
  readonly rings?: readonly RingContent[]
  readonly deliveries?: readonly DeliveryContent[]
}

// Another terminal of the session as a terminal's messages show it, by its id: its
// name and id, the program running in it, and whether its agent is there, at rest or
// working, or gone from it.
export type MessagePeer = {
  readonly name: string
  readonly terminalId: string
  // The handle it reads as in the session, for the words that name an agent by it.
  readonly handle: string
  // When it was given that handle (epoch milliseconds); 0 where that was long ago or is not
  // known. Words older than this that name the handle meant an earlier terminal.
  readonly handleGivenAt?: number
  readonly program: string | undefined
  // Its program is Nova, which the peer shows by that name and mark.
  readonly nova?: true
  readonly live: "idle" | "working" | "gone"
}

// Whether two sets of peers show the same, as the roster gives new ones each time any
// terminal changes.
export const samePeers = (
  a: Readonly<Record<string, MessagePeer>>,
  b: Readonly<Record<string, MessagePeer>>,
): boolean => {
  if (a === b) return true
  const handles = Object.keys(a)
  return (
    handles.length === Object.keys(b).length &&
    handles.every((handle) => {
      const one = a[handle]!
      const other = b[handle]
      return (
        other !== undefined &&
        one.name === other.name &&
        one.terminalId === other.terminalId &&
        one.handle === other.handle &&
        (one.handleGivenAt ?? 0) === (other.handleGivenAt ?? 0) &&
        one.program === other.program &&
        one.nova === other.nova &&
        one.live === other.live
      )
    })
  )
}

// Every followed terminal's messages, by `terminalKeyPath`, and the one pause switch,
// which holds messages between agents across every project and session. Person replies go through. `pending` while a
// pause or resume is on its way to the backend, and `error` why the last one didn't take.
// `releasing` the threads whose release is on its way, by whether the backend has only
// been asked or has accepted it, until a listing shows them going
// on, and `failed` why a thread's last release didn't take: only that thread says so.
export type MessagesState = {
  readonly paused: boolean
  readonly pending: boolean
  readonly error: string | null
  readonly releasing: Readonly<Record<string, "asked" | "accepted">>
  readonly failed: Readonly<Record<string, string>>
  readonly terminals: Readonly<Record<string, TerminalThreads>>
}

export const noMessages: MessagesState = {
  paused: false,
  pending: false,
  error: null,
  releasing: {},
  failed: {},
  terminals: {},
}

export type Messages = {
  readonly state: Store<MessagesState>
  // Pauses messaging, or resumes it.
  readonly pause: (paused: boolean) => void
  // Lets a held thread go on: its held messages wait to be delivered again, and its count
  // of idle messages starts afresh.
  readonly release: (thread: string) => void
  // Stops a thread held for release: its messages not yet delivered are gone, and its
  // senders are told the person stopped it.
  readonly stop: (thread: string) => void
  // Only the demo's: puts a terminal's agent in a state the doorbell can't ring, or back.
  readonly waits?: (key: TerminalKey, waits: MessageWaits | null) => boolean
}

const waitingStates: ReadonlySet<MessageState> = new Set(["queued", "leased", "held"])

// Messages on their way to the terminal's agent: not yet delivered, nor gone.
export const waitingFor = (terminalMessages: TerminalThreads): readonly AgentMessage[] =>
  terminalMessages.threads.flatMap((thread) =>
    thread.messages.filter(
      (message) =>
        message.to.kind === "agent" &&
        message.to.terminalId === terminalMessages.terminalId &&
        waitingStates.has(message.state),
    ),
  )

// What the chat over a terminal has of its doorbell (see `ChatDoorbell`).
export const doorbellOf = (terminalMessages: TerminalThreads | undefined): ChatDoorbell => {
  if (!terminalMessages) return noDoorbell
  const delivered = terminalMessages.threads.flatMap((thread) =>
    thread.messages.filter(
      (message) =>
        message.to.kind === "agent" &&
        message.to.terminalId === terminalMessages.terminalId &&
        message.deliveredAt !== null,
    ),
  )
  return {
    waiting: waitingFor(terminalMessages).toSorted((a, b) => a.sentAt - b.sentAt),
    delivered: delivered.toSorted((a, b) => a.deliveredAt! - b.deliveredAt!),
    notices: terminalMessages.notices ?? [],
    waits: terminalMessages.waits ?? null,
    waitsSince: terminalMessages.waitsSince ?? null,
    ringing: terminalMessages.ringing === true,
  }
}

// What a terminal's tab says of the messages waiting for its agent: how many, and whether
// some need the person to release their thread, or all wait for messaging to resume.
export type MessageBadge = {
  readonly count: number
  readonly kind: "waiting" | "held" | "paused"
}

export const messageBadge = (
  terminalMessages: TerminalThreads | undefined,
  paused: boolean,
): MessageBadge | null => {
  if (!terminalMessages) return null
  const waiting = waitingFor(terminalMessages)
  if (!waiting.length) return null
  const kind = waiting.some((message) => message.held === "release")
    ? "held"
    : paused && waiting.every((message) => message.inbox !== "answer")
      ? "paused"
      : "waiting"
  return { count: waiting.length, kind }
}

export const messageBadgeLabel = ({ count, kind }: MessageBadge): string =>
  kind === "held"
    ? `${counted(count, "message")} waiting, held until you release ${count === 1 ? "it" : "them"}`
    : kind === "paused"
      ? `${counted(count, "message")} waiting, held while messaging is paused`
      : `${counted(count, "message")} waiting`

// Whether a terminal has a messages view: it has had messages. An agent with none yet
// keeps its bar clear until one comes.
export const hasMessages = (terminalMessages: TerminalThreads | undefined): boolean =>
  Boolean(terminalMessages && terminalMessages.threads.length > 0)
