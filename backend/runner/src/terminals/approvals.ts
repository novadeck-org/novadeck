import { randomUUID } from "node:crypto"

import type { AgentName, Approval, ApprovalAction, ApprovalAnswer } from "@novadeck/protocol"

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

  constructor(private readonly windows: () => ClientWindows | undefined = () => undefined) {}

  /** Requests waiting for the person, by id, with the client each went to, if any yet. */
  private readonly pending = new Map<
    string,
    {
      /** The client it went to; none while it waits for one to follow. */
      follower: Follower<Approval> | undefined
      /** Made while no client followed: kept for the next one if its client goes unanswered. */
      readonly kept: boolean
      readonly approval: Approval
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

  /** Why no request can be made for `terminalId` now, as one waits for it; undefined when one can. */
  refusal(terminalId: string): "waiting" | undefined {
    if ([...this.pending.values()].some((waiting) => waiting.terminalId === terminalId))
      return "waiting"
    return undefined
  }

  /**
   * Sends the client that shows the asking terminal's project, else the one used last, else the
   * newest, the request for `from` to do `action` to `terminalId`, in `sessionId`, or keeps it
   * for the first client to follow; `settled` hears how it went, once. Call `refusal` first:
   * with one already waiting for `terminalId`, nothing is sent and `settled` hears `gone`.
   */
  request(
    item: {
      readonly from: string
      readonly terminalId: string
      readonly sessionId: string
      readonly action: ApprovalAction
    },
    settled: (outcome: ApprovalOutcome) => void,
  ): void {
    if (this.refusal(item.terminalId)) return settled("gone")
    const follower = this.followers.newest(this.windows()?.choosing(item.sessionId))
    const requestId = randomUUID()
    const approval: Approval = { type: "request", requestId, ...item }
    const waiting = {
      follower,
      kept: follower === undefined,
      approval,
      from: item.from,
      terminalId: item.terminalId,
      settle: (outcome: ApprovalOutcome) => {
        this.pending.delete(requestId)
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
