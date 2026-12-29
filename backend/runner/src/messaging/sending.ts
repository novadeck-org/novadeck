import {
  agentMode,
  listedNoticesMost,
  newer,
  type AgentName,
  type MessageState,
  type TerminalMessages,
} from "@novadeck/protocol"
import { z } from "zod"

import { agents as allAgents, harnesses } from "../harnesses/registry.js"
import { bareHandle, mention } from "../terminals/handles.js"
import {
  addressOf,
  otherWords,
  projectsNamed,
  projectWord,
  unknownProject,
  unknownThere,
  type Place,
} from "./addresses.js"
import { coordinationLines, partiesOf } from "./coordination.js"
import { midTurnCall, route } from "./delivery.js"
import type { Holds } from "./holds.js"
import type { Leading } from "./leading.js"
import { isFromLead } from "./leasing.js"
import { listedThreads } from "./listing.js"
import {
  deliverableAgent,
  leads,
  neverBound,
  promptsInBackground,
  standingOf,
  type Deliverable,
  type Live,
} from "./live.js"
import { renderLookup } from "./lookup.js"
import type { Loops } from "./loops.js"
import type { MessageStore } from "./message-store.js"
import {
  byteLength,
  cleanText,
  duplicateOf,
  heldPerPair,
  holdOf,
  idleToHold,
  isNotice,
  markLength,
  maxDeliveryBytes,
  maxMessageBytes,
  maxUndelivered,
  senderTerminal,
  stoppedBetween,
  threadBetween,
  undelivered,
  waiting,
  wrap,
  address,
  isHanded,
  type Message,
  type Thread,
} from "./messages.js"
import {
  deliveredToAll,
  peerOf,
  projectsLine,
  renderAgents,
  renderPlace,
  unknownHandle,
  untrustedThere,
  type About,
  type Peer,
} from "./peers.js"
import {
  knownAgent,
  linkMessageId,
  longId,
  pickPlace,
  placesOf,
  rosterPeer,
  type AnyPlace,
  type RemoteRecipient,
  type Remotes,
} from "./remotes.js"
import { SendRates, senderRate } from "./send-rates.js"
import type { Sessions } from "./sessions.js"
import { exchanged, renderTeam, type Look } from "./team.js"

/** What `send` answers: where the message is, or why it was refused. */
export type SendAnswer =
  | {
      readonly ok: true
      readonly to: string
      readonly id: string
      readonly state: MessageState
      /** When a queued message reaches its recipient. */
      readonly route?: string
      /** The recipient is asleep, no process running: this message wakes it. */
      readonly asleep?: true
      /** Why a held message waits. */
      readonly held?: "paused" | "release"
      /** What a message held for release tells its sender of why, and what to do. */
      readonly why?: string
      /** Earlier messages from this terminal that won't arrive, told once. */
      readonly gone?: readonly GoneMessage[]
      /** Its messages held long behind what keeps their recipient from them, told once each hold. */
      readonly holds?: readonly string[]
      /** This terminal's own session never bound, so replies can't reach it. */
      readonly unbound?: true
    }
  | {
      readonly ok: false
      readonly reason: string
      /** This terminal's own session never bound, so replies can't reach it. */
      readonly unbound?: true
    }

/** What `send` says of a queued message to a terminal that is asleep. */
const asleepRoute =
  "the recipient is asleep, with no process running: this message wakes it, and arrives " +
  "once its agent is back, which can take a minute"

/**
 * What `send` says of a message for a terminal on a linked runner, `word`, that runner hasn't
 * accepted yet: it can't be reached, so the message waits here, in order.
 */
const keptRoute = (word: string): string =>
  `once ${word} can be reached: ${word} is another machine, which can't be reached now, so ` +
  "Novadeck keeps the message here and sends it then, in the order sent"

/** What `send` says of a queued message a linked runner, `word`, accepted for its agent. */
const handedRoute = (word: string): string =>
  `on ${word}, another machine, which delivers it as any message there: once its agent can ` +
  "take one"

/** What `send` says of a queued message to a terminal asleep that can't be woken now, for `why`. */
const stuckRoute = (why: string): string =>
  `the recipient is asleep, and can't be woken now: ${why}. This message waits there, and ` +
  "wakes it once it can be"

/** What `send` says of a queued message to an agent that can't be rung now, for `why`. */
const astrayRoute = (why: string): string =>
  `it can't be rung now: ${why}. This message waits there, and rings it once it can be`

/** A message on its way, as a close of its sender tells of it: whether it waits held too. */
export type OnTheWay = Pick<Message, "id" | "sentAt"> & { readonly held: boolean }

/** One recipient's part of a send to several terminals: its message, or why it wasn't sent. */
export type RecipientAnswer =
  | Omit<Extract<SendAnswer, { ok: true }>, "gone" | "holds" | "unbound">
  | { readonly ok: false; readonly to: string; readonly reason: string }

/**
 * What a send to several terminals the caller leads answers: each recipient's own answer,
 * its team first with `team`, then the others in the order named, and what every answer
 * tells its sender, once.
 */
export type TeamAnswer = {
  readonly ok: true
  readonly sent: readonly RecipientAnswer[]
  readonly gone?: readonly GoneMessage[]
  readonly holds?: readonly string[]
  readonly unbound?: true
}

/** An earlier message from a terminal that won't arrive, as its next answer tells it. */
type GoneMessage = {
  readonly id: string
  readonly to: string
  /** The person stopped the thread it was in. */
  readonly stopped?: true
  /** The person released its recipient from the lead that sent it. */
  readonly released?: true
}

/**
 * A terminal an agent named among its peers: its id, its handle, and the agent running
 * there, if any; or why none is.
 */
export type PeerAnswer =
  | {
      readonly ok: true
      readonly terminalId: string
      readonly handle: string
      readonly agent: AgentName | null
      /**
       * A terminal on a linked runner, as its roster said: its title and summary, when it was
       * given its handle (0 for long ago), and the terminal that held the handle before, if
       * any, which the reuse guard reads.
       */
      readonly remote?: {
        readonly title: string
        readonly summary: string | null
        readonly givenAt: number
        readonly former: { readonly title: string; readonly closedAt: number } | null
      }
    }
  | { readonly ok: false; readonly reason: string }

/** What `agents` answers: the listing, rendered once, as agents read it. */
export type AgentsAnswer =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly reason: string }

/** Why a message's text, cleaned, can't be sent; undefined when it can. */
export const refusalOfText = (text: string): string | undefined => {
  if (!text.trim()) return "The message is empty."
  if (byteLength(text) > maxMessageBytes)
    return (
      `The message is ${byteLength(text)} bytes, over the ${maxMessageBytes} a message may ` +
      "hold; put longer content in a file the recipient can open, and send its path."
    )
  return undefined
}

/** The bytes the largest of a message's deliveries on its own would print, in any harness. */
export const deliveredBytes = (message: Message): number => {
  // Agent messages use the longer lead note. Person replies use their own note and nonce.
  // Its sender may close before it arrives, which marks it so.
  // The notes on peers' messages are worded for how agents work together: the longer counts.
  // The shipping gate, which the person may turn on while it waits, adds to the note's rules.
  const texts = agentMode.options.map((mode) =>
    wrap([message], () => message.response === undefined, "x".repeat(markLength), {
      fromClosed: () => message.response === undefined,
      mode,
      gated: true,
    }),
  )
  return Math.max(
    ...texts.flatMap((text) =>
      allAgents.flatMap((agent) => {
        const { messaging } = harnesses[agent]
        // A tool-call hook carries a lead's message, under each name its events have.
        const tools = Object.entries(messaging.asks)
          .filter(([, kind]) => kind === "tool")
          .map(([event]) => byteLength(messaging.call?.(text, event) ?? ""))
        return [byteLength(messaging.stop(text)), byteLength(messaging.prompt(text)), ...tools]
      }),
    ),
  )
}

/**
 * Who a send is for: the terminals named, by bare handle, and, with `team`, every one the
 * caller leads; and `to` as written, bare, which a refusal of a name there quotes.
 */
type Addressees = {
  readonly handles: readonly string[]
  readonly team: boolean
  readonly written: string
}

/**
 * The word in `to` that names the caller's team: the terminals it leads, or, for a terminal
 * that leads none, its lead and the lead's other members.
 */
export const teamWord = "team"

/**
 * `to` read: one handle, several separated by spaces or commas (or given as a list), and
 * `team` for the caller's team; each handle bare, each once.
 */
const addressees = (to: string | readonly string[]): Addressees => {
  const words = (typeof to === "string" ? to.split(/[\s,]+/) : to)
    .map((word) => bareHandle(word.trim()))
    .filter((word) => word !== "")
  return {
    handles: [...new Set(words.filter((word) => word !== teamWord))],
    team: words.includes(teamWord),
    written: typeof to === "string" ? bareHandle(to) : words.join(" "),
  }
}

/**
 * The most characters an address may have as written: a handle's 64, its `@`, and a
 * project's name, which its word reads loosely.
 */
const addressMost = 64 + 1 + 200

const sendRequest = z.strictObject({
  to: z
    .union([
      z.string().min(1).max(4096),
      z
        .array(
          z
            .string()
            .min(1)
            .max(addressMost + 1),
        )
        .min(1)
        .max(256),
    ])
    .transform(addressees)
    .refine(({ handles, team }) => team || handles.length > 0)
    .refine(({ handles }) =>
      handles.every(
        (written) => written.length <= addressMost && addressOf(written).handle.length <= 64,
      ),
    ),
  text: z.string().max(64 * 1024),
})

/**
 * What `team` may ask: every member's latest entries, whatever the caller saw before.
 * Anything it can't read, as from a newer relay, asks for nothing.
 */
const teamRequest = z.object({ all: z.boolean().optional().catch(undefined) })

/** How many terminals one `agents` lookup may name. */
export const lookedMost = 16

/**
 * What `agents` may ask: terminals by handle (one, several separated by spaces or commas,
 * or a list), each looked up whole. Anything else it can't read, as an older relay's
 * `terminal` or `full`, asks for the listing.
 */
const agentsRequest = z.object({
  // The project to list: its word, or its name as written.
  in: z.string().min(1).max(256).optional().catch(undefined),
  // A handle too long for any is no handle there, which the lookup refuses, naming them all.
  handles: z
    .union([z.string().min(1).max(4096), z.array(z.string().min(1).max(4096)).min(1).max(256)])
    .transform((to) => addressees(to).handles)
    .optional()
    .catch(undefined),
})

/** The project an `agents` call lists, as written; undefined for the caller's own session. */
export const placeOf = (request: unknown): string | undefined => {
  const parsed = agentsRequest.safeParse(request ?? {})
  const written = parsed.success ? parsed.data.in?.trim().replace(/^@/, "") : undefined
  return written === "" ? undefined : written
}

/** The handles an `agents` call looks up, bare, each once; none for the listing. */
export const lookedHandles = (request: unknown): readonly string[] => {
  const parsed = agentsRequest.safeParse(request ?? {})
  return parsed.success ? (parsed.data.handles ?? []) : []
}

/** How many callers' last looks at their team are kept; the oldest goes past it. */
const keptLooks = 512

/** Whose look at their team it is: the terminal and its root agent session, if bound. */
const lookKey = (live: Live): string =>
  JSON.stringify([live.terminalId, live.root?.agent ?? null, live.root?.sessionId ?? null])

/**
 * Whether a word could be a handle, letters, digits and dashes, as every handle is, or one
 * of another project, a handle and a project's word after its `@`.
 */
const handleShaped = (word: string): boolean => /^[\p{L}\p{N}_-]+(?:@[\p{L}\p{N}_-]+)?$/u.test(word)

/** The project words of an address across projects: the sender's, and its recipient's. */
type Words = { readonly from: string; readonly to: string }

/**
 * Where a send's `to` leads: the terminal it names, with the words of an address across
 * projects; or why none, where `reason` is undefined for a handle of the caller's own project
 * no terminal there has, which is described with its session's terminals.
 */
type Located =
  | { readonly ok: true; readonly recipient: Live; readonly words?: Words }
  | { readonly ok: true; readonly remote: RemoteRecipient; readonly words: Words }
  | { readonly ok: false; readonly reason?: string }

/** A located terminal of this runner's, as every check of a local one reads it. */
const localOf = (
  located: Located,
): { readonly recipient: Live; readonly words?: Words } | undefined =>
  located.ok && "recipient" in located ? located : undefined

/** The one terminal a send names, when it names one and not the team. */
const single = (to: Addressees): string | undefined =>
  !to.team && to.handles.length === 1 ? to.handles[0] : undefined

/** A recipient's handle, on this runner or a linked one. */
const handleOf = (recipient: Live | RemoteRecipient): string =>
  "terminalId" in recipient ? recipient.handle : recipient.agent.handle

/** The handles a send names, bare, each once; none for a request that can't be read. */
export const namedHandles = (request: unknown): readonly string[] => {
  const parsed = sendRequest.safeParse(request)
  return parsed.success ? parsed.data.to.handles : []
}

const refused = (reason: string) => ({ ok: false, reason }) as const

const oneOnly = refused("Name one terminal's handle to send it this message.")

// Closed, messaging keeps nothing more, so a message then would be lost, not queued.
const stopping = "Novadeck is stopping and couldn't keep the message; send it again once it's back."

/** What sending asks of the rest of messaging. */
export type SendingHost = {
  readonly sessions: Sessions
  readonly store: MessageStore
  readonly loops: Loops
  readonly now: () => number
  readonly holds: Holds
  readonly leading: Leading
  /** The projects there are, read each time, so a rename counts at once. */
  readonly projects: () => readonly Place[]
  /** The linked runners' agents and the links' post queues; none before links start. */
  readonly remotes: () => Remotes | undefined
}

/**
 * Agents' messages to each other, and what agents and the runner API read of them: a
 * message's checks, its thread and hold as it is sent, and what every answer tells its
 * sender; each terminal's peers described (`peers.ts`), and its threads listed.
 */
export class Sending {
  private readonly rates = new SendRates()
  /** What each caller saw at its last `team`, by its terminal and agent session (`lookKey`). */
  private readonly looks = new Map<string, Look>()

  constructor(private readonly host: SendingHost) {}

  /**
   * An agent's message to another terminal in its project and session, by that
   * terminal's exact handle. It never claims delivery: it answers where the message is,
   * or why not, describing every terminal there when `to` is no current handle.
   */
  send(terminalId: string, request: unknown, about: About = () => undefined): SendAnswer {
    // Refused before anything is sent: messaging's own callers name one terminal.
    const parsed = sendRequest.safeParse(request)
    const many = parsed.success && single(parsed.data.to) === undefined
    const answer: SendAnswer | TeamAnswer = many
      ? oneOnly
      : this.sendAny(terminalId, request, about)
    return "sent" in answer ? oneOnly : answer
  }

  /**
   * As `send`, and also to several terminals in one call (`to` names them, or `team` names
   * the caller's team): each gets its own message, judged as `send` judges it. The call
   * counts once against the caller's own rate when every recipient is a terminal it leads,
   * and once for each recipient otherwise.
   */
  sendAny(
    terminalId: string,
    request: unknown,
    about: About = () => undefined,
  ): SendAnswer | TeamAnswer {
    const live = this.host.sessions.get(terminalId)
    if (!live) return refused("Novadeck couldn't send the message.")
    if (this.host.store.closed) return refused(stopping)
    const answer = this.sendFrom(live, request, about)
    // Refused too, a sender whose own session never bound learns replies can't reach it.
    return answer.ok || !neverBound(live) ? answer : { ...answer, unbound: true }
  }

  /**
   * The agent messages to the terminal reach, and its root session once bound, as `send`
   * judges a recipient; or why none does. Undefined for a terminal messaging doesn't hold.
   */
  agentIn(terminalId: string): Deliverable | undefined {
    const live = this.host.sessions.get(terminalId)
    return live && deliverableAgent(live)
  }

  private sendFrom(live: Live, request: unknown, about: About): SendAnswer | TeamAnswer {
    const parsed = sendRequest.safeParse(request)
    if (!parsed.success)
      return refused(
        "A message needs `to`, a terminal's handle (or several, or `team`), and its `text`.",
      )
    const text = cleanText(parsed.data.text)
    const textRefusal = refusalOfText(text)
    if (textRefusal) return refused(textRefusal)
    const one = single(parsed.data.to)
    if (one === undefined) return this.sendTeam(live, parsed.data.to, text, about)
    const located = this.locate(live, one)
    if (!located.ok) return refused(located.reason ?? this.unknown(live, one, about))
    const { answer } =
      "remote" in located
        ? this.sendRemote(live, located.remote, text, true, located.words)
        : this.sendTo(live, located.recipient, text, true, located.words)
    return answer.ok ? { ...answer, ...this.extras(live) } : answer
  }

  /**
   * The terminal `written` names for the caller: a bare handle, one of its own project in
   * any session; `moth@api`, one of the project whose word is `api` (the caller's own too);
   * or why none (see `Located`).
   */
  private locate(live: Live, written: string): Located {
    const { handle, project } = addressOf(written)
    const { sessions } = this.host
    const places = project === null ? [] : this.places()
    const named = project === null ? [] : projectsNamed(places, project)
    const place = pickPlace(named, live.projectId)
    if (project === null || place?.id === live.projectId) {
      // A handle names one terminal of a project, but terminals made before that was so may
      // share one across sessions: the caller's own session's comes first, and several
      // elsewhere name none.
      const holders = sessions.inProject(live).filter((peer) => peer.handle === handle)
      const recipient =
        holders.find((peer) => peer.sessionId === live.sessionId) ??
        (holders.length === 1 ? holders[0] : undefined)
      if (recipient) return { ok: true, recipient }
      return holders.length > 1
        ? {
            ok: false,
            reason: `${holders.length} terminals in other sessions of this project are named ${mention(handle)}; ask the user which one they mean.`,
          }
        : { ok: false }
    }
    if (!place)
      return {
        ok: false,
        reason: unknownProject(project, named.length, otherWords(places, live.projectId)),
      }
    const word = projectWord(place.name)
    const own = places.find((each) => each.id === live.projectId)
    if (place.runner !== undefined) {
      const agents = this.host.remotes()?.agentsIn(place.runner.id, place.id) ?? []
      const agent = agents.find((each) => each.handle === handle)
      if (!agent)
        return {
          ok: false,
          reason: unknownThere(
            handle,
            word,
            agents.map((each) => each.handle),
          ),
        }
      return {
        ok: true,
        remote: { runner: place.runner, place: { ...place, runner: place.runner }, agent },
        words: { from: projectWord(own?.name ?? live.projectId), to: word },
      }
    }
    const there = sessions.of(place.id)
    const recipient = there.find((peer) => peer.handle === handle)
    if (!recipient)
      return {
        ok: false,
        reason: unknownThere(
          handle,
          word,
          there.map((peer) => peer.handle),
        ),
      }
    return {
      ok: true,
      recipient,
      words: { from: projectWord(own?.name ?? live.projectId), to: word },
    }
  }

  /** This runner's projects, then the linked runners' it doesn't have, each once by id. */
  private places(): readonly AnyPlace[] {
    return placesOf(this.host.projects(), this.host.remotes()?.places() ?? [])
  }

  /** Why `handle` is no terminal there, describing every terminal there, as `send` does. */
  private unknown(live: Live, handle: string, about: About): string {
    return unknownHandle(
      handle,
      live.handle,
      this.peers(live, about),
      this.host.now(),
      this.host.leading.leadOf(live.terminalId) ?? null,
    )
  }

  /**
   * The caller's message to several terminals: each named one, and with `team` every one of
   * its team, gets its own, judged as `send` judges it. A call to terminals the caller leads
   * counts once against the caller's own rate and the runner's, if any recipient keeps one;
   * any other counts once for each recipient, and is refused whole when the caller's rate
   * can't cover them all. A terminal named that is no handle there refuses the whole call,
   * so nothing goes to some of them only.
   */
  private sendTeam(
    live: Live,
    to: Addressees,
    text: string,
    about: About,
  ): SendAnswer | TeamAnswer {
    const named: (Live | RemoteRecipient)[] = []
    const words = new Map<Live | RemoteRecipient, Words>()
    for (const handle of to.handles) {
      const located = this.locate(live, handle)
      // The name itself, unless `to` holds what no handle has, as `@fox · api`, which an
      // agent may have meant as one name: then quoted as written.
      if (!located.ok)
        return refused(
          located.reason ??
            this.unknown(live, to.handles.every(handleShaped) ? handle : to.written, about),
        )
      const recipient = "remote" in located ? located.remote : located.recipient
      named.push(recipient)
      if (located.words) words.set(recipient, located.words)
    }
    const led = this.teammates(live)
    const team = to.team ? this.teamOf(live, led) : []
    const recipients: (Live | RemoteRecipient)[] = [...new Set([...team, ...named])]
    if (recipients.length === 0)
      return refused(
        "`team` names the terminals you lead, or, if you lead none, your lead and its other " +
          "members, and you have neither here; send to a terminal by its handle.",
      )
    // Only a lead's message to its own team is one direction for all: any other costs each.
    const count = recipients.every(
      (recipient) => "terminalId" in recipient && led.includes(recipient),
    )
      ? 1
      : recipients.length
    const own = this.rates.sender(live.terminalId, this.host.now(), this.senderLimit(live), count)
    if (!own.ok) return refused(own.reason)
    const sent = recipients.map((recipient) =>
      "terminalId" in recipient
        ? this.sendTo(live, recipient, text, false, words.get(recipient))
        : this.sendRemote(live, recipient, text, false, words.get(recipient)!),
    )
    const kept = sent.filter((each) => each.kept).length
    if (kept > 0) own.spend(count === 1 ? 1 : kept)
    // Refused for every one: the call failed, as a send to one refused does.
    if (sent.every(({ answer }) => !answer.ok))
      return refused(
        sent
          .map(({ answer }, index) =>
            answer.ok
              ? ""
              : `Not sent to ${mention(address(handleOf(recipients[index]!), words.get(recipients[index]!)?.to))}: ${answer.reason}`,
          )
          .join("\n"),
      )
    return {
      ok: true,
      sent: sent.map(({ answer }, index) =>
        answer.ok
          ? answer
          : {
              ok: false,
              to: address(handleOf(recipients[index]!), words.get(recipients[index]!)?.to),
              reason: answer.reason,
            },
      ),
      ...this.extras(live),
    }
  }

  /**
   * What `team` names for the caller: the terminals it leads (`led`), or, if it leads none,
   * its lead and the lead's other members, which are its siblings. A terminal that both
   * leads and is led keeps the terminals it leads; it names its own lead by handle.
   */
  private teamOf(live: Live, led: readonly Live[]): readonly Live[] {
    if (led.length > 0) return led
    const lead = this.host.leading.leadPeer(live.terminalId)
    if (!lead) return []
    const boss = this.host.sessions.get(lead.terminalId)
    if (!boss) return []
    return [boss, ...this.teammates(boss).filter((peer) => peer.terminalId !== live.terminalId)]
  }

  /**
   * How many messages a minute the terminal may send: more for a lead, by the terminals it
   * leads now.
   */
  private senderLimit(live: Live | undefined): number {
    return senderRate(live ? this.teammates(live).length : 0)
  }

  /**
   * The terminals the caller leads now, its team: not one it leads only until its brief is
   * delivered, which takes that brief and nothing more as its lead's.
   */
  private teammates(live: Live): Live[] {
    return this.host.sessions
      .scoped(live)
      .filter(
        (peer) => leads(peer, live) && this.host.leading.briefOf(peer.terminalId) === undefined,
      )
  }

  /**
   * The caller's message to one recipient, as it is sent now: checked, threaded, held as
   * its thread is, and kept; or why not. With `own`, it counts against the caller's own rate
   * and the runner's; without, the caller counts its call once itself. `kept` says whether
   * a new message was kept, not a duplicate answered nor a refusal.
   */
  private sendTo(
    live: Live,
    recipient: Live,
    text: string,
    own: boolean,
    words?: Words,
  ): { readonly answer: SendAnswer; readonly kept: boolean } {
    const { store, holds } = this.host
    const { terminalId } = live
    const answer = (value: SendAnswer, kept = false) => ({ answer: value, kept })
    // The recipient as the caller addresses it: `@moth`, or `@moth@api` in another project.
    const named = mention(address(recipient.handle, words?.to))
    const deliverable = deliverableAgent(recipient)
    if (!deliverable.ok)
      return answer(
        refused(
          words
            ? deliverable.reason.replace(
                mention(recipient.handle),
                mention(address(recipient.handle, words.to)),
              )
            : deliverable.reason,
        ),
      )
    const { agent } = deliverable
    const now = this.host.now()
    const known = threadBetween(store.threads(), terminalId, recipient.terminalId, now)
    // The person stopped it: nothing continues it, and the refusal leaves its clock alone.
    if (stoppedBetween(store.threads(), terminalId, recipient.terminalId, now))
      return answer(
        refused(
          `The user stopped your thread with ${named} in Novadeck. ` +
            `Don't message ${named} about it again unless the user asks.`,
        ),
      )
    const same = duplicateOf(store.messages(), terminalId, recipient.terminalId, text, now)
    if (same) return answer(this.answer(same, recipient))
    // Idle or not, judged from the thread's previous message to now; the count of the idle in
    // a row starts the hold at its sixth, and stays as it was once held. A new thread of a
    // pair with messages waiting held goes on with the pair's run, from the pair's last
    // message, so a loop gains nothing by letting its thread lapse.
    const carried = known ? undefined : holds.carriedRun(terminalId, recipient.terminalId)
    const from = known?.lastAt ?? carried?.from
    const quiet = from !== undefined && holds.idleSince(from, now, terminalId, recipient.terminalId)
    const before = (known ? holds.run(known.id) : carried?.run) ?? { count: 0, senders: [] }
    const run =
      known?.heldFrom != null
        ? before
        : quiet
          ? { count: before.count + 1, senders: [...before.senders, terminalId] }
          : { count: 0, senders: [] }
    const starts = known?.heldFrom == null && run.count >= idleToHold
    const hop = (known?.hops ?? 0) + 1
    const heldFrom = starts ? hop : (known?.heldFrom ?? null)
    const heldFor = starts ? ("loop" as const) : (known?.heldFor ?? null)
    const thread: Thread = known
      ? { ...known, hops: hop, heldFrom, heldFor, lastAt: now }
      : {
          id: store.freshThreadId(),
          between: [terminalId, recipient.terminalId],
          projects: [live.projectId, recipient.projectId],
          hops: 1,
          heldFrom: starts ? 1 : null,
          heldFor: starts ? ("loop" as const) : null,
          lastAt: now,
          stoppedAt: null,
        }
    // Its authority is fixed now: from the recipient's running lead, it is marked so when
    // delivered, and never awaits release, whatever happens to the lead after.
    const fromLead = leads(recipient, live) && this.host.leading.marks(recipient.terminalId)
    const toLead = leads(live, recipient)
    const message: Message = {
      ...this.draft(
        live,
        text,
        { terminalId: recipient.terminalId, handle: recipient.handle, agent },
        words,
      ),
      id: store.freshMessageId(),
      thread: thread.id,
      hop: thread.hops,
      to: {
        terminalId: recipient.terminalId,
        handle: recipient.handle,
        agent,
        sessionId: deliverable.sessionId,
        ...(words && { project: words.to }),
      },
      fromLead,
      toLead,
      state: waiting({ hop: thread.hops }, thread, store.isPaused()),
    }
    const vetted = this.vet(message, own)
    if (!vetted.ok) return answer(vetted)
    // One held beyond the pair's ten isn't kept, and uses no hop; if it began the hold, that
    // stays, at its hop, so the pair's next messages are held too.
    if (
      holdOf(message, thread, store.isPaused()) === "release" &&
      holds.heldBetween(terminalId, recipient.terminalId) >= heldPerPair
    ) {
      // A refused first message of a new thread keeps no thread: the pair's next is judged
      // the same way, from the held messages still waiting.
      if (known && starts) {
        store.putThread({ ...known, heldFrom, heldFor })
        holds.setRun(known.id, run)
      }
      return answer(
        refused(
          `refused: you and ${named} already have ten messages waiting ` +
            "for the user's release; this one wasn't kept. Wait for the user rather than " +
            `messaging ${named} again.`,
        ),
      )
    }
    vetted.spend()
    holds.setRun(thread.id, run)
    if (quiet) holds.idle(message.id)
    this.host.loops.sent(terminalId, now)
    store.putThread(thread)
    store.put(message)
    return answer(this.answer(message, recipient), true)
  }

  /**
   * The caller's message to a terminal on a linked runner, as its sender half (see
   * architecture/multi-runner.md, "A message across two runners"): checked here as one to a
   * terminal of this runner's is, by its size, a stopped thread, the duplicate and the rates,
   * kept in state `remote` and put on that link's post queue. The recipient's runner judges the
   * rest, and holds it if the loop rule says so, when it is posted; until then the answer says
   * it is kept, which `handed` turns into where it stands once the post is answered.
   */
  private sendRemote(
    live: Live,
    remote: RemoteRecipient,
    text: string,
    own: boolean,
    words: Words,
  ): { readonly answer: SendAnswer; readonly kept: boolean } {
    const { store, holds } = this.host
    const answer = (value: SendAnswer, kept = false) => ({ answer: value, kept })
    const remotes = this.host.remotes()
    const { agent: target, runner } = remote
    const named = mention(address(target.handle, words.to))
    if (!remotes) return answer(refused(stopping))
    const agent = knownAgent(target.agent) ?? knownAgent(target.expecting)
    if (target.untrusted === true)
      return answer(refused(untrustedThere(named, knownAgent(target.agent), runner.word)))
    if (!target.takes || (target.agent === null && target.expecting === null))
      return answer(refused(`${named} has no agent running there that Novadeck can deliver to.`))
    const now = this.host.now()
    // Only the threads shared with that runner, whatever its roster says of its terminals' ids.
    const shared = [...store.threads()].filter((thread) => thread.link?.runner === runner.id)
    if (stoppedBetween(shared, live.terminalId, target.terminalId, now))
      return answer(
        refused(
          `The user stopped your thread with ${named} in Novadeck. ` +
            `Don't message ${named} about it again unless the user asks.`,
        ),
      )
    const same = duplicateOf(store.messages(), live.terminalId, target.terminalId, text, now)
    if (same) return answer(this.handed(same.id) ?? refused(stopping))
    const known = threadBetween(shared, live.terminalId, target.terminalId, now)
    // The sender's half of the loop rule: its own end did no work since the thread's previous
    // message. The recipient's runner adds its own end, and holds the message if need be.
    const quiet =
      known !== undefined && this.host.loops.worked(live.terminalId, known.lastAt, now) === false
    const hop = (known?.hops ?? 0) + 1
    const thread: Thread = known
      ? { ...known, hops: hop, lastAt: now }
      : {
          id: store.freshThreadId(),
          between: [live.terminalId, target.terminalId],
          // Both this runner's own: the far end's project is the link's to name.
          projects: [live.projectId, live.projectId],
          hops: 1,
          heldFrom: null,
          heldFor: null,
          lastAt: now,
          stoppedAt: null,
          link: {
            thread: longId(),
            runner: runner.id,
            project: remote.place.id,
            word: words.to,
            pending: [],
          },
        }
    const to: { terminalId: string; handle: string; agent: Message["to"]["agent"] } = {
      terminalId: target.terminalId,
      handle: target.handle,
      // A harness this build doesn't know, as that runner's roster said: nothing here delivers it.
      agent: agent ?? newer,
    }
    const message: Message = {
      ...this.draft(live, text, to, words),
      id: linkMessageId(),
      thread: thread.id,
      hop,
      to: { ...to, sessionId: null, project: words.to, runner: runner.id },
      state: "remote",
      handed: { acceptedAt: null, state: null, gone: null },
    }
    const vetted = this.vet(message, own)
    if (!vetted.ok) return answer(vetted)
    vetted.spend()
    if (quiet) holds.idle(message.id)
    this.host.loops.sent(live.terminalId, now)
    store.putThread(thread)
    store.put(message)
    remotes.post(message.id)
    return answer(this.handed(message.id) ?? refused(stopping), true)
  }

  /**
   * What `send` answers of a message it kept for a terminal on a linked runner, as it stands
   * now: kept here until that runner accepts it (held while this runner's pause keeps it in the
   * queue), then where that runner said it is. Undefined for one no longer kept, as one that
   * runner refused while its send waited.
   */
  handed(messageId: string, asleep = false): SendAnswer | undefined {
    const message = this.host.store.message(messageId)
    if (!message || !isHanded(message)) return undefined
    const word =
      (message.to.runner && this.host.remotes()?.runner(message.to.runner)?.word) ?? "that machine"
    const base = {
      ok: true,
      to: address(message.to.handle, message.to.project),
      id: message.id,
    } as const
    const { handed } = message
    if (handed.acceptedAt === null)
      return this.host.store.isPaused()
        ? { ...base, state: "held", held: "paused" }
        : { ...base, state: "queued", route: keptRoute(word) }
    const state: MessageState = handed.state ?? "queued"
    if (state === "held") {
      const held = handed.held ?? "release"
      return {
        ...base,
        state,
        held,
        ...(held === "release" && {
          why:
            `the user's release on ${word} holds your thread with ` +
            `${mention(address(message.to.handle, message.to.project))}, as neither of you did ` +
            "any work between messages. Get on with the work, or wait for the user, rather " +
            "than messaging again.",
        }),
      }
    }
    if (state !== "queued") return { ...base, state }
    return asleep
      ? { ...base, state, asleep: true, route: asleepRoute }
      : { ...base, state, route: handedRoute(word) }
  }

  /**
   * Why `send` would refuse the caller's message to a terminal not yet open, running
   * `agent`, as its task: every check `send` makes but the recipient's own; undefined
   * when it would take it.
   */
  refusal(terminalId: string, text: string, agent: AgentName): string | undefined {
    const live = this.host.sessions.get(terminalId)
    if (!live) return "Novadeck couldn't send the message."
    if (this.host.store.closed) return stopping
    const clean = cleanText(text)
    const textRefusal = refusalOfText(clean)
    if (textRefusal) return textRefusal
    // The longest handle a terminal may have, so the size is never underestimated.
    const vetted = this.vet(
      this.draft(live, clean, {
        terminalId: "",
        handle: "z".repeat(12) + "999999999",
        agent,
      }),
    )
    return vetted.ok ? undefined : vetted.reason
  }

  /** A message from the caller to a recipient, as it would be sent now, for `vet`. */
  private draft(
    live: Live,
    text: string,
    to: {
      readonly terminalId: string
      readonly handle: string
      readonly agent: Message["to"]["agent"]
    },
    words?: Words,
  ): Message {
    return {
      id: "m-0000000000",
      projectId: live.projectId,
      thread: "t-0000000000",
      hop: 1,
      from: {
        kind: "agent",
        terminalId: live.terminalId,
        handle: live.handle,
        agent: live.root?.agent ?? null,
        sessionId: live.root?.sessionId ?? null,
        ...(words && { project: words.from }),
      },
      to: { ...to, sessionId: null, ...(words && { project: words.to }) },
      text,
      sentAt: this.host.now(),
      state: "queued",
      deliveredAt: null,
      notified: false,
      stopped: false,
      fromLead: false,
      toLead: false,
    }
  }

  /**
   * What `send` checks of a message beyond its text, as it would be sent: its size once
   * delivered, the recipient's undelivered cap, and the rates, with the send times it
   * would spend. One check for every way a message is sent, so they never drift apart.
   * Without `own`, only the pair's rate is checked: a send to several terminals counts
   * against the caller's own once, itself.
   */
  private vet(
    message: Message,
    own = true,
  ):
    | { readonly ok: false; readonly reason: string }
    | { readonly ok: true; readonly spend: () => void } {
    // Alone in a delivery, it must fit whichever harness it reaches, as it is printed.
    const size = deliveredBytes(message)
    if (size > maxDeliveryBytes) {
      // A path on this machine is no use to an agent on another.
      const machine = message.to.runner && this.host.remotes()?.runner(message.to.runner)?.word
      return refused(
        `Delivered, this message would take ${size} bytes, over the ${maxDeliveryBytes} a ` +
          'delivery may: plain text of up to 4 KB fits, but characters such as < > & " and ' +
          "line breaks take more room once escaped. " +
          (message.to.runner
            ? `Shorten it, or send it in parts: ${mention(address(message.to.handle, message.to.project))} ` +
              `is on ${machine ? `${machine}, another machine` : "another machine"}, where a path on this one ` +
              "is no use; or commit and push it so it can fetch it."
            : "Shorten it, or put it in a file and send its path."),
      )
    }
    const { to, from } = message
    // For another machine's agent, those kept here that it hasn't accepted count too: what it
    // accepted, it counts itself.
    const waitingThere = [...this.host.store.messages()].filter(
      (each) =>
        !each.response &&
        each.to.terminalId === to.terminalId &&
        (undelivered(each) ||
          (isHanded(each) && each.handed.acceptedAt === null && each.handed.state !== "gone")),
    ).length
    if (waitingThere >= maxUndelivered)
      return refused(
        `${mention(address(to.handle, to.project))} already has ${maxUndelivered} messages waiting; ` +
          "wait for it to take them before sending more.",
      )
    // Only terminals' agents send under the rates; the person's and Novadeck's never come here.
    if (from.kind !== "agent") return refused("Only an agent's message is sent this way.")
    const limit = this.senderLimit(this.host.sessions.get(from.terminalId))
    return own
      ? this.rates.check(from.terminalId, to.terminalId, message.sentAt, limit)
      : this.rates.pair(from.terminalId, to.terminalId, message.sentAt, limit)
  }

  /** What `send` answers of a message to `recipient`. */
  private answer(message: Message, recipient: Live): SendAnswer {
    const base = {
      ok: true,
      to: address(message.to.handle, message.to.project),
      id: message.id,
      // Only a message for this runner's own terminal is answered here, never one `remote`.
      state: message.state as MessageState,
    } as const
    if (message.state === "held") {
      const held = this.host.store.holdOf(message)
      const why = this.host.holds.holdWhy(message)
      return held ? { ...base, held, ...(why && { why }) } : base
    }
    if (message.state !== "queued") return base
    // No process runs there: the message is what starts one.
    if (this.host.sessions.asleep(recipient.terminalId)) {
      const stuck = this.host.sessions.stuck(recipient.terminalId)
      return { ...base, asleep: true, route: stuck ? stuckRoute(stuck) : asleepRoute }
    }
    const astray = this.host.sessions.stuck(recipient.terminalId)
    if (astray) return { ...base, route: astrayRoute(astray) }
    const agent = standingOf(recipient)?.agent ?? recipient.shown?.agent
    const profile = agent ? harnesses[agent].messaging : undefined
    return {
      ...base,
      route: profile
        ? route(
            recipient.delivery,
            profile.silentOnFailure,
            isFromLead(message)
              ? midTurnCall(
                  profile.call !== undefined,
                  profile.reinjectPerCall || profile.asksEveryCall === true,
                )
              : undefined,
            recipient.waits ?? undefined,
            promptsInBackground(recipient),
          )
        : "when its agent starts: rung once Novadeck sees it at its prompt, else at its first turn",
    }
  }

  /**
   * What every answer to the sender adds: its messages newly gone, or held long, and whether
   * replies reach it.
   */
  private extras(live: Live) {
    const gone = this.goneFrom(live.terminalId)
    const holds = this.host.holds.heldFrom(live.terminalId)
    return {
      ...(gone.length > 0 && { gone }),
      ...(holds.length > 0 && { holds }),
      ...(neverBound(live) && { unbound: true as const }),
    }
  }

  /** The caller's messages gone since it was last told, told now, as every answer tells them. */
  goneFrom(terminalId: string): readonly GoneMessage[] {
    const { store, leading } = this.host
    const gone = [...store.messages()].filter(
      (message) =>
        senderTerminal(message.from) === terminalId &&
        (message.state === "gone" || (isHanded(message) && message.handed.state === "gone")) &&
        !message.notified,
    )
    for (const message of gone) store.put({ ...message, notified: true })
    const told = gone.map((message) => ({
      id: message.id,
      to: address(message.to.handle, message.to.project),
      ...(message.stopped && !leading.released(message.id) && { stopped: true as const }),
      ...(leading.released(message.id) && { released: true as const }),
    }))
    // Told: the flag has done its work.
    for (const message of gone) leading.forgot(message.id)
    return told
  }

  /**
   * The messages `from` sent `to` that wait to arrive, oldest first, and whether each is
   * held: closing `from` lets them arrive after it closed, marked so. One leased is left
   * out, as its recipient's harness already has it.
   */
  onTheWay(from: string, to: string): readonly OnTheWay[] {
    return [...this.host.store.messages()]
      .filter(
        (message) =>
          senderTerminal(message.from) === from &&
          message.to.terminalId === to &&
          (message.state === "queued" || message.state === "held"),
      )
      .toSorted((a, b) => a.sentAt - b.sentAt)
      .map(({ id, sentAt, state }) => ({ id, sentAt, held: state === "held" }))
  }

  /**
   * The messages `terminalId` sent that are yet to reach their recipients, oldest first, each
   * as `send` answers of one: where it is and when it arrives. One leased is left out, as its
   * recipient's harness already has it, and one to a terminal that closed, as it never arrives.
   */
  stillOnTheWay(terminalId: string): readonly SendAnswer[] {
    return [...this.host.store.messages()]
      .filter(
        (message) =>
          senderTerminal(message.from) === terminalId &&
          (message.state === "queued" || message.state === "held"),
      )
      .toSorted((a, b) => a.sentAt - b.sentAt)
      .flatMap((message) => {
        const recipient = this.host.sessions.get(message.to.terminalId)
        return recipient ? [this.answer(message, recipient)] : []
      })
  }

  /**
   * How many messages terminals other than `except` sent `terminalId` that are yet to
   * arrive, which closing it makes gone.
   */
  waitingFor(terminalId: string, except: string): number {
    return [...this.host.store.messages()].filter(
      (message) =>
        message.to.terminalId === terminalId &&
        senderTerminal(message.from) !== except &&
        !isNotice(message) &&
        undelivered(message),
    ).length
  }

  /**
   * Whether `send` would answer this request by describing the terminals there, as its
   * `to` is no current handle of theirs; only then does it need their whereabouts.
   */
  describes(terminalId: string, request: unknown): boolean {
    const live = this.host.sessions.get(terminalId)
    const parsed = sendRequest.safeParse(request)
    if (!live || !parsed.success) return false
    return parsed.data.to.handles.some((handle) => {
      const located = this.locate(live, handle)
      return !located.ok && located.reason === undefined
    })
  }

  /**
   * The terminal `to` names for the caller as `send` finds its recipient, a bare handle in any
   * session of its project or `moth@api` in another, for the checks made before a send;
   * or why none.
   */
  reach(terminalId: string, to: string): PeerAnswer {
    const live = this.host.sessions.get(terminalId)
    if (!live) return refused("Novadeck couldn't find the terminals here.")
    const located = this.locate(live, to)
    if (!located.ok) return refused(located.reason ?? `"${to}" is no terminal's handle here.`)
    if ("remote" in located) {
      const { agent } = located.remote
      const now = this.host.now()
      const { reused } = agent
      return {
        ok: true,
        terminalId: agent.terminalId,
        handle: agent.handle,
        agent: knownAgent(agent.agent) ?? knownAgent(agent.expecting),
        remote: {
          title: agent.title ?? "untitled",
          summary: agent.summary,
          givenAt: reused ? now - reused.given * 1000 : 0,
          former: reused
            ? { title: reused.title ?? "untitled", closedAt: now - reused.ago * 1000 }
            : null,
        },
      }
    }
    const { recipient } = located
    return {
      ok: true,
      terminalId: recipient.terminalId,
      handle: recipient.handle,
      agent: standingOf(recipient)?.agent ?? recipient.shown?.agent ?? recipient.expecting,
    }
  }

  /**
   * The terminals an `agents` call describes beyond the caller's own session: those it looks
   * up by handle or address, or every one of the project `in` names; none for the listing.
   */
  beyond(terminalId: string, request: unknown): readonly string[] {
    const live = this.host.sessions.get(terminalId)
    if (!live) return []
    const handles = lookedHandles(request)
    if (handles.length > 0)
      return handles.flatMap((handle) => {
        const located = localOf(this.locate(live, handle))
        return located ? [located.recipient.terminalId] : []
      })
    const written = placeOf(request)
    const place = written === undefined ? undefined : this.placeNamed(live, written)
    if (!place?.ok) return []
    // A linked runner's project: its agents, which the caller's session is shown too.
    return place.remote
      ? place.remote.map((peer) => peer.terminalId)
      : place.terminals.map((each) => each.terminalId)
  }

  /**
   * The project `written` names for the caller, by its word, with its running terminals
   * (the caller's own project's in every session, but the caller); or why none.
   */
  private placeNamed(
    live: Live,
    written: string,
  ):
    | {
        readonly ok: true
        readonly word: string | null
        readonly terminals: readonly Live[]
        /** A linked runner's project, its agents as that runner's roster lists them. */
        readonly remote?: readonly Peer[]
      }
    | { readonly ok: false; readonly reason: string } {
    const word = projectWord(written)
    const places = this.places()
    const named = projectsNamed(places, word)
    const place = pickPlace(named, live.projectId)
    if (!place)
      return {
        ok: false,
        reason: unknownProject(word, named.length, otherWords(places, live.projectId)),
      }
    if (place.runner !== undefined) {
      const runner = place.runner
      const now = this.host.now()
      const agents = this.host.remotes()?.agentsIn(runner.id, place.id) ?? []
      return {
        ok: true,
        word: projectWord(place.name),
        terminals: [],
        remote: agents.map((agent) => rosterPeer(agent, { ...place, runner }, now)),
      }
    }
    return place.id === live.projectId
      ? { ok: true, word: null, terminals: this.host.sessions.inProject(live) }
      : { ok: true, word: projectWord(place.name), terminals: this.host.sessions.of(place.id) }
  }

  /**
   * The other running terminal in the caller's project and session whose exact handle
   * `to` is, as `send` finds its recipient, with the agent running there as `agents`
   * names it, or the one it is opened to run and expects to bind; or why there is none,
   * describing every terminal there as `send` does.
   */
  peer(terminalId: string, to: string, about: About = () => undefined): PeerAnswer {
    const live = this.host.sessions.get(terminalId)
    if (!live) return refused("Novadeck couldn't find the terminals here.")
    const found = this.host.sessions.scoped(live).find((peer) => peer.handle === to)
    if (found)
      return {
        ok: true,
        terminalId: found.terminalId,
        handle: found.handle,
        agent: standingOf(found)?.agent ?? found.shown?.agent ?? found.expecting,
      }
    return refused(
      unknownHandle(
        to,
        live.handle,
        this.peers(live, about),
        this.host.now(),
        this.host.leading.leadOf(live.terminalId) ?? null,
      ),
    )
  }

  /**
   * The other terminals in the caller's project and session, each described by what
   * Novadeck knows of it, and the caller's own messages not yet delivered or gone, as one
   * text agents read; or, with handles, those terminals each looked up whole.
   */
  agents(terminalId: string, about: About = () => undefined, request: unknown = {}): AgentsAnswer {
    const { store, holds } = this.host
    const live = this.host.sessions.get(terminalId)
    if (!live) return refused("Novadeck couldn't list the terminals.")
    const handles = lookedHandles(request)
    if (handles.length > 0) return this.lookup(live, handles, about)
    const written = placeOf(request)
    if (written !== undefined) return this.place(live, written, about)
    const mine = [...store.messages()]
      .filter(
        (message) =>
          senderTerminal(message.from) === terminalId &&
          (undelivered(message) || message.state === "gone"),
      )
      .toSorted((a, b) => a.sentAt - b.sentAt)
    for (const message of mine)
      if (message.state === "gone" && !message.notified) store.put({ ...message, notified: true })
    const peers = this.peers(live, about)
    const text = renderAgents({
      handle: live.handle,
      lead: this.host.leading.leadOf(live.terminalId) ?? null,
      peers,
      messages: mine.map((message) => {
        const why = holds.holdWhy(message)
        return { message, hold: store.holdOf(message), ...(why !== undefined && { why }) }
      }),
      unbound: live.root === null,
      now: this.host.now(),
      coordination: coordinationLines(
        partiesOf(live, about(live.terminalId), peers),
        this.host.now(),
      ),
    })
    const others = projectsLine(otherWords(this.places(), live.projectId))
    // As every answer to the caller does, it tells of its messages held long, once.
    const held = holds.heldFrom(terminalId)
    return { ok: true, text: [text, ...(others ? [others] : []), ...held].join("\n") }
  }

  /**
   * The running terminals of the project `written` names, as `agents` with `in` lists them
   * (`renderPlace`): the caller's own in every session, or another's by their addresses; or
   * why none, naming the projects there are.
   */
  private place(live: Live, written: string, about: About): AgentsAnswer {
    const place = this.placeNamed(live, written)
    if (!place.ok) return refused(place.reason)
    const { word } = place
    const peers =
      place.remote ?? place.terminals.map((peer) => this.described(peer, about, word ?? undefined))
    const lead = this.host.leading.leadOf(live.terminalId) ?? null
    return {
      ok: true,
      text: renderPlace({ handle: live.handle, lead, word, peers, now: this.host.now() }),
    }
  }

  /**
   * The terminals named in the caller's project and session, each looked up whole (see
   * `renderLookup`), a peer as a teammate; or, where one is no current handle there, why,
   * describing every terminal there, as `send` refuses it.
   */
  private lookup(live: Live, handles: readonly string[], about: About): AgentsAnswer {
    const lead = this.host.leading.leadOf(live.terminalId) ?? null
    if (handles.length > lookedMost)
      return refused(`Look up at most ${lookedMost} terminals at once.`)
    const located = handles.map((handle) => ({ handle, at: this.locate(live, handle) }))
    const missing = located.find(({ at }) => !at.ok)
    if (missing && !missing.at.ok)
      return refused(
        missing.at.reason ??
          unknownHandle(
            missing.handle,
            live.handle,
            this.peers(live, about),
            this.host.now(),
            lead,
            "Look up",
          ),
      )
    const messages = [...this.host.store.messages()]
    const now = this.host.now()
    const text = renderLookup({
      handle: live.handle,
      lead,
      // One on a linked runner reads as its roster's line, for now.
      peers: located.flatMap(({ at }) =>
        !at.ok
          ? []
          : "remote" in at
            ? [rosterPeer(at.remote.agent, at.remote.place, now)]
            : [this.described(at.recipient, about, at.words?.to)],
      ),
      exchanges: (peer) => exchanged(messages, live.terminalId, peer),
      now: this.host.now(),
    })
    return { ok: true, text }
  }

  /**
   * The caller's team in its project and session, each member described as `agents`
   * describes it, with what happened since the caller's last `team` (every member's latest,
   * with `all`), as one text agents read. What the caller saw is kept per terminal and
   * agent session, in memory, so a new session starts afresh.
   */
  team(terminalId: string, about: About = () => undefined, request: unknown = {}): AgentsAnswer {
    const live = this.host.sessions.get(terminalId)
    if (!live) return refused("Novadeck couldn't list your team.")
    const parsed = teamRequest.safeParse(request ?? {})
    const key = lookKey(live)
    const messages = [...this.host.store.messages()]
    const { text, look } = renderTeam({
      handle: live.handle,
      lead: this.host.leading.leadOf(live.terminalId) ?? null,
      peers: this.peers(live, about),
      exchanges: (peer) => exchanged(messages, live.terminalId, peer),
      look: this.looks.get(key),
      all: parsed.success && parsed.data.all === true,
      now: this.host.now(),
    })
    this.looks.delete(key)
    this.looks.set(key, look)
    if (this.looks.size > keptLooks) this.looks.delete(this.looks.keys().next().value!)
    return { ok: true, text }
  }

  /**
   * The terminal's threads and messages with their states, for the runner API; an exited
   * terminal's too, while its messages are kept.
   */
  list(terminalId: string, handle: string): TerminalMessages {
    const { store, holds } = this.host
    const live = this.host.sessions.get(terminalId)
    const mine = [...store.messages()]
      .filter(
        (message) =>
          !isNotice(message) &&
          (senderTerminal(message.from) === terminalId || message.to.terminalId === terminalId),
      )
      .toSorted((a, b) => a.sentAt - b.sentAt)
    const remotes = this.host.remotes()
    const threads = listedThreads(terminalId, mine, {
      thread: (id) => store.thread(id),
      open: (id) => this.host.sessions.has(id) || (remotes?.listed(id) ?? false),
      runner: (id) => {
        const runner = remotes?.runner(id)
        return runner && { id: runner.id, name: runner.name }
      },
      idled: (id) => holds.run(id)?.count ?? 0,
      holdOf: (message) => store.holdOf(message),
      now: this.host.now(),
    })
    const notices = [...store.messages()]
      .filter(
        (message) =>
          isNotice(message) && message.to.terminalId === terminalId && message.deliveredAt !== null,
      )
      .toSorted((a, b) => a.deliveredAt! - b.deliveredAt!)
      .slice(-listedNoticesMost)
      .map((message) => ({
        id: message.id,
        text: message.text,
        sentAt: message.sentAt,
        deliveredAt: message.deliveredAt!,
      }))
    return {
      terminalId,
      handle,
      delivery: live?.delivery.state ?? "unbound",
      waits: live ? holds.waitsOf(live) : null,
      waitsSince: live ? holds.oldestHeld(live) : null,
      paused: store.isPaused(),
      threads,
      notices,
    }
  }

  /** When the latest message was delivered to each terminal: see `deliveredToAll`. */
  deliveredAt(): ReadonlyMap<string, number> {
    return deliveredToAll(this.host.store.messages())
  }

  /** The caller's peers in its project and session, described. */
  private peers(live: Live, about: About): Peer[] {
    return this.host.sessions.scoped(live).map((peer) => this.described(peer, about))
  }

  /**
   * A running terminal, described. One of another project, whose `word` is given, is named
   * by its address (`moth@api`) and leads no one the caller knows: a lead is its project's.
   */
  private described(peer: Live, about: About, word?: string): Peer {
    const described = this.describe(peer, about)
    return word === undefined
      ? described
      : { ...described, handle: address(described.handle, word), lead: null }
  }

  /** A running terminal as `agents` describes it, by its handle. */
  private describe(peer: Live, about: About): Peer {
    return peerOf({
      terminalId: peer.terminalId,
      handle: peer.handle,
      agent: standingOf(peer)?.agent ?? peer.shown?.agent ?? null,
      expecting: standingOf(peer) || peer.shown ? null : peer.expecting,
      untrusted: standingOf(peer) || peer.shown ? null : peer.untrusted,
      asleep: this.host.sessions.asleep(peer.terminalId),
      stuck: this.host.sessions.stuck(peer.terminalId),
      // Working as its terminal shows it too: waiting on subagents its turn left
      // running, as after an Esc, is no delivery phase.
      busy: peer.delivery.state === "working" || about(peer.terminalId)?.working === true,
      where: about(peer.terminalId),
      lead: this.host.leading.leadOf(peer.terminalId) ?? null,
    })
  }
}
