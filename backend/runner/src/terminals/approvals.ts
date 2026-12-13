import { randomUUID } from "node:crypto"

import type { AgentName, Approval, ApprovalAction, ApprovalAnswer } from "@novadeck/protocol"
import { z } from "zod"

import { DomainError } from "../errors.js"
import type { ClientWindows } from "./client-windows.js"
import { Followers, type Follower } from "./followers.js"

/** How an approval went: the person approved or declined it, or it ended with neither. */
export type ApprovalOutcome =
  /** The person approved it. */
  | "confirmed"
  /** The person declined it: things stay as they are. */
  | "declined"
  /** The client that was asked went away, or the runner stopped, before the person answered. */
  | "gone"
  /** Either terminal closed, so there is nothing left to approve. */
  | "withdrawn"

/**
 * How long a request the person allowed is remembered, so the agent's asking again for it, as
 * they also told it yes in its terminal, is told it was allowed rather than asking a second time.
 */
export const allowedMs = 5 * 60_000

/**
 * What a call that asks again gets, for the agent's answer: `true` as the person is asked to
 * confirm now, `allowed` as they already allowed it.
 */
export const confirmingOf = (again: "raised" | "confirming" | "allowed"): true | "allowed" =>
  again === "allowed" ? "allowed" : true

/**
 * What a refusal for a request still waiting adds: how the agent raises it, as the person may
 * have told it yes in its terminal.
 */
export const raiseHint =
  " If the user told you yes, call this again with exactly the same arguments as the request " +
  "that waits: Novadeck then asks them to confirm."

/** How a close of another terminal goes: at once, or once the person confirms. */
type CloseWay = "now" | "request"

/**
 * How an agent's close of another terminal goes: a teammate it leads, or a plain shell at
 * its prompt, closes at once; any other terminal that runs an agent, or a program other
 * than its shell (an ssh session, an editor, a server), closes only once the person confirms.
 * Where agents decide for themselves (Swarm), any terminal an agent opened closes at once too:
 * only one the person opened keeps those rules.
 */
export const closeWay = (input: {
  /** Whether the caller is the target's running lead. */
  readonly leads: boolean
  /** The agent running in the target, if any. */
  readonly agent: AgentName | null
  /** Whether a program other than the target's shell runs in its foreground, or may. */
  readonly busy: boolean
  /** Whether the person opened the target, as no agent's opener is recorded for it. */
  readonly byPerson: boolean
  /** Whether the person lets agents decide for themselves. */
  readonly swarm: boolean
}): CloseWay => {
  if (input.swarm && !input.byPerson) return "now"
  return input.leads || (input.agent === null && !input.busy) ? "now" : "request"
}

/**
 * An agent's reason for what it asks the person to approve, in its own words, as the tools that
 * ask take it: shown to the person with the request. One left blank, as a model may fill an
 * optional field, is none.
 */
export const approvalWhy = z
  .string()
  .trim()
  .max(1024)
  .transform((why) => (why === "" ? undefined : why))
  .optional()

/**
 * Whether an agent asking for `next` asks for what it already asked for, `asked`: the same kind
 * of act, to the same worktree or with the same command where it names one. A lead's brief or
 * a join's introduction may be worded again: the first stays, as the person read it.
 */
export const sameAction = (asked: ApprovalAction, next: ApprovalAction): boolean => {
  if (next.type === "run")
    return asked.type === "run" && asked.command === next.command && asked.cwd === next.cwd
  if (next.type === "take") return asked.type === "take" && asked.path === next.path
  return asked.type === next.type
}

/**
 * Agents' requests to close a terminal that runs an agent they don't lead or a program of its
 * own, to lead one, to join, leave or hand on a team, to take a worktree, or to open a terminal
 * that runs a command, on
 * their way to a client that approves them with the person. Each goes to the client that subscribed last
 * and waits, with no time limit, for the person's answer, until either terminal closes or
 * that client goes away. One asked while no client follows (no window open, no browser on a
 * server) waits for the first that follows, and shows in its Inbox. One waits at most for
 * each terminal.
 */
export class Approvals {
  /** Each client's stream, oldest first. */
  private readonly followers = new Followers<Approval>()

  /**
   * `host` reads, as each request comes: the client windows, which pick the client a request
   * goes to, and whether the agent in a terminal asks in the dialog at once (the tour's), not
   * the Inbox.
   */
  constructor(
    private readonly host: () => {
      readonly clients?: ClientWindows | undefined
      readonly asksAtOnce?: (terminalId: string) => boolean
    } = () => ({}),
  ) {}

  /** Requests the person allowed lately, each until its agent asks again or `allowedMs` pass. */
  private allowed: {
    readonly from: string
    readonly terminalId: string
    readonly action: ApprovalAction
    readonly at: number
  }[] = []

  /** Requests waiting for the person, by id, with the client each went to, if any yet. */
  private readonly pending = new Map<
    string,
    {
      /** The client it went to; none while it waits for one to follow. */
      follower: Follower<Approval> | undefined
      /**
       * Kept for the next client if its client goes unanswered: one made while no client
       * followed, or one that waits in the Inbox, which the person answers when they choose.
       */
      readonly kept: boolean
      /** As the client was last sent it: its stage rises from `ask` to `confirm`. */
      approval: Approval & { readonly type: "request" }
      readonly from: string
      readonly terminalId: string
      readonly settle: (outcome: ApprovalOutcome) => void
    }
  >()

  /**
   * The requests sent to `owner`'s client, until `signal` aborts, the owner is released, or the
   * runner shuts down. Those still waiting once it ends are settled as `gone`.
   */
  follow(owner: string, signal?: AbortSignal): AsyncGenerator<Approval> {
    return this.followers.follow(
      owner,
      (each) => this.abandon(each),
      signal,
      (follower) => this.arrived(follower),
    )
  }

  /**
   * Why the agent in `from` can't ask about `terminalId` now, as a request of its own about it
   * still waits; undefined when it can. Others' requests about the terminal don't stop it: one
   * waits in the Inbox for as long as the person leaves it, and the runner checks each again
   * when it is answered.
   */
  refusal(from: string, terminalId: string): "waiting" | undefined {
    if (
      [...this.pending.values()].some(
        (waiting) => waiting.terminalId === terminalId && waiting.approval.from === from,
      )
    )
      return "waiting"
    return undefined
  }

  /**
   * The agent in `from` asks again for what a request of its own still waits on: one in the
   * Inbox (`ask`) is raised to the dialog that asks the person at once (`confirm`), as they told
   * the agent yes in its terminal, and its client is sent it again; `raised` then, `confirming`
   * when it already asks at once, undefined when none waits. A `why` given now replaces the
   * first one. One the person allowed within `allowedMs` answers `allowed`, once: they also
   * told the agent yes, and it goes ahead already. Call it before `refusal`, which this request
   * would otherwise meet.
   */
  again(item: {
    readonly from: string
    readonly terminalId: string
    readonly action: ApprovalAction
    readonly why?: string | undefined
  }): "raised" | "confirming" | "allowed" | undefined {
    for (const waiting of this.pending.values()) {
      const { approval } = waiting
      if (
        approval.from !== item.from ||
        approval.terminalId !== item.terminalId ||
        !sameAction(approval.action, item.action)
      )
        continue
      if (approval.stage === "confirm") return "confirming"
      waiting.approval = {
        ...approval,
        stage: "confirm",
        ...(item.why !== undefined && { why: item.why }),
      }
      waiting.follower?.push(waiting.approval)
      return "raised"
    }
    const now = Date.now()
    this.allowed = this.allowed.filter((each) => now - each.at < allowedMs)
    const at = this.allowed.findIndex(
      (each) =>
        each.from === item.from &&
        each.terminalId === item.terminalId &&
        sameAction(each.action, item.action),
    )
    if (at === -1) return undefined
    this.allowed.splice(at, 1)
    return "allowed"
  }

  /**
   * Sends the client that shows the asking terminal's project, else the one used last, else the
   * newest, the request for `from` to do `action` to `terminalId`, in `sessionId`, with the
   * agent's `why`, or keeps it for the first client to follow; `settled` hears how it went,
   * once. It waits in the person's Inbox (`ask`) until they answer it there, or the agent asks
   * `again`; an agent the host's `asksAtOnce` names (the tour's) asks in the dialog
   * (`confirm`) from the start. Call `refusal` first: with one already waiting for
   * `terminalId`, nothing is sent and `settled` hears `gone`.
   */
  request(
    item: {
      readonly from: string
      readonly terminalId: string
      readonly sessionId: string
      readonly action: ApprovalAction
      readonly why?: string | undefined
    },
    settled: (outcome: ApprovalOutcome) => void,
  ): void {
    if (this.refusal(item.from, item.terminalId)) return settled("gone")
    const follower = this.followers.newest(this.host().clients?.choosing(item.sessionId))
    const requestId = randomUUID()
    const { why, ...rest } = item
    const approval: Approval & { readonly type: "request" } = {
      type: "request",
      requestId,
      ...rest,
      stage: this.host().asksAtOnce?.(item.from) ? "confirm" : "ask",
      ...(why !== undefined && { why }),
      at: Date.now(),
    }
    const waiting = {
      follower,
      kept: true,
      approval,
      from: item.from,
      terminalId: item.terminalId,
      settle: (outcome: ApprovalOutcome) => {
        this.pending.delete(requestId)
        if (outcome === "confirmed")
          this.allowed.push({
            from: item.from,
            terminalId: item.terminalId,
            action: item.action,
            at: Date.now(),
          })
        // The client may still show it: take it back.
        if (outcome === "withdrawn" || outcome === "gone")
          waiting.follower?.push({ type: "withdrawn", requestId })
        settled(outcome)
      },
    }
    this.pending.set(requestId, waiting)
    follower?.push(approval)
  }

  /** The client's answer; NOT_FOUND once nothing waits for it from this client. */
  answer(answer: ApprovalAnswer, owner: string): void {
    const waiting = this.pending.get(answer.requestId)
    if (!waiting || waiting.follower?.owner !== owner) throw new DomainError("NOT_FOUND")
    waiting.settle(answer.approved ? "confirmed" : "declined")
  }

  /** Whether a request waits that `terminalId` made or is the target of. */
  involves(terminalId: string): boolean {
    for (const waiting of this.pending.values())
      if (waiting.from === terminalId || waiting.terminalId === terminalId) return true
    return false
  }

  /** Takes back the requests that name `terminalId`, as the asker or the target, as it closes. */
  withdraw(terminalId: string): void {
    this.allowed = this.allowed.filter(
      (each) => each.from !== terminalId && each.terminalId !== terminalId,
    )
    for (const waiting of this.pending.values())
      if (waiting.from === terminalId || waiting.terminalId === terminalId)
        waiting.settle("withdrawn")
  }

  /** Ends the owner's streams; what they still wait for is settled as `gone`. */
  release(owner: string): void {
    this.followers.release(owner)
    this.abandon(owner)
  }

  /** Ends every stream, as the runner shuts down. */
  finish(): void {
    this.followers.finish()
    for (const waiting of this.pending.values()) waiting.settle("gone")
  }

  /** The first client to follow gets the requests made while none did. */
  private arrived(follower: Follower<Approval>): void {
    for (const waiting of this.pending.values())
      if (waiting.follower === undefined) {
        waiting.follower = follower
        follower.push(waiting.approval)
      }
  }

  /** Asks sent to `owner`, unless it still follows on another stream. */
  private abandon(owner: string): void {
    if (this.followers.follows(owner)) return
    const next = this.followers.newest()
    for (const waiting of this.pending.values())
      if (waiting.follower?.owner !== owner) continue
      // One kept for a window goes to the next client, or waits again for one.
      else if (waiting.kept) {
        waiting.follower = next
        next?.push(waiting.approval)
      } else waiting.settle("gone")
  }
}
