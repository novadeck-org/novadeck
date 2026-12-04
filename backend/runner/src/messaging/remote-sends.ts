import type { AgentName } from "@novadeck/protocol"

import type { Place } from "./addresses.js"
import type { Holds } from "./holds.js"
import type { Leading } from "./leading.js"
import { Linked } from "./linked.js"
import { deliverableAgent } from "./live.js"
import type { Loops } from "./loops.js"
import type { MessageStore } from "./message-store.js"
import { isHanded, type Message } from "./messages.js"
import { postBudgetMs, type Remotes } from "./remotes.js"
import type { RecipientAnswer, SendAnswer, Sending, TeamAnswer } from "./sending.js"
import type { Sessions } from "./sessions.js"

/** A terminal as a link's roster lists it, from what messaging knows (`RemoteSends.rostered`). */
export type Rostered = {
  readonly terminalId: string
  readonly handle: string
  readonly projectId: string
  readonly sessionId: string
  readonly agent: AgentName | null
  readonly expecting: AgentName | null
  readonly asleep: boolean
  readonly takes: boolean
  /** Its agent runs, but Novadeck's hooks aren't trusted for it. */
  readonly untrusted: boolean
  readonly lead: string | null
}

export type RemoteSendsHost = {
  readonly sessions: Sessions
  readonly store: MessageStore
  readonly holds: Holds
  readonly loops: Loops
  readonly leading: Leading
  readonly sending: Sending
  readonly now: () => number
  /** This runner's projects, for the word its terminals' project goes by. */
  readonly projects: () => readonly Place[]
}

/**
 * Messaging's side of the links (architecture/multi-runner.md, step 2): the links once they
 * start, this runner's roster from what messaging knows, `send`'s wait for linked runners to
 * answer its posts, and the messages and threads each link carries. `Linked` keeps the
 * messages themselves, both halves.
 */
export class RemoteSends {
  /** Messages with agents on linked runners: see `Linked`. */
  readonly linked: Linked
  private links: Remotes | undefined

  constructor(private readonly host: RemoteSendsHost) {
    this.linked = new Linked({ ...host, runner: (runnerId) => this.links?.runner(runnerId) })
    host.holds.remoteHeld = (terminalId) => this.linked.heldFacts(terminalId)
  }

  /** The links started: messages to linked runners' agents go through them. */
  connect(remotes: Remotes): void {
    this.links = remotes
  }

  /** The links, once they start; messages to linked runners wait for them till then. */
  get remotes(): Remotes | undefined {
    return this.links
  }

  /** The person released or stopped a thread: one shared with a linked runner is told there. */
  passed(threadId: string, action: "release" | "stop"): void {
    if (action === "stop") this.linked.stop(threadId)
    if (this.linked.pass(threadId, action)) this.links?.pass(threadId)
  }

  /**
   * Every terminal that runs an agent, or was opened to run one, as a link's roster lists it:
   * the agent there, whether a message can reach it now or once it wakes, and its lead.
   */
  rostered(): readonly Rostered[] {
    const { sessions, leading } = this.host
    return [...sessions.all()].flatMap((live) => {
      const agent = live.root?.agent ?? live.resting?.agent ?? live.shown?.agent ?? null
      const expecting = agent ? null : live.expecting
      if (!agent && !expecting && !live.untrusted) return []
      const deliverable = deliverableAgent(live)
      return [
        {
          terminalId: live.terminalId,
          handle: live.handle,
          projectId: live.projectId,
          sessionId: live.sessionId,
          agent: agent ?? live.untrusted,
          expecting,
          asleep: sessions.asleep(live.terminalId),
          takes: deliverable.ok,
          untrusted: !deliverable.ok && deliverable.code === "untrusted",
          lead: leading.leadOf(live.terminalId) ?? null,
        },
      ]
    })
  }

  /**
   * A `send`'s answer, after a wait of up to `postBudgetMs` for the linked runners it kept
   * messages for to answer their posts, so it says where each stands there, or why it was
   * refused, as a send to a terminal here would.
   */
  async settled(answer: SendAnswer | TeamAnswer): Promise<SendAnswer | TeamAnswer> {
    const { sending, store } = this.host
    const each = answer.ok ? ("sent" in answer ? answer.sent : [answer]) : []
    const ids = each.flatMap((one) =>
      one.ok && "id" in one && sending.handed(one.id)?.ok && this.unaccepted(one.id)
        ? [one.id]
        : [],
    )
    // Paused, the posts wait in the queue, and the answer says they are held.
    if (!this.links || ids.length === 0 || store.isPaused()) return answer
    this.linked.awaiting(ids)
    await this.links.settle(ids, postBudgetMs)
    const settle = <T extends SendAnswer | RecipientAnswer>(one: T): T | RecipientAnswer => {
      if (!one.ok || !ids.includes(one.id)) return one
      const { refused, asleep } = this.linked.settled(one.id)
      if (refused !== undefined) return { ok: false, to: one.to, reason: refused }
      const now = sending.handed(one.id, asleep)
      return now?.ok ? ({ ...one, ...now } as T) : one
    }
    if ("sent" in answer)
      return { ...answer, sent: answer.sent.map((one) => settle(one) as RecipientAnswer) }
    const one = settle(answer)
    return one.ok ? (one as SendAnswer) : { ok: false, reason: one.reason }
  }

  /**
   * Whether a message's sender on a linked runner closed since: that runner's roster, heard
   * while its link is up, no longer lists it. A roster kept while it can't be reached says
   * nothing either way.
   */
  closedThere(message: Message): boolean {
    const { from } = message
    if (from.kind !== "agent" || from.runner === undefined || !this.links) return false
    return this.links.reachable(from.runner) && !this.links.listed(from.terminalId)
  }

  /** The linked runner a message kept here is for; undefined for any other message. */
  runnerOf(messageId: string): string | undefined {
    const message = this.host.store.message(messageId)
    return message && isHanded(message) ? message.to.runner : undefined
  }

  /** The linked runner a thread is shared with; undefined for one between this runner's own. */
  threadRunner(threadId: string): string | undefined {
    return this.host.store.thread(threadId)?.link?.runner
  }

  /** Whether a message kept for a linked runner's agent waits for that runner to accept it. */
  unaccepted(messageId: string): boolean {
    const message = this.host.store.message(messageId)
    return (
      message !== undefined &&
      isHanded(message) &&
      message.handed.acceptedAt === null &&
      message.handed.state !== "gone"
    )
  }
}
