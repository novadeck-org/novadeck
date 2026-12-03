import type {
  MessageParty,
  MessageRecipient,
  MessageState,
  MessageThread,
  RunnerRef,
} from "@novadeck/protocol"

import {
  addresseeParty,
  holdOf,
  isHanded,
  senderParty,
  senderTerminal,
  stopBlocks,
} from "./messages.js"
import type { Message, Thread } from "./messages.js"

/** The most threads, and the most messages in a thread, a terminal's listing holds. */
const listedMost = 1000

/** What the listing reads of `Messaging`'s state beside the messages themselves. */
type Standing = {
  readonly thread: (id: string) => Thread | undefined
  /** How many idle messages in a row the thread has (see `Holds.run`). */
  readonly idled: (id: string) => number
  readonly holdOf: (message: Message) => ReturnType<typeof holdOf>
  /**
   * Whether a terminal is open now, running or asleep, in whatever session or project; one on
   * a linked runner as its roster last said.
   */
  readonly open: (terminalId: string) => boolean
  /** A linked runner, by id, as this runner knows it; undefined for one no longer linked. */
  readonly runner?: (runnerId: string) => RunnerRef | undefined
  readonly now: number
}

/** Where a message stands, as the contract says it, and why it is held, if it is. */
const standingOf = (
  message: Message,
  standing: Standing,
): { readonly state: MessageState; readonly held: "paused" | "release" | null } => {
  if (!isHanded(message))
    return {
      state: message.state as MessageState,
      held: message.state === "held" ? standing.holdOf(message) : null,
    }
  // Handed to a linked runner: queued here until it accepts it (held while this runner's pause
  // keeps it in the post queue), then where it stands there, as that runner said.
  const { handed } = message
  if (handed.acceptedAt === null) {
    const held = standing.holdOf(message)
    return held === null ? { state: "queued", held: null } : { state: "held", held }
  }
  const state = handed.state ?? "queued"
  return { state, held: state === "held" ? (handed.held ?? "release") : null }
}

/** A message handed to a linked runner says to which, and when it accepted it. */
const handedOf = (message: Message, standing: Standing) => {
  const runner = message.to.runner === undefined ? undefined : standing.runner?.(message.to.runner)
  return isHanded(message) && runner
    ? { handed: { to: runner, acceptedAt: message.handed.acceptedAt } }
    : {}
}

/** A party on a linked runner says which, where this runner still knows it. */
const onRunner = <Party extends MessageParty | MessageRecipient>(
  party: Party,
  runnerId: string | undefined,
  standing: Standing,
): Party => {
  const runner = runnerId === undefined ? undefined : standing.runner?.(runnerId)
  return party.kind === "agent" && runner ? { ...party, runner } : party
}

const fromParty = (message: Message, standing: Standing) =>
  onRunner(
    senderParty(message.from),
    message.from.kind === "agent" ? message.from.runner : undefined,
    standing,
  )

const toParty = (message: Message, standing: Standing) =>
  onRunner(addresseeParty(message.to), message.to.runner, standing)

/** When a thread's latest message was sent. */
const latest = (thread: MessageThread): number => thread.messages.at(-1)?.sentAt ?? 0

/** A question's answer as one line: the question it answers, and what the person chose and wrote. */
export const answerLine = ({
  question,
  header,
  picked,
  text,
}: NonNullable<NonNullable<Message["response"]>["answers"]>[number]): string =>
  `${header ?? question}: ${[...picked, ...(text === undefined ? [] : [text])].join(", ")}`

/** A message's text as the listing shows it: a response with what the person chose before it. */
const listedText = (message: Message): string => {
  if (message.response?.feedback)
    return ["Asked to write feedback about Novadeck.", message.text].filter(Boolean).join("\n\n")
  if (message.response)
    return [
      message.response.option ?? message.response.action,
      ...(message.response.answers ?? []).map(answerLine),
      message.text,
    ]
      .filter(Boolean)
      .join("\n\n")
  return message.text
}

/**
 * The threads of `messages`, a terminal's own (oldest first), as the runner API lists
 * them: the most recently active first.
 */
export const listedThreads = (
  terminalId: string,
  messages: readonly Message[],
  standing: Standing,
): MessageThread[] => {
  const byThread = new Map<string, Message[]>()
  for (const message of messages)
    byThread.set(message.thread, [...(byThread.get(message.thread) ?? []), message])
  const threads = [...byThread].map(([id, inThread]): MessageThread => {
    const thread = standing.thread(id)
    const [first] = inThread
    const peer =
      senderTerminal(first!.from) === terminalId
        ? toParty(first!, standing)
        : fromParty(first!, standing)
    return {
      id,
      ...(thread?.link && { shared: thread.link.thread }),
      peer,
      ...(peer.kind === "agent" && { peerOpen: standing.open(peer.terminalId) }),
      hops: thread?.hops ?? inThread.length,
      idle: standing.idled(id),
      held: thread?.heldFrom != null,
      heldFor: thread?.heldFor ?? null,
      stopped: thread !== undefined && stopBlocks(thread, standing.now),
      messages: inThread.slice(-listedMost).map((message) => ({
        id: message.id,
        thread: message.thread,
        hop: message.hop,
        from: fromParty(message, standing),
        to: toParty(message, standing),
        text: listedText(message),
        sentAt: message.sentAt,
        ...standingOf(message, standing),
        deliveredAt: message.deliveredAt,
        ...(message.response && !message.response.feedback && { inbox: "answer" as const }),
        ...handedOf(message, standing),
      })),
    }
  })
  return threads.toSorted((a, b) => latest(b) - latest(a)).slice(0, listedMost)
}
