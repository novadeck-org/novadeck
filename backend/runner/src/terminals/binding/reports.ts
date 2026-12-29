import { firedFacts } from "@novadeck/harness-core/decode"
import type { HarnessEvent, SessionObserved } from "@novadeck/harness-core/events"
import { silentFor } from "@novadeck/harness-core/harness"
import type { Report } from "@novadeck/harness-core/report"
import { fromNova } from "@novadeck/harness-nova/launcher"
import type { AgentName } from "@novadeck/protocol"
import { relayMs, shellInForeground, type ProcessTrees } from "@novadeck/terminal/pty"

import { boundSince, started as fresh } from "../../harnesses/activity.js"
import { observe, type Binding } from "../../harnesses/bindings.js"
import { askOf, harnesses, hookGated } from "../../harnesses/registry.js"
import { unreplied, withReplies } from "../../harnesses/replies.js"
import { followRoot, rootedIn, type Root, type RootChange } from "../../harnesses/roots.js"
import { transcriptWaitMs, typedPromptStart } from "../../harnesses/typed-prompts.js"
import { leaseMargin, type Answer } from "../../messaging/hook-answers.js"
import type { Inbox } from "../../messaging/inbox.js"
import { byteLength, maxDeliveryBytes, type Held } from "../../messaging/messages.js"
import type { Messaging } from "../../messaging/messaging.js"
import type { Person, Submission } from "../../messaging/withdrawals.js"
import type { GateCall } from "../../shell/hook.js"
import type { HookAnswer } from "../../shell/reports.js"
import type { Shipping } from "../../shipping/service.js"
import { sameToken } from "../callers.js"
import { promptIn } from "../commands.js"
import type { Companion } from "../companion.js"
import type { Murmur } from "../descriptions.js"
import { agentProcess } from "../ending.js"
import { failed } from "../failures.js"
import { tellInterrupted } from "../interrupted.js"
import {
  atTurnStart,
  fired,
  noticesAt,
  personPrompted as promptCounted,
  sessionBegan,
  barDigest,
  sessionResumed,
  worktreesDigests,
  worktreesDue,
} from "../nudges.js"
import { peerOf, type TerminalPeers } from "../peers-host.js"
import type { Record } from "../record.js"
import { sessionHeldElsewhere } from "../resumes.js"
import { alive, boundProgram } from "../sampling.js"
import { scheduleChange, trackSchedules } from "../schedules.js"
import { sentAt } from "../sent.js"
import { retold, toldOf } from "../told.js"
import type { Typing } from "../typing.js"
import { judgedFirst, personPrompted, workAfter } from "../work.js"
import { bannerSeen } from "./banners.js"
import type { Bindings } from "./facts.js"
import type { Shown } from "./shown.js"

// How much time a prompt's hook must have left for drift to be read, in milliseconds:
// a git branch and a plan's file, each with its own short timeout.
const driftReadMs = 1_500

/**
 * What a hook prints where Novadeck has nothing to say. Antigravity's PreToolUse is left to
 * its relay, which reads the tool: it says "ask" for a shell command and nothing for any other
 * (1.5.27 shows a dialog for the "ask" of `ask_question` and `invoke_subagent`, which it runs
 * unasked otherwise; probed 2026-12-10).
 */
const silentAnswer = (report: Report): HookAnswer => ({
  leaseId: null,
  stdout:
    report.agent === "agy" && report.event === "PreToolUse"
      ? null
      : silentFor(harnesses[report.agent].messaging, report.event),
})

/** The facts, without the sessions its harness keeps beside its root (`Harness.aside`). */
export const withoutAside = async (
  events: readonly HarnessEvent[],
  aside: ((event: SessionObserved) => Promise<boolean>) | undefined,
): Promise<readonly HarnessEvent[]> => {
  if (!aside || !events.some((event) => event.type === "session-observed")) return events
  const kept = await Promise.all(
    events.map(async (event) => event.type !== "session-observed" || !(await aside(event))),
  )
  return events.filter((_, at) => kept[at])
}

/** Notes the session of `binding` as one the terminal left for another of the same process. */
export const leftBehind = (record: Record, { agent, instance, sessionId }: Binding): void => {
  const { replaced } = record
  const same = replaced?.agent === agent && replaced.instance === instance
  record.replaced = {
    agent,
    instance,
    sessions: new Set([...(same ? replaced.sessions : []), sessionId]),
    at: Date.now(),
  }
}

/** Whether the terminal left a session for another since its shell's prompt last showed. */
const leftSince = ({ replaced, promptedAt }: Record): Record["replaced"] =>
  replaced && replaced.at > (promptedAt ?? 0) ? replaced : undefined

/**
 * Whether a report comes from another process than the one whose session the terminal left,
 * while the session that replaced it has yet to bind: that process still holds the terminal,
 * so what else reports there is nested in it, as an agent the left session's turn runs in its
 * shell. With a session bound, that one keeps others out itself (`observe`).
 */
const nested = (
  record: Record,
  report: { readonly agent: AgentName; readonly instance: string | null },
): boolean => {
  const left = leftSince(record)
  return (
    left !== undefined &&
    record.bound === null &&
    left.instance !== null &&
    (report.agent !== left.agent || report.instance !== left.instance) &&
    alive(left.instance)
  )
}

/**
 * The facts, a fresh start of another session than the bound one marked `root` where its
 * harness says it is one the person started in the same process (`Harness.freshRoot`).
 */
const withFreshRoot = (
  events: readonly HarnessEvent[],
  binding: Binding | undefined,
): Promise<readonly HarnessEvent[]> =>
  Promise.all(
    events.map(async (event) =>
      event.type === "session-observed" &&
      event.evidence === "startup" &&
      binding?.agent === event.agent &&
      binding.instance === event.instance &&
      binding.sessionId !== event.sessionId &&
      (await harnesses[event.agent].freshRoot?.(event)) === true
        ? { ...event, root: true }
        : event,
    ),
  )

/** Whether a terminal's own resume claims a session (`agent:session`), its binding not ended since. */
const claims = (record: Record | undefined, key: string): boolean =>
  record?.resumeClaim === key && !record.resumeEnded

/**
 * Whether a report's facts name a conversation another terminal's agent holds. Antigravity
 * 1.5.17's process, as it starts, resumes any conversation of its home that a process still
 * running one has left looking interrupted ("Resuming 1 conversation(s) interrupted by server
 * restart"), cancels that process's tool call in flight ("Tool execution was canceled"), and
 * runs the conversation itself: its hooks, in the new terminal, then name the other's
 * conversation, and would bind both terminals to it (probed 2026-11-25 on Linux,
 * e2e/agy-second-terminal.e2e.ts; the same on CI's Windows run).
 *
 * The conversation belongs to the terminal whose own resume claims it (`resumeClaim`, until
 * that resume's binding ends), even before its hooks bind it: after a runner restart every
 * terminal resumes at once, and another's process may name it first. Else to the terminal that
 * has it bound, or as its root, while the process bound to it lives: one that crashed with
 * nothing to tell the runner leaves its binding, which mustn't keep the person's own resume of
 * that conversation elsewhere from binding.
 */
export const namesHeldConversation = (
  records: ReadonlyMap<string, Record>,
  terminalId: string,
  events: readonly HarnessEvent[],
  live: (pid: string) => boolean = alive,
): boolean => {
  const own = records.get(terminalId)
  return events.some(({ agent, sessionId }) => {
    const key = `${agent}:${sessionId}`
    if (claims(own, key)) return false
    for (const other of records.values()) {
      if (other.summary.id === terminalId) continue
      if (claims(other, key)) return true
      const binding = other.bound?.binding
      const running = !other.hibernating && (!binding?.instance || live(binding.instance))
      if (!running) continue
      if (sessionHeldElsewhere([other], terminalId, agent, sessionId)) return true
      // One its process cleared away for another is its own still, as long as it runs.
      if (
        binding?.instance &&
        other.passed?.instance === binding.instance &&
        other.passed.sessions.has(key)
      )
        return true
    }
    return false
  })
}

export type ReportsHost = {
  /** Every terminal the runner holds, by id. */
  readonly records: () => ReadonlyMap<string, Record>
  readonly messaging: () => Messaging
  readonly inbox: () => Inbox
  readonly peers: () => TerminalPeers
  readonly murmur: () => Murmur | undefined
  readonly bindings: () => Bindings
  readonly shown: () => Shown
  readonly typing: () => Typing
  readonly companion: () => Companion
  /** Saves what restores the terminal, without its screen. */
  readonly save: (record: Record) => void
  /** Whether `agent` is connected; false without one, or when that cannot be told. */
  readonly connected: (agent: AgentName | undefined) => Promise<boolean>
  /** Windows' process trees, which tell whether a bound agent's pid was reused. */
  readonly trees: () => ProcessTrees
  /** The platform harnesses run their hooks on. */
  readonly platform: () => NodeJS.Platform
  /** The shipping gate, where the runner offers it. */
  readonly shipping: () => Shipping | undefined
  /** The agent worktrees wiring, read live at each turn's start; none where there are none. */
  readonly worktrees: () =>
    | {
        enabled: (terminalId?: string) => boolean
        ready: (startedAt: number | undefined, relists: boolean, terminalId?: string) => boolean
        /**
         * Whether a folder is in a git repository (`repositoryKnown`): a few stats, no git, kept
         * a few seconds; undefined where it can't be told. With `wait` false it never waits.
         */
        readonly inRepository?: (folder: string, wait: boolean) => Promise<boolean | undefined>
        readonly service: { readonly root: string }
      }
    | undefined
}

// The tools whose PreToolUse Codex's plugin registers for the person's questions.
const questionTools: ReadonlySet<string> = new Set([
  "request_user_input",
  "request_permissions",
  "request_user_input_async",
])

/**
 * The hooks' reports and asks of each terminal's agents, taken in the order they came: what
 * session each binds, the facts it applies, the root session it follows and what that root
 * worked on, and, for an ask, what its hook prints.
 */

/**
 * The release of each terminal's harness process as its reports named it (`processVersion`),
 * whether or not a session was bound: what a hook's answer reads while the binding names none,
 * as on a new session's first turn.
 */
const processVersions = new WeakMap<
  Record,
  { readonly agent: AgentName; readonly instance: string | null; readonly version: string }
>()

/** The release `report`'s own process named, if it has. */
export const processVersionOf = (
  record: Record,
  report: Pick<Report, "agent" | "instance">,
): string | null => {
  const known = processVersions.get(record)
  return known?.agent === report.agent && known.instance === report.instance ? known.version : null
}

export class Reports {
  /** Each terminal's agent reports and asks waiting their turn, in the order they came. */
  readonly queues = new Map<string, Promise<void>>()
  /** How many times each harness was disconnected, so a report that waited meanwhile is dropped. */
  readonly disconnections = new Map<AgentName, number>()

  constructor(readonly host: ReportsHost) {}

  /** The harness was disconnected: a report of it that waited meanwhile is dropped. */
  disconnected(agent: AgentName): void {
    this.disconnections.set(agent, (this.disconnections.get(agent) ?? 0) + 1)
  }

  /**
   * Runs a terminal's report or ask once its earlier ones are done, in the order they
   * came, as a report may wait for the platform to tell who holds the foreground; other
   * terminals' never hold it up. A failure gives `fallback`.
   */
  queue<T>(terminalId: string, work: () => Promise<T>, fallback: T): Promise<T> {
    const result = (this.queues.get(terminalId) ?? Promise.resolve())
      .then(work)
      .catch(failed.report(fallback))
    const tail = result.then(() => {})
    this.queues.set(terminalId, tail)
    void tail.then(() => {
      if (this.queues.get(terminalId) === tail) this.queues.delete(terminalId)
    })
    return result
  }

  /** What a hook prints with nothing from Novadeck. */
  silent(report: Report): HookAnswer {
    return silentAnswer(report)
  }

  queueReport(report: Report): void {
    void this.queue(report.terminalId, () => this.report(report), undefined)
  }

  /** A Stop or prompt-time hook's ask: its report, then what it prints (see `Messaging.ask`). */
  async queueAsk(report: Report, deadline: number, gate?: GateCall): Promise<HookAnswer> {
    const silent = silentAnswer(report)
    // A shell command the shipping gate reads, answered first: where it has an opinion that
    // is the hook's answer, and the report below is skipped.
    if (gate) {
      const record = this.host.records().get(report.terminalId)
      const shipping = this.host.shipping()
      if (record && !record.terminal.exiting && sameToken(record.token, report.token) && shipping) {
        // Raced against the hook's own deadline: an answer that comes later is no answer.
        const given = await shipping.answer(report.terminalId, report.agent, gate, deadline)
        if (given !== undefined) {
          // A hook-gated harness's plugin (opencode's, pi's) reports every shell call, and a
          // permitted one is answered with a lease that spends its permit: the call is still
          // reported, as when it had no answer.
          if (hookGated(report.agent) && report.event === "PreToolUse" && given.leaseId)
            this.queueReport(report)
          return given
        }
      }
      // An event that is only the gate's has no ask of its own: it reports as any hook does.
      if (!askOf(report.agent, report.event)) {
        this.queueReport(report)
        return silent
      }
    }
    return this.queue(report.terminalId, () => this.report(report, deadline), silent)
  }

  /**
   * A shell tool's PreToolUse once the shipping gate is off: a session started while it was on
   * still sends it, and nothing else registers it (Codex's registered ones are the three
   * questions), so it reports nothing, as it never did before the gate.
   */
  private ignored(report: Report): boolean {
    if (report.event !== "PreToolUse" || this.host.shipping()?.enabled()) return false
    if (report.agent === "claude") return true
    return report.agent === "codex" && !questionTools.has(String(report.payload.tool_name))
  }

  /**
   * A harness hook reported; its harness decodes it, and `observe` decides whether each
   * session it names is this terminal's own and the latest, and what it changes. A report
   * that names no session needs neither the foreground nor the harness's connection. An
   * ask, with its hook's `deadline`, then hears what its hook prints.
   */
  async report(report: Report, deadline?: number): Promise<HookAnswer> {
    const silent = silentAnswer(report)
    if (this.ignored(report)) return silent
    const record = this.host.records().get(report.terminalId)
    if (!record || record.terminal.exiting || !sameToken(record.token, report.token)) return silent
    const release = harnesses[report.agent].processVersion?.(report)
    if (release)
      processVersions.set(record, {
        agent: report.agent,
        instance: report.instance,
        version: release,
      })
    // Antigravity's mode, as its status line says it, so the shipping gate stays silent where it
    // runs every command unasked (and follows a Shift+Tab switch). Only the bound process's own:
    // a nested `agy -p` in the terminal names a mode of its own. Silence only ever leaves a
    // command to Antigravity's own dialog, never past it.
    if (
      report.agent === "agy" &&
      report.event === "StatusLine" &&
      (record.bound === null ||
        record.bound === undefined ||
        record.bound.binding.instance === report.instance)
    )
      this.host.shipping()?.statusLine(report.terminalId, report.payload, report.instance)
    // The bound session's transcript, where this report names it and nothing did before.
    const named = harnesses[report.agent].transcriptOf?.(report)
    if (named && record.bound?.binding.agent === report.agent)
      this.host.bindings().learnTranscript(record, named.sessionId, named.transcript)
    const scheduling = scheduleChange(report)
    if (scheduling) trackSchedules(record, scheduling)
    const decoded = await withFreshRoot(
      await withoutAside(
        firedFacts(harnesses[report.agent].decode(report), report),
        harnesses[report.agent].aside,
      ),
      record.bound?.binding,
    )
    // Antigravity's alone: the others never run a conversation another terminal has.
    if (
      report.agent === "agy" &&
      namesHeldConversation(this.host.records(), report.terminalId, decoded)
    )
      return silent
    // A turn's end its hook named no reply for reads the reply from the agent's
    // transcript; any other report goes on at once.
    const events =
      unreplied(decoded) < 0
        ? decoded
        : await withReplies(
            decoded,
            harnesses[report.agent].transcripts?.items,
            record.bound?.binding.agent === report.agent
              ? { sessionId: record.bound.binding.sessionId, transcript: record.transcript }
              : undefined,
          )
    // A queued message's hook that outlived the Stop that took the message back: no turn began.
    // Claude Code can leave that hook running. Pi awaits it before queueing, Antigravity
    // starts it only on a turn, and Codex and opencode keep the message in the session.
    if (
      report.agent === "claude" &&
      events.some((event) => event.type === "turn-started") &&
      (await this.host.typing().givenBack.late(report.terminalId, events))
    )
      return silent
    // Its prompt shows before any session of its binds, as Antigravity's status line says.
    const promptShown = harnesses[report.agent].shown?.(report)
    // Which of its screens the agent expected there says it is at, not a job of its shell. A
    // snapshot's hook may run after the next one's, so the newest says.
    const screen =
      report.agent === record.expecting
        ? harnesses[report.agent].startupScreen?.(report)
        : undefined
    if (screen && report.seq >= (record.startupScreen?.seq ?? 0))
      record.startupScreen = { screen, seq: report.seq }
    const shown = promptShown && firedFacts([promptShown], report)[0]
    if (events.length === 0 && !shown) return silent
    const child = record.terminal.pty
    const disconnections = this.disconnections.get(report.agent)
    const observes =
      shown !== undefined || events.some((event) => event.type === "session-observed")
    const [foreground, connected, reused] = observes
      ? await Promise.all([
          shellInForeground(child.pid),
          // Nova counts as connected whether or not the person's is.
          (report.agent === "pi" && fromNova(report.payload)) || this.host.connected(report.agent),
          this.reusedBinding(record, events, deadline),
        ])
      : [undefined, true, undefined]
    if (record.terminal.pty !== child || record.terminal.exiting) return silent
    // A disconnection while this waited forgot what the report would bring back.
    if (this.disconnections.get(report.agent) !== disconnections) return silent
    // The bound agent process may have exited without the shell showing a prompt, as in
    // tmux or a nested shell: its binding ended with it, and a later process may bind.
    let changed = false
    if (reused !== undefined && record.bound?.binding === reused) {
      record.left = reused
      this.host.bindings().endLead(record)
      this.host.bindings().endBinding(record)
    } else this.host.bindings().endExited(record)
    const facts = {
      promptedAt: record.promptedAt,
      shellInForeground: foreground,
      submitted: record.submitted,
      connected,
      busy:
        record.bound !== null &&
        (record.bound.activity.state === "working" || record.bound.activity.background !== null),
      platform: process.platform,
      worktreesRoot: this.host.worktrees()?.service.root,
    }
    // Its prompt shows, as the agent holding the terminal tells, as for a session it names;
    // one whose hooks its harness says don't run there can take no message.
    if (
      shown &&
      foreground !== true &&
      (process.platform !== "win32" || record.submitted) &&
      !nested(record, report)
    ) {
      const trust = await this.host
        .shown()
        .promptTrust(
          record,
          report.agent,
          undefined,
          report.agent === "pi" && fromNova(report.payload),
        )
      if (record.terminal.pty === child && shown.startedAt > (record.promptedAt ?? 0)) {
        if (trust === "counts") this.host.shown().showPrompt(record, shown)
        else if (trust === "untrusted")
          this.host.messaging().untrusted(record.summary.id, report.agent)
      }
    }
    if (events.length === 0) return silent
    const cwd = record.summary.cwd
    // Every fact applies before messaging sees the report: a turn's start clears the
    // requests waiting on the person, and `askedCleared` must reach messaging before that
    // turn's prompt does, so a draft typed while asked counts before the person's Enter
    // could take the prompt as theirs (pinned by the integration test "applies a draft
    // typed while asked before the prompt that clears the request").
    for (const event of events) {
      // The harness's prompt went to a screen of no session (opencode's `/new`): the session
      // it had bound ends, and the next one binds with its first prompt.
      if (event.type === "session-left") {
        if (this.host.bindings().endBinding(record, event.sessionId)) {
          changed = true
          // Its prompt shows, with no session bound: messages wait for the next one.
          this.host.shown().showPrompt(record, {
            type: "prompt-shown",
            agent: event.agent,
            instance: event.instance,
            startedAt: event.startedAt,
          })
        }
        continue
      }
      if (event.type !== "session-observed") {
        this.host.bindings().applyFact(record, this.timed(record, event))
        continue
      }
      if (this.late(record, event)) continue
      // The bound session's transcript, from a later report when the one that bound it
      // named none, as Antigravity's status line does.
      if (event.transcript !== undefined && record.bound?.binding.agent === event.agent)
        this.host.bindings().learnTranscript(record, event.sessionId, event.transcript)
      const next = observe(
        {
          sessions: record.agents,
          binding: record.bound?.binding ?? null,
          cwd: record.summary.cwd,
        },
        event,
        facts,
        this.host.inbox().firstReported(event.agent, event.sessionId),
      )
      if (!next) continue
      const before = record.bound
      record.agents = next.sessions
      // A newly bound session waits for its first prompt; one still bound keeps its activity.
      // What its hooks told from before it bound is past, but for one fired with the hook
      // that bound it (see `boundTogetherMs`). Whatever runs from here, as a lead ended
      // below, sees the new binding with its own activity.
      const same =
        before !== null &&
        next.binding !== null &&
        before.binding.agent === next.binding.agent &&
        before.binding.sessionId === next.binding.sessionId
      record.bound =
        next.binding === null
          ? null
          : before !== null && same
            ? { ...before, binding: next.binding }
            : {
                binding: next.binding,
                activity: fresh(
                  boundSince(event),
                  harnesses[next.binding.agent].wakes,
                  harnesses[next.binding.agent].records,
                ),
                telemetry: null,
              }
      if (next.binding !== null) {
        // What it starts in the terminal's scope from now is its own, to end with the terminal.
        record.terminal.pty.agentStarted(agentProcess(record))
        // A woken agent came up: the wake worked (see `Record.woken`).
        record.woken = undefined
        // After a suspended agent, a binding is that agent back from `fg`, or another the
        // person started at the prompt, which its lead never directed.
        if (record.suspended !== null && next.binding.instance !== record.suspended)
          this.host.bindings().endLead(record)
        // Another session than the one that ended, while its lead waits to end: started by
        // the person, whom that lead never directed. The same session resumed is no other,
        // and from then on its own later sessions (a `/clear`) are its agent's as ever.
        if (record.goneSession !== undefined) {
          if (next.binding.sessionId !== record.goneSession) this.host.bindings().endLead(record)
          record.goneSession = undefined
        }
        record.suspended = null
        boundProgram(record, next.binding.agent)
      }
      changed = true
      if (
        before?.binding.instance === next.binding?.instance &&
        before?.binding.agent === next.binding?.agent &&
        before &&
        !same
      )
        leftBehind(record, before.binding)
      if (!same) {
        // What the starting process drew, which stays with it for a later session of it.
        const drawn = next.binding && bannerSeen(record, next.binding.agent)
        this.host.bindings().follow(record, event)
        if (next.binding)
          void this.screenVersion(record, next.binding, drawn || undefined).catch(
            failed.report(undefined),
          )
        // The plans its bar mirrored of another session go; unbinding alone keeps them.
        if (next.binding) this.host.companion().bound(record.summary.id, next.binding.sessionId)
      }
      record.summary = { ...record.summary, cwd: next.cwd }
    }
    // A Stop Novadeck may continue shows once its ask is answered, so a continued turn
    // never flashes idle.
    const stopAsk = deadline !== undefined && askOf(report.agent, report.event) === "stop"
    const moved = record.summary.cwd !== cwd
    if (!stopAsk) this.host.bindings().publishAgent(record, moved)
    const changes = this.followRootOf(record, events, report.event === "StatusLine")
    const told = await this.attributed(record, events)
    // What the root worked on, from its prompts as told, as Antigravity's from its
    // transcript; this terminal's later reports wait for this one.
    if (this.tallyWork(record, told, changes) || changed) this.host.save(record)
    // The harness compacted the root session's context: it may have lost the notice of its
    // bar, and the rules notes of its deliveries, so each is given in full again.
    if (
      record.root &&
      events.some(
        (event) =>
          event.type === "session-observed" && event.compacted && rootedIn(record.root, event),
      )
    ) {
      record.nudges = fired(record.nudges, "compaction")
      record.agents = retold(record.agents, record.root, () => ({}))
      this.host.messaging().rooted(record.summary.id, [], {})
      this.host.save(record)
    }
    this.host.murmur()?.reported(report.terminalId)
    // The person's own prompt starting a root turn takes the session's open asks out of the
    // Inbox, as delivery judges the prompt theirs, but only once a hook acknowledges having
    // printed the notice of it (see `Withdrawals.withdrawn`).
    let submission: Submission | undefined
    const person: Person = {
      submitted: (turn) => {
        submission = turn
      },
      counts: ({ prompt }) => !this.byCommand(record, prompt),
      withdrawable: (before) => this.host.inbox().withdrawable(record.summary.id, before),
      withdraw: (asks) => this.host.inbox().withdrawReplied(record.summary.id, asks),
      dismissed: (agent, sessionId) =>
        this.host.inbox().dismissed(record.summary.id, agent, sessionId),
      // Kept with its work, so a restart still knows the agent's done was before it.
      prompted: (at) => {
        if (!record.work) return
        record.work = personPrompted(record.work, at)
        this.host.save(record)
        this.host.bindings().publishReported(record)
      },
    }
    if (deadline === undefined) {
      this.host.messaging().observe(report.terminalId, told, person)
      this.quoted(record, told, submission)
      this.host.bindings().escaped(record)
      this.judgeFirst(record)
      return silent
    }
    const answer = this.host.messaging().ask(report.terminalId, {
      agent: report.agent,
      event: report.event,
      events: told,
      deadline,
      person,
      payload: report.payload,
      version:
        (record.bound?.binding.agent === report.agent ? record.bound.binding.version : undefined) ??
        processVersionOf(record, report),
    })
    this.quoted(record, told, submission)
    if (stopAsk) {
      this.continued(record, told, answer)
      this.host.bindings().publishAgent(record, moved)
    }
    this.host.bindings().escaped(record)
    this.judgeFirst(record)
    return this.nudged(record, report, told, answer, deadline)
  }

  /** The fact, with when the person sent it for a prompt of theirs that may go into a running turn. */
  private timed<Fact extends HarnessEvent>(record: Record, fact: Fact): Fact {
    if (fact.type !== "turn-started" || fact.cause !== "prompt" || !record.sending) return fact
    const { enters } = record.sending
    const { at, left } = sentAt(enters, fact.prompt ?? "", fact.startedAt)
    // One that starts a turn is the last sent before it: nothing else is still to go in.
    const steers = record.bound?.activity.state === "working"
    const later = steers ? left : enters.filter((each) => each.at > fact.startedAt)
    record.sending = { ...record.sending, enters: later }
    return steers && at !== undefined ? { ...fact, enteredAt: at } : fact
  }

  /**
   * The version of the harness running a newly bound session, where its screen shows it
   * (`Harness.screenVersion`): from the screen as the session binds, else `drawn`, the banner
   * the process drew as it started and the draw handler saw (`bannerDrawn`). It
   * is told like a record of the session's own (`applyFact`), so it binds only to the
   * session it was read for.
   */
  async screenVersion(record: Record, binding: Binding, drawn?: string): Promise<void> {
    const read = harnesses[binding.agent].screenVersion
    if (!read) return
    const child = record.terminal.pty
    const screen = await this.host.typing().screenOf(record.summary.id)
    // What it showed as the process started, if the conversation has been drawn over it.
    const version = (screen && read(screen.rows)) ?? drawn
    if (!version || record.terminal.pty !== child) return
    this.host.bindings().applyFact(record, {
      type: "telemetry-observed",
      agent: binding.agent,
      sessionId: binding.sessionId,
      instance: binding.instance,
      startedAt: Date.now(),
      version,
    })
  }

  /**
   * Mark the person's own root prompt and, with the shipping gate on, record what they typed (see
   * `Quotes`), whether it starts a turn or comes into one Novadeck continued: only what delivery
   * judges their own submission, never a doorbell or a delivery, nor the command-line prompt an
   * agent was opened with, nor an Inbox button's fixed line. `submission` says when the person
   * submitted it and whether it answered one of the agent's open asks, so the gate takes it whole
   * (see `Quotes.said`).
   */
  quoted(record: Record, events: readonly HarnessEvent[], submission?: Submission): void {
    const start = events.find(
      (event): event is Extract<HarnessEvent, { type: "turn-started" }> =>
        event.type === "turn-started" && event.cause === "prompt" && rootedIn(record.root, event),
    )
    if (!start) return
    // The prompt this report brought, whether it started a turn or came into one Novadeck
    // continued, where the turn's own first prompt is still the one it started with.
    const text = this.host.messaging().personSaid(record.summary.id)
    if (text === undefined || this.byCommand(record, text)) return
    // An Inbox button's fixed line is an option label, never the person's words.
    if (submission?.fixed) return
    record.personSaidAt = submission?.submittedAt ?? start.startedAt
    const shipping = this.host.shipping()
    if (!shipping?.enabled()) return
    shipping.quotes.record(
      record.summary.id,
      start.sessionId,
      text,
      submission?.answers() ?? false,
      submission?.submittedAt,
      start.startedAt,
    )
  }

  /**
   * The person's own words answering an ask in the Inbox join the ring too, taken from the
   * runner's record of the answer: it reaches the agent as a doorbell, which `quoted` never
   * takes. It is a reply to an ask by its nature.
   */
  quotedReply(terminalId: string, text: string): void {
    const shipping = this.host.shipping()
    const sessionId = this.host.records().get(terminalId)?.bound?.binding.sessionId
    if (shipping?.enabled() && sessionId !== undefined && text !== "")
      shipping.quotes.record(terminalId, sessionId, text, true)
  }

  /** A Stop Novadeck continued, lapsed as delivery took it, ends the agent's turn too. */
  lapsed(record: Record): void {
    const { bound } = record
    const event =
      bound && this.host.messaging().lapsed(record.summary.id, bound.binding, bound.activity.turnAt)
    if (event && this.host.bindings().applyFact(record, event))
      this.host.bindings().publishAgent(record, false)
  }

  /**
   * A root Stop Novadeck continued with messages, its hook's answer leasing them: the
   * agent's turn goes on, as delivery's does, until the continuation's own Stop.
   */
  continued(record: Record, events: readonly HarnessEvent[], answer: HookAnswer): void {
    if (answer.leaseId === null) return
    const stop = events.find(
      (event) =>
        event.type === "turn-ended" &&
        event.outcome === "completed" &&
        rootedIn(record.root, event),
    )
    if (!stop || stop.type !== "turn-ended") return
    const { agent, sessionId, instance, startedAt } = stop
    this.host.bindings().applyFact(record, {
      type: "turn-continued",
      agent,
      sessionId,
      instance,
      startedAt,
    })
  }

  /**
   * Tells whose the root session's first prompt is, once delivery has taken its turn:
   * the person's own submission, or not, as an agent's command-line prompt.
   */
  judgeFirst(record: Record): void {
    const { work } = record
    if (!work?.first || work.firstByPerson !== undefined) return
    const prompt = this.host.messaging().personPrompt(record.summary.id)
    record.work = judgedFirst(work, prompt !== undefined && !this.byCommand(record, prompt))
    this.host.save(record)
  }

  /**
   * Whether the root session's first prompt, not yet judged, is its opener's own
   * command-line prompt, never the person's whatever Enter came before.
   */
  byCommand(record: Record, prompt: string | undefined): boolean {
    const { work } = record
    return (
      !!work?.first &&
      work.firstByPerson === undefined &&
      work.opened === true &&
      prompt !== undefined &&
      record.openerCommand !== null &&
      promptIn(record.openerCommand, prompt)
    )
  }

  /**
   * A turn's answer, with Novadeck's notices when any is due (see `nudges.ts`): the bar
   * beside the terminal and the Inbox, for a session that begins or lost its context, which
   * a `describe` never clears, a nudge to describe the terminal's work, when a trigger
   * fired since the last `describe`, and pages that had troubles; a paragraph each, after
   * what the answer says, at the start of a root turn the person's prompt or the doorbell
   * began (messaging says which, as `adding`), so an agent its lead started and only
   * messages hears them too; never at Stop. Each of the person's prompts counts toward the
   * backstop, and where no messages are delivered, whether the work drifted is looked at.
   */
  async nudged(
    record: Record,
    report: Report,
    events: readonly HarnessEvent[],
    answer: Answer,
    deadline: number,
  ): Promise<HookAnswer> {
    const { leaseId, stdout, adding } = answer
    const given = { leaseId, stdout }
    const person = events.some(
      (event) =>
        event.type === "turn-started" && event.cause === "prompt" && rootedIn(record.root, event),
    )
    // A prompt of the person's counts toward the backstop even when its answer can take no
    // notices, as one too late to print them.
    if (!adding) {
      if (person) record.nudges = promptCounted(record.nudges)
      return given
    }
    const { messaging } = harnesses[report.agent]
    const inTime = (ms: number) => deadline - Date.now() >= ms
    // Read only for an answer that delivers nothing, so a delivery never waits on it, and
    // only with time to spare.
    const facts =
      leaseId === null && (record.nudges.baseline || record.nudges.reseed) && inTime(driftReadMs)
        ? await this.host.peers().facts(peerOf(record))
        : undefined
    const current = { summary: record.naming.summary, title: record.naming.own?.title ?? null }
    const notices = (took: Parameters<typeof noticesAt>[0]) => noticesAt(took, current)
    // Agent worktrees: told to a session that holds what a hook prints once, and to
    // Antigravity's at each turn; a flip is told by what the session's `told` holds.
    const lasting = messaging.lasting.includes("prompt")
    const wiring = this.host.worktrees()
    // An agent whose process started before the worktrees folder was there, or (where its
    // harness keeps the tool list) before the setting went on, can't use them until it
    // restarts; one whose start the relay couldn't read is taken to be such.
    const enabled = wiring?.enabled(record.summary.id) ?? false
    // The terminal's folder as its reports last said it (a harness that doesn't report a moved
    // folder keeps the one it started in); a turn that delivers something never waits on it.
    const inRepository =
      record.root && enabled
        ? await wiring?.inRepository?.(record.summary.cwd, leaseId === null)
        : undefined
    const worktrees = record.root
      ? worktreesDue(
          enabled,
          toldOf(record.agents, record.root).worktrees,
          lasting,
          wiring?.ready(report.processStart, messaging.toolsAtTurnStart, record.summary.id) ??
            false,
          inRepository,
        )
      : null
    const taken = atTurnStart(record.nudges, {
      person,
      // A nudge that may miss the hook's deadline is never spent: its trigger waits.
      inTime: inTime(leaseMargin),
      facts,
      unsummarized: current.summary === null || current.title === null,
      worktrees,
      // What the hook may not print beside what the answer says waits for the next turn.
      fits: (took) => byteLength(adding(notices(took))) <= maxDeliveryBytes,
      fitsAlone: (took) => byteLength(messaging.prompt(notices(took))) <= maxDeliveryBytes,
    })
    record.nudges = taken.nudges
    if (!taken.nudge) return given
    // Where the prompt's answer stays in the session's context, it holds the bar's notice
    // from now on, across a restart too, until it compacts.
    if (record.root && (taken.worktrees || (taken.companion && lasting))) {
      const { worktrees: now, companion } = taken
      record.agents = retold(record.agents, record.root, (told) => ({
        ...told,
        ...(companion && lasting && { bar: barDigest }),
        ...(now && { worktrees: worktreesDigests[now] }),
      }))
      this.host.save(record)
    }
    return { leaseId, stdout: adding(notices(taken)) }
  }

  /**
   * The rules notes the terminal's root session holds grew, as a hook printed one in full:
   * they are kept with its report, so the session is given them again only once it
   * compacts or another session takes its place, not as the runner restarts.
   */
  held(terminalId: string, root: Root, held: Held): void {
    const record = this.host.records().get(terminalId)
    if (!record || !rootedIn(record.root, { ...root, instance: null })) return
    record.agents = retold(record.agents, root, (told) => ({ ...told, notes: held }))
    this.host.save(record)
  }

  /**
   * Follows the terminal's root session after its binding changed or a report's facts,
   * as its harness's profile says, telling messaging how it changed, and tallies what the
   * root worked on; true when that work changed, to be saved.
   */
  trackRoot(record: Record, events: readonly HarnessEvent[], statusLine: boolean): boolean {
    const changes = this.followRootOf(record, events, statusLine)
    const tallied = this.tallyWork(record, events, changes)
    this.host.murmur()?.reported(record.summary.id)
    return tallied
  }

  /**
   * Follows the terminal's root session after its binding changed or a report's facts, as
   * its harness's profile says, telling messaging how it changed; how it changed.
   */
  followRootOf(
    record: Record,
    events: readonly HarnessEvent[],
    statusLine: boolean,
  ): readonly RootChange[] {
    const { id } = record.summary
    const binding = record.bound?.binding ?? null
    const agent = binding?.agent ?? record.root?.agent
    const { root, changes } = followRoot(record.root, binding, events, {
      mode: agent ? harnesses[agent].messaging.root : "binding",
      statusLine,
      awaited: (sessionId) => this.host.messaging().awaits(id, sessionId),
    })
    const before = record.root
    record.root = root
    // A session its process left for another stays its own while that process runs.
    if (
      before?.instance &&
      root?.instance === before.instance &&
      root.sessionId !== before.sessionId &&
      changes.some((change) => change.type === "new")
    )
      record.passed = {
        instance: before.instance,
        sessions: new Set([
          ...(record.passed?.instance === before.instance ? record.passed.sessions : []),
          `${before.agent}:${before.sessionId}`,
        ]),
      }
    // What the root session was told before and holds still, kept with its report: a
    // session resumed after a restart is the same session, while another holds nothing.
    const told = toldOf(record.agents, root)
    if (changes.length > 0) {
      this.host.messaging().rooted(id, changes, told.notes ?? {})
      this.host.inbox().rooted(id, changes)
      this.host.typing().settleBox(record)
    }
    // A new root session has yet to hear of the bar beside its terminal, unless it is one
    // that heard of it and holds that still, as resumed after a restart.
    if (changes.some((change) => change.type === "new")) {
      record.nudges =
        told.bar === barDigest
          ? sessionResumed(record.nudges, Date.now())
          : sessionBegan(record.nudges, Date.now())
      if (record.root)
        tellInterrupted(
          record,
          record.root.agent,
          { sessionId: record.root.sessionId },
          this.host.messaging(),
        )
    }
    return changes
  }

  /**
   * Tallies what the root worked on from a report's facts, after its root `changes`;
   * true when that work changed, to be saved. The first session after an agent opened the
   * terminal is marked, as its first prompt may be that agent's command.
   */
  tallyWork(
    record: Record,
    events: readonly HarnessEvent[],
    changes: readonly RootChange[],
  ): boolean {
    const after = workAfter(
      record.work,
      record.root,
      events,
      Date.now(),
      changes,
      events.some((event) => event.type === "file-touched")
        ? this.host.companion().ownFolders(record)
        : undefined,
    )
    if (after === record.work) return false
    const started = after !== null && after.session !== record.work?.session
    const work = started && record.awaitsOpened ? { ...after, opened: true as const } : after
    if (started) record.awaitsOpened = false
    record.work = work
    return true
  }

  /**
   * The facts with a root turn's prompt told from the agent's transcript, where its
   * harness's hooks name none (see `typedPromptStart`), remembering what was seen there.
   */
  async attributed(
    record: Record,
    events: readonly HarnessEvent[],
  ): Promise<readonly HarnessEvent[]> {
    const { id } = record.summary
    const { root, transcript } = record
    const typedEntry = root && harnesses[root.agent].messaging.typedEntry
    if (!root || !typedEntry || !transcript) return events
    // The person's Enter, judged by when the turn's hook fired, as delivery judges it.
    const started = events.find((event) => event.type === "turn-started")
    const told = await typedPromptStart(
      events,
      {
        root,
        typedEntry,
        transcript,
        // What was seen of this transcript, not another's.
        seen: record.seenEntry?.transcript === transcript ? record.seenEntry.id : undefined,
        enteredAt:
          started &&
          this.host.messaging().pendingSubmission(id, started.startedAt, started.firedAt),
        ringing: this.host.messaging().ringing(id),
        startedWith: record.startedWith,
      },
      undefined,
      { waitMs: transcriptWaitMs(this.host.platform()) },
    )
    if (told.seen !== undefined) record.seenEntry = { transcript, id: told.seen }
    return told.events
  }

  /** Follows the root after the terminal's binding changed outside its hooks' reports. */
  rebound(record: Record): void {
    this.trackRoot(record, [], false)
  }

  /**
   * A Windows pid can already name another process when the next agent reports. Only
   * a known start after the bound session was observed proves that reuse: an unknown
   * tree, a missing root or an older process leaves the nested-agent gate intact.
   */
  async reusedBinding(
    record: Record,
    events: readonly HarnessEvent[],
    deadline?: number,
  ): Promise<Binding | undefined> {
    const binding = record.bound?.binding
    if (this.host.platform() !== "win32" || !binding?.instance) return undefined
    if (
      !events.some(
        (event) =>
          event.type === "session-observed" &&
          event.instance !== null &&
          (event.agent !== binding.agent ||
            event.instance !== binding.instance ||
            (event.evidence === "startup" && event.sessionId !== binding.sessionId)),
      )
    )
      return undefined
    // A late old hook can move this forward and hide reuse; it cannot prove a live
    // original process is newer than its own hook.
    const observed = record.agents[binding.agent]?.seq
    if (observed === undefined) return undefined
    // Leave an asking hook time to print its answer; a report has the relay's normal bound.
    const timeoutMs =
      deadline === undefined ? relayMs : Math.min(relayMs, deadline - Date.now() - 500)
    if (timeoutMs <= 0) return undefined
    const pid = Number(binding.instance)
    const members = await this.host.trees().read(pid, timeoutMs)
    const root = members?.find((member) => member.pid === pid)
    // The two wall-clock samples may round differently; close starts prove nothing.
    return root !== undefined && root.startedAt > observed + 50 ? binding : undefined
  }

  /**
   * Whether an observation is no session of the terminal's to bind, for one it left: any of one
   * whose process was found gone, or, as its turn may run on behind the session that replaced it,
   * its compaction, which starts and switches to nothing, and what is `nested` in its process.
   */
  late(record: Record, event: SessionObserved): boolean {
    const { left } = record
    const replaced = leftSince(record)
    if (
      event.compacted &&
      replaced?.agent === event.agent &&
      replaced.sessions.has(event.sessionId) &&
      event.sessionId !== record.bound?.binding.sessionId
    )
      return true
    if (nested(record, event)) return true
    return (
      left !== undefined &&
      left.agent === event.agent &&
      left.sessionId === event.sessionId &&
      (event.instance === null || event.instance === left.instance)
    )
  }
}
