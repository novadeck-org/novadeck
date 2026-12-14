import { randomUUID } from "node:crypto"

import type { AgentName, Approval, ApprovalAction, ApprovalAnswer } from "@novadeck/protocol"
import { z } from "zod"

import { DomainError } from "../errors.js"
import { logs } from "../log.js"
import { noticeText } from "../messaging/notice-format.js"
import type { CallType } from "../shell/reports.js"
import type { ClientWindows } from "./client-windows.js"
import { Followers, type Follower } from "./followers.js"
import { bareHandle, mention } from "./handles.js"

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
 * How soon after a request the same call again is the same ask, not the person's yes: two calls
 * made together, or a harness's retry. An agent the person told yes in its terminal takes longer
 * than this to call again, as its turn ends and theirs comes first.
 */
export const sameAskMs = 5_000

/** Whether the person approves an action for the agent running in its terminal, as it is. */
const needsAgent = (action: ApprovalAction): boolean =>
  action.type === "lead" || action.type === "join" || action.type === "hand"

/** What `again` found: see there. */
export type Again = "asked" | "raised" | "confirming" | "allowed"

/**
 * What a call that asks again adds to the agent's answer: `true` as the person is asked to
 * confirm now, `allowed` as they already allowed it, nothing for the same ask made twice.
 */
export const againAnswer = (again: Again): { readonly confirming?: true | "allowed" } =>
  again === "asked" ? {} : { confirming: again === "allowed" ? "allowed" : true }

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
 * of act, to the same worktree, with the same command, or the same agent with the same flags,
 * task, model and effort in the same folder, where it names one. A lead's brief or a join's introduction may be worded
 * again: the first stays, as the person read it.
 */
export const sameAction = (asked: ApprovalAction, next: ApprovalAction): boolean => {
  if (next.type === "run")
    return asked.type === "run" && asked.command === next.command && asked.cwd === next.cwd
  if (next.type === "take") return asked.type === "take" && asked.path === next.path
  if (next.type === "agent")
    return (
      asked.type === "agent" &&
      asked.agent === next.agent &&
      asked.cwd === next.cwd &&
      asked.resume === next.resume &&
      asked.message === next.message &&
      asked.model === next.model &&
      asked.effort === next.effort &&
      asked.args.join("\0") === next.args.join("\0")
    )
  return asked.type === next.type
}

/**
 * A request as the workspace keeps it while it waits, so it outlives a restart of the runner:
 * the request as the client was last sent it, and the call that asked, to make again once its
 * terminal is back.
 */
export type KeptApproval = {
  readonly requestId: string
  readonly from: string
  readonly terminalId: string
  readonly sessionId: string
  readonly action: ApprovalAction
  readonly why?: string | undefined
  readonly stage: ApprovalStage
  readonly at: number
  /** The agent's tool call, without its token, which a restart changes. */
  readonly call: KeptCall
}

/** An agent's tool call as a waiting request keeps it. */
export type KeptCall = {
  readonly type: CallType
  readonly request: { readonly [key: string]: unknown }
}

/** The agent's tool call, as a request keeps it: without its token. */
export const keptCall = (call: KeptCall): KeptCall => ({ type: call.type, request: call.request })

type ApprovalStage = NonNullable<(Approval & { readonly type: "request" })["stage"]>

/** Where waiting requests are kept across restarts; nothing outlives one without it. */
export type ApprovalRecords = {
  /** The requests kept, oldest first, but those whose asking terminal closed for good. */
  keptApprovals?(): readonly KeptApproval[]
  /** Keeps the request, or keeps it as it is now. */
  keepApproval?(approval: KeptApproval): void
  dropApproval?(requestId: string): void
}

/** How the runner asks again for what waited when it restarted. */
export type ApprovalReplays = {
  /**
   * The token of the asking terminal's record, once it is back with its agent's session known
   * and the terminal it asks about is settled (its agent, if one is expected, started): the
   * call can be made again then, and judges both as they are. Undefined until then.
   */
  readonly back: (kept: {
    readonly from: string
    readonly terminalId: string
  }) => string | undefined
  /** Makes the agent's tool call again, as the MCP server would, and gives its answer. */
  readonly call: (
    call: KeptCall & { readonly terminalId: string; readonly token: string },
  ) => Promise<unknown>
  /** Tells the agent in `terminalId`, as a notice it hears in any case. */
  readonly tell: (terminalId: string, text: string) => void
}

const log = logs.for("terminals")

/**
 * Writes to where requests are kept: one that fails is logged, and the request goes on in
 * memory, as it did before requests were kept.
 */
const stored = (write: () => void): void => {
  try {
    write()
  } catch (error) {
    log.warn("terminals.approval-unkept", "Novadeck could not keep an approval for a restart", {
      err: error,
    })
  }
}

/** How often requests that waited across a restart look for their terminals. */
const replayMs = 2_000

/** What a kept call asked for, for the agent: "close @fox", as its tool's arguments say. */
const askedFor = ({ type, request }: KeptCall): string => {
  const said = (key: string) => (typeof request[key] === "string" ? String(request[key]) : "")
  const to = mention(bareHandle(said("to")))
  switch (type) {
    case "open":
      return `run ${said("command")} in a new terminal`
    case "close":
      return `close ${to}`
    case "lead":
      return `lead ${to}`
    case "join":
      return `join the team of ${to}`
    case "leave":
      return "leave your team"
    case "handLead":
      return `hand your team to ${to}`
    case "takeWorktree":
      return `take the worktree ${said("path")}`
    default:
      return type
  }
}

/** What an agent is told of a request the runner couldn't bring back after a restart. */
export const replayNotice = {
  refused: (call: KeptCall, reason: string): string =>
    noticeText("Restart", {
      facts:
        `Novadeck restarted before the user answered your request to ${askedFor(call)}. ` +
        `Novadeck asked again, and it was refused: ${reason}`,
    }),
  done: (call: KeptCall): string =>
    noticeText("Restart", {
      facts:
        `Novadeck restarted before the user answered your request to ${askedFor(call)}. ` +
        "Novadeck asked again, and it no longer needs the user's approval, so it was done.",
    }),
}

/**
 * Agents' requests to close a terminal that runs an agent they don't lead or a program of its
 * own, to lead one, to join, leave or hand on a team, to take a worktree, or to open a terminal
 * that runs a command, on their way to a client that approves them with the person. Each goes
 * to the client that subscribed last and waits, with no time limit, for the person's answer,
 * until either terminal closes: a client that goes away hands it to the next. One asked while
 * no client follows (no window open, no browser on a server) waits for the first that follows,
 * and shows in its Inbox. One waits at most for each terminal.
 *
 * With `records`, each waiting request is kept, so it outlives a restart: once its asking
 * terminal is back, with its agent's session, the runner makes the agent's call again
 * (`replays`), which asks again under the same id, stage and time. One that can't be asked
 * again is told to the agent instead, so no request ends unheard.
 */
export class Approvals {
  /** Each client's stream, oldest first. */
  private readonly followers = new Followers<Approval>()

  /**
   * `host` reads, as each request comes: the client windows, which pick the client a request
   * goes to, whether the agent in a terminal asks in the dialog at once (the tour's), not
   * the Inbox, and where waiting requests are kept.
   */
  constructor(
    private readonly host: () => {
      readonly clients?: ClientWindows | undefined
      readonly asksAtOnce?: (terminalId: string) => boolean
      readonly records?: ApprovalRecords | undefined
    } = () => ({}),
  ) {}

  /** Requests the person allowed lately, each until its agent asks again or `allowedMs` pass. */
  private allowed: {
    readonly from: string
    readonly terminalId: string
    readonly action: ApprovalAction
    readonly at: number
  }[] = []

  /**
   * Requests kept from before the runner's restart, by id, until their call is made again:
   * read once `replays` is given.
   */
  private readonly dormant = new Map<string, KeptApproval>()
  /** The kept request each asking terminal's call is being made again for. */
  private readonly replaying = new Map<string, KeptApproval>()
  private replays: ApprovalReplays | undefined
  private timer: NodeJS.Timeout | undefined
  /** The runner shuts down: what still waits stays kept for the next start. */
  private finished = false

  /** Requests waiting for the person, by id, with the client each went to, if any yet. */
  private readonly pending = new Map<
    string,
    {
      /** The client it went to; none while it waits for one to follow. */
      follower: Follower<Approval> | undefined
      /** As the client was last sent it: its stage rises from `ask` to `confirm`. */
      approval: Approval & { readonly type: "request" }
      readonly from: string
      readonly terminalId: string
      /** The call that asked, kept with it; none where nothing keeps it. */
      readonly call: KeptCall | undefined
      /** When this runner made it: a request brought back after a restart keeps its `at`. */
      readonly madeAt: number
      readonly settle: (outcome: ApprovalOutcome) => void
    }
  >()

  /**
   * The requests sent to `owner`'s client, until `signal` aborts, the owner is released, or the
   * runner shuts down. Those still waiting once it ends go to the next client.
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
   * Starts bringing back the requests kept from before a restart: each is asked again through
   * `replays` once its asking terminal is back.
   */
  replayWith(replays: ApprovalReplays): void {
    if (this.replays || this.finished) return
    this.replays = replays
    stored(() => {
      for (const kept of this.host().records?.keptApprovals?.() ?? [])
        this.dormant.set(kept.requestId, kept)
    })
    if (this.dormant.size === 0) return
    this.timer = setInterval(() => void this.replay().catch(() => undefined), replayMs)
    this.timer.unref()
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
   * first one. One asked less than `sameAskMs` ago is the same ask made twice, not the person's
   * yes: `asked`, and nothing changes. One the person allowed within `allowedMs` answers
   * `allowed`, once: they also told the agent yes, and it goes ahead already. Call it before
   * `refusal`, which this request would otherwise meet.
   */
  again(item: {
    readonly from: string
    readonly terminalId: string
    readonly action: ApprovalAction
    readonly why?: string | undefined
  }): Again | undefined {
    const now = Date.now()
    for (const waiting of this.pending.values()) {
      const { approval } = waiting
      if (
        approval.from !== item.from ||
        approval.terminalId !== item.terminalId ||
        !sameAction(approval.action, item.action)
      )
        continue
      if (approval.stage === "confirm") return "confirming"
      if (now - waiting.madeAt < sameAskMs) return "asked"
      waiting.approval = {
        ...approval,
        stage: "confirm",
        ...(item.why !== undefined && { why: item.why }),
      }
      this.keep(waiting.approval, waiting.call)
      waiting.follower?.push(waiting.approval)
      return "raised"
    }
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
   * (`confirm`) from the start. With `call`, the agent's tool call, the request is kept so it
   * outlives a restart. Call `refusal` first: with one already waiting for `terminalId`, nothing
   * is sent and `settled` hears `gone`.
   */
  request(
    item: {
      readonly from: string
      readonly terminalId: string
      readonly sessionId: string
      readonly action: ApprovalAction
      readonly why?: string | undefined
      readonly call?: KeptCall | undefined
    },
    settled: (outcome: ApprovalOutcome) => void,
  ): void {
    if (this.refusal(item.from, item.terminalId)) return settled("gone")
    const follower = this.followers.newest(this.host().clients?.choosing(item.sessionId))
    // The call made again after a restart asks as the request it brings back did.
    const replayed = this.replaying.get(item.from)
    const before =
      replayed &&
      replayed.terminalId === item.terminalId &&
      sameAction(replayed.action, item.action)
        ? replayed
        : undefined
    if (before) this.replaying.delete(item.from)
    // Asked anew by the agent itself: what it asked before a restart is behind it.
    else
      for (const kept of this.dormant.values())
        if (kept.from === item.from && kept.terminalId === item.terminalId) this.forget(kept)
    const requestId = before?.requestId ?? randomUUID()
    const madeAt = Date.now()
    const { why, call, ...rest } = item
    const approval: Approval & { readonly type: "request" } = {
      type: "request",
      requestId,
      ...rest,
      stage: before?.stage ?? (this.host().asksAtOnce?.(item.from) ? "confirm" : "ask"),
      ...(why !== undefined && { why }),
      at: before?.at ?? madeAt,
    }
    const waiting = {
      follower,
      approval,
      madeAt,
      from: item.from,
      terminalId: item.terminalId,
      call,
      settle: (outcome: ApprovalOutcome) => {
        this.pending.delete(requestId)
        // Settled as the runner stops, it waits on for the next start.
        if (!this.finished) stored(() => this.host().records?.dropApproval?.(requestId))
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
    this.keep(approval, call)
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
    return this.asks(terminalId)
  }

  /**
   * Whether a request waits that keeps `terminalId`'s agent up: one it made, or made before a
   * restart and is to be asked again, as its agent hears the answer; or one to lead it, join its
   * team or hand it a team, which the person approves for the agent running there. One to close
   * it, or take its worktree, lets it rest: that is done to a sleeper too.
   */
  asks(terminalId: string): boolean {
    const holds = (
      each: { readonly from: string; readonly terminalId: string },
      action: ApprovalAction,
    ) => each.from === terminalId || (each.terminalId === terminalId && needsAgent(action))
    for (const waiting of this.pending.values())
      if (holds(waiting, waiting.approval.action)) return true
    for (const kept of [...this.dormant.values(), ...this.replaying.values()])
      if (holds(kept, kept.action)) return true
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
    for (const kept of this.dormant.values())
      if (kept.from === terminalId || kept.terminalId === terminalId) this.forget(kept)
  }

  /**
   * Takes back the requests `terminalId` made, as its agent ends and the terminal rests: none
   * would wake it to hear the answer. Those that name it stay, as a sleeper can still be closed,
   * led or have its worktree taken. Nothing changes as the runner stops, which ends every agent:
   * what waits then is kept for the next start.
   */
  withdrawAsker(terminalId: string): void {
    if (this.finished) return
    this.allowed = this.allowed.filter((each) => each.from !== terminalId)
    for (const waiting of this.pending.values())
      if (waiting.from === terminalId) waiting.settle("withdrawn")
    for (const kept of this.dormant.values()) if (kept.from === terminalId) this.forget(kept)
  }

  /** Ends the owner's streams; what they still wait for goes to the next client. */
  release(owner: string): void {
    this.followers.release(owner)
    this.abandon(owner)
  }

  /**
   * Ends every stream, as the runner shuts down. What still waits is settled as `gone` here,
   * and stays kept, to be asked again on the next start.
   */
  finish(): void {
    this.finished = true
    clearInterval(this.timer)
    this.followers.finish()
    for (const waiting of this.pending.values()) waiting.settle("gone")
  }

  /** Keeps a request that has its call, as it is now. */
  private keep(approval: Approval & { readonly type: "request" }, call: KeptCall | undefined) {
    if (!call || this.finished) return
    const records = this.host().records
    stored(() =>
      records?.keepApproval?.({
        requestId: approval.requestId,
        from: approval.from,
        terminalId: approval.terminalId,
        sessionId: approval.sessionId,
        action: approval.action,
        ...(approval.why !== undefined && { why: approval.why }),
        stage: approval.stage ?? "confirm",
        at: approval.at ?? Date.now(),
        call,
      }),
    )
  }

  /** Lets a request kept from before a restart go, unasked. */
  private forget(kept: KeptApproval): void {
    this.dormant.delete(kept.requestId)
    stored(() => this.host().records?.dropApproval?.(kept.requestId))
  }

  /** Asks again for each kept request whose asking terminal is back, one at a time for each. */
  private async replay(): Promise<void> {
    const replays = this.replays
    if (!replays) return
    for (const kept of this.dormant.values()) {
      if (this.finished) return
      if (!this.dormant.has(kept.requestId) || this.replaying.has(kept.from)) continue
      // The agent asked again itself, as a new request.
      if (this.refusal(kept.from, kept.terminalId)) {
        this.forget(kept)
        continue
      }
      const token = replays.back(kept)
      if (token === undefined) continue
      this.dormant.delete(kept.requestId)
      this.replaying.set(kept.from, kept)
      // eslint-disable-next-line no-await-in-loop -- One asker's calls in turn, as it made them.
      const answer = await replays
        .call({ ...kept.call, terminalId: kept.from, token })
        .catch(() => undefined)
      if (this.replaying.get(kept.from) === kept) this.replaying.delete(kept.from)
      if (this.finished || this.pending.has(kept.requestId)) continue
      stored(() => this.host().records?.dropApproval?.(kept.requestId))
      const said = answer as
        | { readonly ok?: unknown; readonly reason?: unknown; readonly asked?: unknown }
        | undefined
      // Asked anew, under an id of its own: its answer comes as any request's does.
      if (said?.ok === true && said.asked === true) continue
      replays.tell(
        kept.from,
        said?.ok === true
          ? replayNotice.done(kept.call)
          : replayNotice.refused(
              kept.call,
              typeof said?.reason === "string" ? said.reason : "Novadeck couldn't ask.",
            ),
      )
    }
    if (this.dormant.size === 0) clearInterval(this.timer)
  }

  /** The first client to follow gets the requests made while none did. */
  private arrived(follower: Follower<Approval>): void {
    for (const waiting of this.pending.values())
      if (waiting.follower === undefined) {
        waiting.follower = follower
        follower.push(waiting.approval)
      }
  }

  /** Asks sent to `owner`, unless it still follows on another stream: the next client gets them. */
  private abandon(owner: string): void {
    if (this.followers.follows(owner)) return
    const next = this.followers.newest()
    for (const waiting of this.pending.values())
      if (waiting.follower?.owner === owner) {
        waiting.follower = next
        next?.push(waiting.approval)
      }
  }
}
