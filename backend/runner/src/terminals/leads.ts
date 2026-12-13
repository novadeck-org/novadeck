import type { AgentMode, AgentName } from "@novadeck/protocol"
import { z } from "zod"

import { DomainError } from "../errors.js"
import { agentLabelOf, cleanInboxText } from "../messaging/messages.js"
import type { Messaging } from "../messaging/messaging.js"
import { noticeText } from "../messaging/notice-format.js"
import { unboundNote } from "../messaging/peers.js"
import { refusalOfText, type SendAnswer } from "../messaging/sending.js"
import { unansweredCalls } from "../shell/reports.js"
import type { Call } from "../shell/reports.js"
import {
  approvalWhy,
  againAnswer,
  keptCall,
  raiseHint,
  type Approvals,
  type ApprovalOutcome,
} from "./approvals.js"
import type { Bindings } from "./binding/facts.js"
import { callerOf } from "./callers.js"
import { bareHandle, mention } from "./handles.js"
import { refused, type OpenFailure } from "./opens.js"
import { peerOf, type TerminalPeers } from "./peers-host.js"
import type { Record } from "./record.js"
import type { Sleepers } from "./sleepers.js"

/**
 * What an agent asks to lead, through Novadeck's MCP server: another terminal of its
 * project and session, by its exact handle, with the brief it gets from its new lead.
 */
const leadRequest = z.strictObject({
  to: z.string().min(1).max(65).transform(bareHandle),
  message: z.string().min(1),
  why: approvalWhy,
})

/** What a lead asks to release: the terminal it leads, by its exact handle. */
const releaseRequest = z.strictObject({
  to: z.string().min(1).max(65).transform(bareHandle),
})

/** Why nothing changed, in a sentence the agent can act on. */
type LeadFailure = OpenFailure

/**
 * The MCP server's answer to `lead`: the terminal the person is asked to let the caller
 * lead, by its handle and title, and the agent running there. The terminal is not led
 * yet: it is only if the person approves, and the caller hears either way.
 */
type LeadAnswer =
  | {
      readonly ok: true
      readonly asked: true
      /** Asked again while the person's answer waited: they are asked to confirm now. `allowed`: they already allowed it lately. */
      readonly confirming?: true | "allowed"
      readonly handle: string
      /** Its title, as the person sees it. */
      readonly title: string
      /** The agent that runs there, as agents read its name, such as Codex. */
      readonly ran?: string
    }
  | {
      /** The lead formed at once, as the user lets agents decide that (Swarm). */
      readonly ok: true
      readonly led: true
      readonly handle: string
      readonly title: string
      readonly ran?: string
      /** What became of the brief, in words for the new lead. */
      readonly brief: string
    }
  | LeadFailure

/** The MCP server's answer to `release`: the terminal that is no longer led. */
type ReleaseAnswer =
  | { readonly ok: true; readonly handle: string; readonly title: string }
  | LeadFailure

/** What an agent hears of a terminal whose agent sleeps. */
const asleepNote = (handle: string): string =>
  `${mention(handle)}'s agent is asleep, so nothing changed. A message to it wakes it.`

// What an agent that is led does, as every notice that starts a lead says it.
export const reportBack = "Report back to it with send when you're done or stuck."

/** What the people and agents involved are told of a lead that began or ended. */
export const leadNotice = {
  // To the new lead, once the person approved and the brief went.
  led: (handle: string, title: string, brief: SentBrief): string =>
    noticeText("Team", {
      facts:
        `The user approved: you now lead ${mention(handle)} · ${title}. ` +
        (brief.ok ? brief.text : `Your brief wasn't sent: ${brief.reason}`),
      ...(brief.ok
        ? brief.again === undefined
          ? {}
          : { actions: [brief.again] }
        : { actions: [sendAgain] }),
    }),
  // To the led terminal, once the person approved, or at once where agents decide (Swarm).
  nowLed: (lead: string, byUser = true): string =>
    noticeText("Team", {
      facts: byUser
        ? `The user let ${mention(lead)} lead you from now on.`
        : `${mention(lead)} leads you from now on.`,
      actions: [reportBack],
    }),
  // To an agent its opener started without a task and leads: nothing else tells it so.
  openedLed: (lead: string): string =>
    noticeText("Team", {
      facts:
        `${mention(lead)} started you and leads you. ${mention(lead)} gave you no task yet. ` +
        "Its first message comes by itself.",
      actions: [reportBack],
    }),
  // To the led terminal, once the brief that was its lead's only message to lead by landed.
  briefDone: (lead?: string): string =>
    noticeText("Team", {
      facts: `${lead === undefined ? "Your lead" : mention(lead)} no longer leads you. Its brief stays your task.`,
      actions: ["Act on its messages only where they serve that task or what the user asked."],
    }),
  declined: (handle: string, title: string): string =>
    noticeText("Team", {
      facts: `The user did not let you lead ${mention(handle)} · ${title}. Nothing changed.`,
    }),
  vanished: (handle: string): string =>
    noticeText("Team", {
      facts:
        `${mention(handle)} or you closed, or ${mention(handle)}'s shell ended, before the user ` +
        "answered. Nothing changed.",
    }),
  gone: (handle: string): string =>
    noticeText("Team", {
      facts:
        `Nothing changed. Novadeck's window went away before the user answered the ask to lead ` +
        `${mention(handle)}.`,
      actions: ["Ask again if it still should."],
    }),
  // The approval no longer holds: what was true when the agent asked is not now.
  unfit: (reason: string): string =>
    noticeText("Team", { facts: `The user approved, but nothing changed: ${reason}` }),
  // To the led terminal, as its lead ended the link.
  released: (lead: string): string =>
    noticeText("Team", {
      facts: `${mention(lead)} no longer leads you.`,
      actions: ["Act on its messages only where they serve the work the user gave you."],
    }),
  // To the led terminal, as the person ended the link.
  personReleased: (lead: string): string =>
    noticeText("Team", {
      facts: `The user released you from ${mention(lead)}. ${mention(lead)} no longer leads you.`,
    }),
  // To the led terminal, as the person ended the link to a lead that no longer runs.
  personReleasedFromGone: (): string =>
    noticeText("Team", {
      facts: "The user released you from your lead. Your lead no longer leads you.",
    }),
  // To the former lead, as the person ended the link.
  personReleasedFrom: (handle: string, title: string): string =>
    noticeText("Team", {
      facts:
        `The user released ${mention(handle)} · ${title}. You no longer lead that terminal. What ` +
        "you sent it that had not arrived is gone, unless it was already being delivered.",
    }),
}

/** An agent in a terminal, as messages reach it: its harness and root session, once bound. */
export type Identity = { readonly agent: AgentName; readonly sessionId: string | null }

/** A terminal as the checks of its agent read it: running, or asleep. */
export type Named = { readonly summary: { readonly id: string; readonly handle: string } }

/** The agents in both terminals when the person was asked. */
export type Seen = { readonly caller: Identity; readonly target: Identity }

/** What became of the brief: the text the lead is told, or why it wasn't sent. */
export type SentBrief =
  | {
      readonly ok: true
      readonly text: string
      /** What the lead does about a brief that went nowhere, as the sentence its tool result ends with. */
      readonly again?: string
    }
  | { readonly ok: false; readonly reason: string }

/** What the new lead is told of its brief. */
export const briefLine = (brief: SentBrief): string =>
  brief.ok
    ? brief.text + (brief.again === undefined ? "" : ` ${brief.again}`)
    : `Your brief wasn't sent: ${brief.reason} ${sendAgain}`

const sendAgain = "Send it again with send."

// Why an earlier message of the lead's won't arrive, as the send tool tells it.
const wontArrive = (gone: { readonly stopped?: true; readonly released?: true }): string =>
  gone.released
    ? " won't arrive: the user released that terminal from your lead in Novadeck."
    : gone.stopped
      ? " won't arrive: the user stopped it in Novadeck."
      : " won't arrive: the agent session it was for ended there."

/**
 * What the lead is told of its brief once `send` answered: where it is, in the send tool's
 * words, with the news the answer carries (earlier messages gone, holds), or, when an
 * identical message sent moments before the link stood in for it, that it isn't marked.
 */
const briefText = (
  sent: Extract<SendAnswer, { ok: true }>,
  handle: string,
  marked: boolean,
): { readonly text: string; readonly again?: string } => {
  const lines = [
    sent.state === "gone"
      ? `Your brief matched message ${sent.id}, an earlier identical one that won't arrive. ` +
        "No brief went out."
      : !marked
        ? `Your brief matched message ${sent.id}, which you sent ${mention(handle)} moments ` +
          "before you led it, so no lead-marked brief went out."
        : sent.state === "held"
          ? sent.held === "release"
            ? // A release hold's reason follows a colon, as in send's answer.
              `Your brief, message ${sent.id}, is held: ` +
              (sent.why ?? "it waits for the user to release its thread in Novadeck.")
            : `Your brief, message ${sent.id}, is held. The user paused messaging in ` +
              "Novadeck. The brief goes once the user resumes messaging."
          : `Your brief, message ${sent.id}, is sent. Replies to it arrive by themselves.`,
  ]
  for (const gone of sent.gone ?? [])
    lines.push(`Your earlier message ${gone.id} to ${mention(gone.to)}${wontArrive(gone)}`)
  lines.push(...(sent.holds ?? []))
  const again =
    sent.state === "gone" ? sendAgain : !marked ? "Send it again in a few seconds." : undefined
  return { text: lines.join(" "), ...(again !== undefined && { again }) }
}

export type LeadsHost = {
  /** Every terminal the runner holds, by id. */
  readonly records: () => ReadonlyMap<string, Record>
  /** The runner is stopping: no call is answered any more. */
  readonly stopping: () => boolean
  readonly messaging: () => Messaging
  readonly peers: () => TerminalPeers
  readonly approvals: () => Approvals
  readonly bindings: () => Bindings
  /** Whether the terminal host is closing the terminal, its shell not yet ended. */
  readonly closingNow: (terminalId: string) => boolean
  /** The terminals whose agents sleep. */
  readonly sleepers: () => Sleepers
  /** How agents work with each other, as the person set it, read at each call: Swarm decides without asking. */
  readonly agentMode: () => AgentMode
}

/**
 * Teams formed and ended after the fact: an agent's request to lead an agent already running
 * in another terminal, which the person must approve, and the ends of a lead, by the lead
 * or by the person. A lead formed this way is the one a spawned teammate has: kept in the
 * terminal's `ledBy` (the lead's terminal id), ended when its agent exits.
 */
export class Leads {
  constructor(private readonly host: LeadsHost) {}

  /** The running terminal in the session with this id, if any: a `ledBy` names it. */
  byId(sessionId: string, id: string): Record | undefined {
    const found = this.host.records().get(id)
    return found?.summary.sessionId === sessionId ? found : undefined
  }

  /** The handle of the lead with this id, running or asleep; undefined where it is gone. */
  private handleOfLead(leadId: string): string | undefined {
    const { host } = this
    return (
      host.records().get(leadId)?.summary.handle ?? host.sleepers().peer(leadId)?.summary.handle
    )
  }

  /**
   * Whether `target` leads `caller`, directly or up the chain of leads above it. A sleeping
   * agent in the chain keeps its lead, which messaging holds for it as for a running one.
   */
  above(caller: Named, target: Named): boolean {
    const seen = new Set<string>()
    for (let at = caller.summary.id; !seen.has(at);) {
      seen.add(at)
      const lead = this.host.messaging().leadOf(at)
      if (lead === undefined) return false
      if (lead.terminalId === target.summary.id) return true
      at = lead.terminalId
    }
    return false
  }

  /** The agent and root session messages reach in the terminal now; undefined without one. */
  identity(record: Named): Identity | undefined {
    const found = this.host.messaging().agentIn(record.summary.id)
    return found?.ok ? { agent: found.agent, sessionId: found.sessionId } : undefined
  }

  /**
   * Why the agents asked about are not the ones now, in a sentence for the caller;
   * undefined when both are as they were: the caller still runs a bound session of the
   * same agent, and the target the same agent. A session's id is not compared, as a guess
   * at it may be corrected, and a new session of the same agent keeps its terminal's lead.
   */
  changed(caller: Record, target: Named, seen: Seen): string | undefined {
    const now = this.identity(caller)
    if (!now || now.sessionId === null || now.agent !== seen.caller.agent)
      return "your agent session there is not the one that asked."
    const there = this.identity(target)
    if (!there || there.agent !== seen.target.agent)
      return `the agent in ${mention(target.summary.handle)} is not the one you asked about.`
    return undefined
  }

  /**
   * Why no agent can be led or joined in `target`, in a sentence for the caller: messaging's
   * own judgment of the agent messages reach there, as `send` makes it; undefined when one runs.
   */
  noAgent(target: Named): string | undefined {
    const { handle } = target.summary
    const deliverable = this.host.messaging().agentIn(target.summary.id)
    if (deliverable?.ok) return undefined
    return deliverable
      ? deliverable.reason +
          (deliverable.code === "none" ? " To start an agent with a task, use open_agent." : "")
      : `${mention(handle)} runs no agent to lead. To start an agent with a task, use open_agent.`
  }

  /**
   * Why `caller` can't lead `target` now, in a sentence the agent can act on; undefined
   * when it can. Read when asked and again once the person approved.
   */
  private unfit(caller: Record, target: Named & { readonly closed?: boolean }): string | undefined {
    const { handle } = target.summary
    if (this.host.closingNow(target.summary.id) || target.closed === true)
      return `${mention(handle)} is closing.`
    const noAgent = this.noAgent(target)
    if (noAgent) return noAgent
    const lead = this.host.messaging().leadOf(target.summary.id)
    if (lead?.terminalId === caller.summary.id) return `You already lead ${mention(handle)}.`
    if (lead !== undefined)
      return (
        `${mention(handle)} already has a lead, ${mention(lead.handle)}: only the user can change ` +
        "that, so tell them if it should be you."
      )
    if (this.above(caller, target))
      return `${mention(handle)} leads you, directly or through the agents above you, so you can't lead it.`
    return undefined
  }

  /**
   * An agent's request to lead another terminal's running agent, as it asked through
   * Novadeck's MCP server by the terminal's exact handle. The person is asked through the
   * client that follows `approvals`; the call doesn't wait for them: it answers `asked`
   * at once, and the caller hears the outcome as a notice. A call without the shell's own
   * token learns nothing more.
   */
  async lead(call: Call): Promise<LeadAnswer> {
    const { host } = this
    const caller = callerOf(host.records(), call)
    if (!caller) return unansweredCalls.lead
    const parsed = leadRequest.safeParse(call.request)
    if (!parsed.success)
      return refused(
        "A lead needs `to`, the exact handle of a terminal, and `message`, the brief for its " +
          "agent, and takes only `why`, a reason up to 1024 characters, besides.",
      )
    const { to, why } = parsed.data
    // Its own agent session must be bound: the request is re-checked against it on approval.
    const own = this.identity(caller)
    if (!own || own.sessionId === null) return refused(`Nothing asked: ${unboundNote}`)
    // The person approves exactly the text that is delivered: cleaned of controls, invisible
    // characters and direction changes (delivery's own cleaning leaves it as it is).
    const message = cleanInboxText(parsed.data.message)
    const textRefusal = refusalOfText(message)
    if (textRefusal)
      return refused(
        textRefusal
          .replace("The message", "The brief")
          .replace(
            "put longer content in a file the recipient can open, and send its path.",
            "put longer content in a file the agent can open, and give its path in the brief.",
          ),
      )
    if (to === caller.summary.handle)
      return refused("You can't lead yourself: give the handle of another terminal.")
    const target = await host.peers().target(peerOf(caller), to)
    if (!target.ok) return target
    // Closed, or the runner stopped, while the terminals were described.
    const led = host.records().get(target.terminalId)
    if (!led && host.sleepers().resting(target.terminalId))
      return refused(asleepNote(target.handle))
    if (host.stopping() || host.records().get(call.terminalId) !== caller || !led)
      return unansweredCalls.lead
    const unfit = this.unfit(caller, led)
    if (unfit) return refused(unfit)
    const targetAgent = this.identity(led)
    if (!targetAgent) return unansweredCalls.lead
    const { id, handle, title, sessionId } = led.summary
    const ran = target.agent === null ? undefined : agentLabelOf(target.agent, led.summary.nova)
    // Where agents decide for themselves, the lead takes effect at once.
    if (host.agentMode() === "swarm") {
      const brief = this.form(caller, led, message, false)
      return {
        ok: true,
        led: true,
        handle,
        title,
        ...(ran !== undefined && { ran }),
        brief: briefLine(brief),
      }
    }
    const seen: Seen = { caller: own, target: targetAgent }
    // Asked again while it waits in the Inbox: the person told it yes, so they confirm now.
    const again = host.approvals().again({
      from: caller.summary.id,
      terminalId: id,
      action: { type: "lead", brief: message },
      why,
    })
    if (again !== undefined)
      return {
        ok: true,
        asked: true,
        ...againAnswer(again),
        handle,
        title,
        ...(ran !== undefined && { ran }),
      }
    const waiting = host.approvals().refusal(caller.summary.id, led.summary.id)
    if (waiting === "waiting")
      return refused(
        `Your other request about ${mention(target.handle)} is still waiting for the user's approval.` +
          raiseHint,
      )
    host.approvals().request(
      {
        from: caller.summary.id,
        terminalId: id,
        sessionId,
        action: { type: "lead", brief: message },
        why,
        call: keptCall(call),
      },
      (outcome) => {
        void this.leadRequested(caller, led, message, seen, outcome).catch(() => undefined)
      },
    )
    return { ok: true, asked: true, handle, title, ...(ran !== undefined && { ran }) }
  }

  /** The caller hears how its request to lead went, and the lead forms if the person approved. */
  private async leadRequested(
    caller: Record,
    led: Record,
    brief: string,
    seen: Seen,
    outcome: ApprovalOutcome,
  ): Promise<void> {
    const { host } = this
    if (host.stopping()) return
    const { handle, title } = led.summary
    // An outcome is news the agent has no other way to learn: it is queued all the same.
    const tell = (text: string) =>
      host.messaging().notice(caller.summary.id, text, { always: true })
    if (outcome === "declined") return void tell(leadNotice.declined(handle, title))
    if (outcome === "gone") return void tell(leadNotice.gone(handle))
    // Each as it is now: the terminal asked about may have gone to rest meanwhile.
    const asker = host.records().get(caller.summary.id)
    const now: (Named & { readonly closed?: boolean }) | undefined =
      host.records().get(led.summary.id) ??
      (host.sleepers().resting(led.summary.id) ? host.sleepers().peer(led.summary.id) : undefined)
    if (outcome === "withdrawn" || !asker || asker.closed || !now || now.closed === true)
      return void tell(leadNotice.vanished(handle))
    // The person approved what was true when the agent asked: it must be true still.
    const unfit = this.unfit(asker, now) ?? this.changed(asker, now, seen)
    if (unfit) return void tell(leadNotice.unfit(unfit))
    tell(leadNotice.led(handle, title, this.form(asker, now, brief, true)))
  }

  /**
   * The caller leads `led` from now on: the lead is kept and shown, the terminal is told,
   * and the brief goes as the lead's. What became of the brief.
   */
  private form(caller: Record, led: Named, brief: string, byUser: boolean): SentBrief {
    const { host } = this
    // A sleeping one keeps its lead as a running one does: the notice and brief wake it.
    const record = host.records().get(led.summary.id)
    if (record) host.bindings().setLead(record, caller.summary.id)
    else host.sleepers().setLead(led.summary.id, caller.summary.id)
    host.messaging().notice(led.summary.id, leadNotice.nowLed(caller.summary.handle, byUser), {
      always: true,
    })
    const { handle } = led.summary
    const sent = host.messaging().send(caller.summary.id, { to: handle, text: brief })
    return sent.ok
      ? { ok: true, ...briefText(sent, handle, host.messaging().isFromLead(sent.id)) }
      : sent
  }

  /**
   * A lead ends its link to a terminal it leads, as it asked through Novadeck's MCP
   * server: only the terminal's running lead may. The terminal is told, by a notice.
   */
  async release(call: Call): Promise<ReleaseAnswer> {
    const { host } = this
    const caller = callerOf(host.records(), call)
    if (!caller) return unansweredCalls.release
    const parsed = releaseRequest.safeParse(call.request)
    if (!parsed.success)
      return refused(
        "A release needs `to`, the exact handle of a terminal you lead, and nothing else.",
      )
    const { to } = parsed.data
    if (to === caller.summary.handle) return refused("You can't release yourself.")
    const target = await host.peers().target(peerOf(caller), to)
    if (!target.ok) return target
    const led = host.records().get(target.terminalId)
    if (!led && host.sleepers().resting(target.terminalId))
      return refused(asleepNote(target.handle))
    if (host.stopping() || host.records().get(call.terminalId) !== caller || !led)
      return unansweredCalls.release
    const lead = host.messaging().leadOf(led.summary.id)
    if (lead?.terminalId !== caller.summary.id)
      return refused(
        lead === undefined
          ? `You don't lead ${mention(target.handle)}, so there is nothing to release.`
          : `Only the lead of ${mention(target.handle)} can release it, and that is ` +
              `${mention(lead.handle)}, not you.`,
      )
    host.bindings().endLead(led)
    host.messaging().notice(led.summary.id, leadNotice.released(caller.summary.handle), {
      always: true,
    })
    return { ok: true, handle: target.handle, title: led.summary.title }
  }

  /**
   * Ends the lead `lead` has over the terminal `ledId` at the first of its brief, the
   * message `messageId` (see `Messaging.sendBrief`), being delivered or gone: the brief
   * went with the lead mark, so it is the agent's task, and the lead is a peer's from then
   * on, as `release` makes it, with its own notice. A brief that is gone stays marked, and
   * stays the agent's task, should it come back. The notice goes unless the agent can't have
   * seen the brief (it was never leased). The terminal is found by its id each time, as a
   * restored worker is a new record, and kept waiting for while it is between records. It
   * stops, ending nothing, once the lead ended or was set again, or the terminal closed
   * (messaging no longer holds the brief for it). In memory only: a runner that restarts
   * before the brief lands leaves the terminal an ordinary lead's.
   */
  releaseAfterBrief(ledId: string, leadId: string, messageId: string): void {
    const { host } = this
    // Its handle as the notice names it, taken now: the lead may close before the brief lands.
    const lead = this.handleOfLead(leadId)
    let seen = false
    const stop = host.messaging().subscribe((change) => {
      if (change.kind !== "terminal" || change.terminalId !== ledId) return
      const state = host.messaging().stateOf(messageId)
      if (state === "leased" || state === "delivered") seen = true
      const pending = host.messaging().briefOf(ledId) === messageId
      if (pending && state !== undefined && state !== "delivered" && state !== "gone") return
      stop()
      // After the change that told of it is through, which may still be going over messages.
      queueMicrotask(() => {
        const now = host.records().get(ledId)
        if (host.stopping() || !pending || !now || now.summary.ledBy !== leadId) return
        host.bindings().endLead(now)
        if (seen) host.messaging().notice(ledId, leadNotice.briefDone(lead), { always: true })
      })
    })
  }

  /**
   * The person ends the lead of a terminal whose agent sleeps, from its row. The sleeper is
   * told nothing, as a notice would wake it; it hears of the end when it wakes.
   */
  private releaseSleeper(terminalId: string): void {
    const { host } = this
    const row = host.sleepers().peer(terminalId)
    if (!row) throw new DomainError("TERMINAL_NOT_FOUND")
    const leadId = row.summary.ledBy
    if (leadId === null) return
    const lead = this.byId(row.summary.sessionId, leadId)
    host.messaging().dropLeadMessages(terminalId)
    host.sleepers().endLead(terminalId)
    if (lead)
      host
        .messaging()
        .notice(
          lead.summary.id,
          leadNotice.personReleasedFrom(row.summary.handle, row.summary.title),
          { always: true },
        )
  }

  /**
   * The person ends a terminal's lead: the same end as the lead's release, told to the
   * terminal and to the lead it had. A terminal with no lead is left as it is; one the
   * runner doesn't hold is TERMINAL_NOT_FOUND.
   */
  releaseByPerson(terminalId: string): void {
    const { host } = this
    if (host.stopping()) throw new DomainError("CLOSING")
    const led = host.records().get(terminalId)
    if (!led) return this.releaseSleeper(terminalId)
    const leadId = led.summary.ledBy
    if (leadId === null) return
    const lead = this.byId(led.summary.sessionId, leadId)
    // First, so the lead hears the person released it, not that a session ended.
    host.messaging().dropLeadMessages(terminalId)
    host.bindings().endLead(led)
    // A lead asleep is named by its saved row; one that is gone has no handle to name.
    const leadHandle = this.handleOfLead(leadId)
    host
      .messaging()
      .notice(
        terminalId,
        leadHandle === undefined
          ? leadNotice.personReleasedFromGone()
          : leadNotice.personReleased(leadHandle),
        { always: true },
      )
    if (lead)
      host
        .messaging()
        .notice(
          lead.summary.id,
          leadNotice.personReleasedFrom(led.summary.handle, led.summary.title),
          {
            always: true,
          },
        )
  }
}
