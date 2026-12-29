import { randomBytes } from "node:crypto"
import { basename } from "node:path"

import type { SessionObserved } from "@novadeck/harness-core/events"
import type { ApartProcess } from "@novadeck/harness-core/harness"
import { ringOf } from "@novadeck/harness-core/prompts"
import type { Report } from "@novadeck/harness-core/report"
import type { AgentName } from "@novadeck/protocol"
import {
  closeListMs,
  foregroundRuns,
  processListing,
  sameProcess,
  terminalForeground,
  type Listing,
} from "@novadeck/terminal/pty"
import { markOf } from "@novadeck/terminal/shell"

import { boundSince, started as fresh } from "../../harnesses/activity.js"
import { holderOf, type Binding } from "../../harnesses/bindings.js"
import { askOf, harnesses } from "../../harnesses/registry.js"
import type { Root, RootChange } from "../../harnesses/roots.js"
import { logs } from "../../log.js"
import type { GateCall } from "../../shell/hook.js"
import type { Ack, Call, HookAnswer, Sender } from "../../shell/reports.js"
import { callerOf, sameToken } from "../callers.js"
import { sessionBegan } from "../nudges.js"
import type { Record } from "../record.js"
import { alive } from "../sampling.js"
import type { Resuming } from "./moved-resume.js"
import { leftBehind, type Reports, type ReportsHost } from "./reports.js"

const log = logs.for("terminals")

/**
 * Sessions a harness runs in a background service that every terminal shares, as Claude Code's
 * ←, /background, /fork and `claude --bg` make (see dev-docs/agent-messaging.md, "Moved
 * sessions"). The service keeps the environment of the terminal that started it, so what its
 * sessions report names that terminal, whichever one shows them. A session is known by its job
 * (`Report.background`) instead, and belongs to the terminal bound to that job:
 *
 * 1. the terminal a doorbell ring was typed into, as the ring's nonce comes back in the
 *    session's prompt;
 * 2. the terminal whose own process the harness's files say went on as that job;
 * 3. the terminal that shows a mark the harness was handed with the answer to one of the
 *    session's hooks, and wrote to the terminal showing it.
 *
 * Until one of them says, the session is no terminal's: its hooks change nothing, and its tools
 * are refused rather than act as another terminal's agent.
 */

export type MovedHost = ReportsHost & {
  /** The token the runner gave background sessions' relays (`Launcher.background`). */
  readonly token: () => string
  /** The system's processes, by their starts, which a hint's process is checked against. */
  readonly listing?: Listing
  /** How long until a terminal whose ring nothing answered is rung once more, in milliseconds. */
  readonly againMs?: number
  /** How long a mark seen in a second terminal waits for the bound one's, in milliseconds. */
  readonly bothMs?: number
  /** How long a tool call waits for its session's terminal to be told, in milliseconds. */
  readonly tellMs?: number
}

/** Why a background session's tool call was refused: no terminal is known to show it. */
export const unplaced = {
  ok: false,
  reason:
    "Novadeck can't tell which terminal shows this background session, so it can't act as one: " +
    "nothing was done. Once the user opens this session in a Novadeck terminal and sends it a " +
    "prompt there, call this again. Work that needs none of Novadeck's tools can go on.",
} as const

/** Why a terminal can't be rung: the last ring started a session of its own there. */
export const ringAstray =
  "its terminal shows Claude Code's agents view, not a session. Once the user opens a session " +
  "there and sends it a prompt, it can"

/** Why a terminal isn't rung for a while: nothing answered its first ring since ←. */
export const ringLate =
  "its terminal shows a background session of Claude Code's that hasn't answered Novadeck's ring. " +
  "Novadeck rings it once more within a minute, and hands it what waits should it answer sooner"

/** Why a terminal can't be rung: it shows a session whose hooks don't reach Novadeck. */
export const ringUnheard =
  "its terminal shows a background session of Claude Code's that doesn't answer Novadeck, as one " +
  "started outside it doesn't. Once the user sends a prompt there in a session started in " +
  "Novadeck, or starts Claude Code there again, it can"

// How long a mark handed out counts, past which one drawn again says nothing: it is drawn within
// some 30 ms of the hook's answer (probed 2.1.358).
const markMs = 5_000

// How long a ring nothing answered waits for a late hook before the one more, and how long that
// ring's line, answered later still, says where its session shows.
const againMs = 30_000
const lateMs = 120_000

// How long a shell started to show a session is watched for it: its startup files may take a while.
// Windows is looked at less often, as each look runs the relay.
const attachMs = 60_000
const lookMs = (platform: NodeJS.Platform) => (platform === "win32" ? 1_000 : 250)

// The most background sessions known at once that no terminal shows, and of one's reports.
const maxUnplaced = 64
const maxKept = 64

/** The calls that only ask how Novadeck is set up, which act as no terminal. */
const settings: ReadonlySet<Call["type"]> = new Set(["mode", "worktrees", "models"])

/** A session no terminal is known to show, by its process. */
type Unplaced = {
  /** That it began as a new session, not as a conversation moved or copied from one. */
  readonly began: boolean
  readonly prompted: boolean
  /** Its reports since its latest prompt, which apply once a terminal is known to show it. */
  readonly kept: readonly Report[]
}

/** A mark handed to a session, until a terminal shows it. */
type Mark = { readonly report: Report; readonly until: number; seen?: Set<string> }

/** The rings of a terminal that no hook answered since its harness moved its session. */
type Late = {
  readonly binding: Binding
  readonly nonces: readonly string[]
  readonly until: number
}

/** How a terminal came to show a session: by its own move there, a ring, or its mark. */
type Link = "parked" | "rung" | "shown"

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined

const keyOf = (report: Report): string =>
  `${report.background?.job ?? ""}\0${report.instance ?? ""}`

export class Moved {
  private readonly unplaced = new Map<string, Unplaced>()
  private readonly marks = new Map<string, Mark>()
  /** The terminal each lease a background session's hook holds is of, for its acknowledgement. */
  private readonly leases = new Map<string, string>()
  /** The process that reported first of each job no terminal was known for. */
  private readonly firsts = new Map<string, string>()
  /** Each job once bound to a terminal, which what ← wrote no longer says anything new of. */
  private readonly linked = new Set<string>()
  /** The sessions of a service started outside Novadeck whose tools wait for a terminal's binding. */
  private readonly waiting = new Set<() => void>()
  private readonly late = new WeakMap<Record, Late>()
  private readonly listing: Listing
  private readonly againMs: number
  private readonly bothMs: number
  private readonly tellMs: number

  constructor(
    private readonly host: MovedHost,
    private readonly reports: Reports,
  ) {
    this.listing = host.listing ?? processListing(undefined, undefined, closeListMs)
    this.againMs = host.againMs ?? againMs
    this.bothMs = host.bothMs ?? 250
    this.tellMs = host.tellMs ?? 1_000
  }

  report(report: Report): void {
    if (report.background || this.returns(report))
      void this.placed(report, async (own) => this.reports.queueReport(own))
    else this.reports.queueReport(report)
  }

  /** A hook's ask: a terminal's own as ever, a background session's as the terminal showing it. */
  async ask(report: Report, deadline: number, gate?: GateCall): Promise<HookAnswer> {
    if (!report.background && !this.returns(report))
      return this.reports.queueAsk(report, deadline, gate)
    const silent = this.reports.silent(report)
    const placed = await this.placed(report, (own) => this.reports.queueAsk(own, deadline, gate))
    if (placed && placed.answer.leaseId !== null) this.lease(placed.answer.leaseId, placed.record)
    // The shipping gate holds for one no terminal shows, but for one that isn't Novadeck's.
    const judged =
      !placed && gate && this.accepts(report) && report.background?.outside !== true
        ? await this.host.shipping()?.answer(undefined, report.agent, gate, deadline)
        : undefined
    return this.marked(report, placed?.answer ?? judged ?? silent)
  }

  /** The acknowledgement of a lease, by the terminal it was given in. */
  ack(ack: Ack, take: (ack: Ack) => void): void {
    if (!ack.background) return take(ack)
    const terminalId = this.leases.get(ack.leaseId)
    const record = terminalId === undefined ? undefined : this.host.records().get(terminalId)
    this.leases.delete(ack.leaseId)
    if (record && this.accepts(ack)) take({ ...ack, ...senderOf(record) })
  }

  /** A tool call, made as the terminal showing its session; refused while none is known to. */
  async call(call: Call, make: (call: Call) => Promise<unknown>): Promise<unknown> {
    const { background, ...own } = call
    if (!background) return make(call)
    if (!this.accepts(call)) return unplaced
    // The session's prompt may be a moment ahead of the mark that says where it shows.
    for (const until = Date.now() + this.tellMs; Date.now() < until;) {
      if (this.showing(background.job) && !this.judging(background.job)) break
      if (settings.has(call.type)) break
      // eslint-disable-next-line no-await-in-loop -- Looked at again until it is told.
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    const record = this.showing(background.job)
    if (record) return make({ ...own, ...senderOf(record) })
    if (!settings.has(call.type)) return unplaced
    // How Novadeck is set up is the same for every terminal, or nearly: the one it was started
    // from answers for it, else any.
    const any =
      this.host.records().get(call.terminalId) ?? this.host.records().values().next().value
    return any ? make({ ...own, ...senderOf(any) }) : unplaced
  }

  /**
   * Told once a session of a service started outside Novadeck is a terminal's, whose agent is then
   * offered Novadeck's tools; false should it have `gone` before. What ← wrote is looked for only as
   * its tools start: any later, its hooks or a ring bind it.
   */
  async serves({ background }: Sender, gone: AbortSignal): Promise<boolean> {
    if (!background?.outside) return true
    const { job } = background
    for (const until = Date.now() + this.tellMs; Date.now() < until && !gone.aborted;) {
      // eslint-disable-next-line no-await-in-loop -- Looked at again until it is told.
      if (this.showing(job) || (await this.parks(job))) return true
      // eslint-disable-next-line no-await-in-loop -- As above.
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    if (this.showing(job) || gone.aborted) return !gone.aborted
    return new Promise((resolve) => {
      const told = () => {
        if (!gone.aborted && !this.showing(job)) return
        this.waiting.delete(told)
        gone.removeEventListener("abort", told)
        resolve(!gone.aborted)
      }
      this.waiting.add(told)
      gone.addEventListener("abort", told)
    })
  }

  /** Whether a terminal's own process says its conversation went on as that job. */
  private async parks(job: string): Promise<boolean> {
    for (const { bound } of this.host.records().values()) {
      const said = bound && harnesses[bound.binding.agent].background
      if (!said || bound.binding.moved) continue
      const { sessionId, instance } = bound.binding
      // eslint-disable-next-line no-await-in-loop -- A few small files.
      if ((await said.moved(job, { pid: instance ?? "", sessionId })) === basename(job)) return true
    }
    return false
  }

  /**
   * No hook answered a ring in the terminal. Where its harness moved a session of its into the
   * service, what it shows may be one whose hooks don't reach Novadeck, as one started outside
   * it, or only a slow one: it is rung once more after a while, then no more until something
   * there answers. One whose hooks have told of it is rung as any other.
   */
  async unheard(record: Record, nonce: string): Promise<void> {
    const binding = record.bound?.binding
    const said = binding && harnesses[binding.agent].background
    if (!binding || binding.moved || !said) return
    const pid = holderOf(binding) ?? ""
    const { transcript } = record.agents[binding.agent] ?? {}
    const session = { pid, sessionId: binding.sessionId }
    const moved = transcript && (await said.moved(transcript, session))
    if (!moved || record.bound?.binding !== binding) return
    const { id } = record.summary
    const before = this.lateIn(record)
    const nonces = [...(before?.nonces ?? []), nonce]
    this.late.set(record, { binding, nonces, until: Date.now() + lateMs })
    if (before) this.host.messaging().astray(id, nonce, ringUnheard)
    else this.host.messaging().astray(id, nonce, ringLate, this.againMs)
  }

  /** The rings nothing answered yet in the terminal, while it is bound as it was then. */
  private lateIn(record: Record): Late | undefined {
    const late = this.late.get(record)
    if (!late || late.binding !== record.bound?.binding || late.until < Date.now()) return undefined
    return late
  }

  /** A terminal's harness wrote a mark there: the session it was handed to shows in it. */
  seen(record: Record, code: string): void {
    const mark = this.marks.get(code)
    if (!mark || mark.until < Date.now()) return void this.marks.delete(code)
    const { id } = record.summary
    if (mark.seen) return void mark.seen.add(id)
    const job = mark.report.background!.job
    const bound = this.showing(job)
    // Counted once: drawn again, or by a program that read it, it says nothing.
    if (!bound || bound === record) {
      this.marks.delete(code)
      if (!bound) void this.show(record, mark.report)
      return
    }
    // Shown in two terminals at once, it stays the one's it is bound to; only gone from there
    // does it follow.
    mark.seen = new Set([id])
    setTimeout(() => {
      this.marks.delete(code)
      const now = this.showing(job)
      if (now === record || (now && mark.seen!.has(now.summary.id))) return
      void this.show(record, mark.report)
    }, this.bothMs)
  }

  /**
   * The terminal's shell was started to show a session the service still runs (`resumeOf`), which
   * no hook tells of until its next prompt: it is bound once its agent holds the terminal. Not
   * past the shell's first prompt, or the person's typing before it took the command: whatever
   * runs there then is another's.
   */
  attached(record: Record, agent: AgentName | undefined, { argv }: Resuming): void {
    const report = agent && record.agents[agent]
    if (!argv || !agent || !report?.job || !record.startupRuns) return
    const { job, sessionId, cwd, transcript } = report
    const shell = record.terminal.pty
    // The session wasn't cut short, as the notice a resumed one is given says.
    record.resumeTurn = undefined
    const { terminal } = record
    const waits = () =>
      record.startupRuns && terminal.pty === shell && !terminal.exiting && !record.bound
    const bound = async () => {
      const holder = await this.shownBy(waits, record, agent)
      if (holder === null) return
      const process = await harnesses[agent].background?.running(job)
      if (!process || !waits()) return
      const shown: Report = {
        ...senderOf(record),
        agent,
        event: "SessionStart",
        seq: Date.now(),
        instance: String(process.pid),
        env: { cursor: false },
        background: { job },
        payload: { session_id: sessionId, cwd, transcript_path: transcript },
      }
      await this.bind(record, shown, "shown", holder)
    }
    bound().catch((error: unknown) =>
      log.warn("terminals.attach", "A moved session's terminal couldn't be told.", { err: error }),
    )
  }

  /** The terminal bound to the session kept as `job`. */
  private showing(job: string): Record | undefined {
    for (const record of this.host.records().values())
      if (record.bound?.binding.moved?.job === job && !record.terminal.exiting) return record
    return undefined
  }

  /** Whether a mark of the session was seen elsewhere, and where it shows is being judged. */
  private judging(job: string): boolean {
    return [...this.marks.values()].some(
      (mark) => mark.seen !== undefined && mark.report.background?.job === job,
    )
  }

  /** Whether a relay in a background session speaks to this runner with a token of its own. */
  private accepts(from: Sender): boolean {
    return (
      sameToken(from.token, this.host.token()) || callerOf(this.host.records(), from) !== undefined
    )
  }

  /**
   * Whether an ordinary report is the terminal's own process taking a prompt again, after its
   * conversation went on in the background: the terminal is back at the session it reports.
   */
  private returns(report: Report): boolean {
    const record = this.host.records().get(report.terminalId)
    const binding = record?.bound?.binding
    return (
      binding?.moved !== undefined &&
      binding.agent === report.agent &&
      report.instance !== null &&
      report.instance === binding.moved.holder &&
      askOf(report.agent, report.event) === "prompt" &&
      callerOf(this.host.records(), report) !== undefined
    )
  }

  /**
   * Hands a report on as the terminal showing its session, in the order its session's came;
   * undefined, kept for when one does, while none is known to.
   */
  private async placed<T>(
    report: Report,
    hand: (own: Report) => Promise<T>,
  ): Promise<{ readonly record: Record; readonly answer: T } | undefined> {
    // What waits for its answer is outside the queue, as the next report's place is not its to hold.
    const handed = await this.reports.queue(
      `job:${keyOf(report)}`,
      async () => {
        const record = await this.place(report)
        return record && { record, answer: hand(ownReport(report, record)) }
      },
      undefined,
    )
    return handed && { record: handed.record, answer: await handed.answer }
  }

  /** The terminal showing the session a report is of, bound to it now if this report says so. */
  private async place(report: Report): Promise<Record | undefined> {
    const { background } = report
    if (!background) {
      const record = this.host.records().get(report.terminalId)
      if (record) await this.bind(record, report, "shown")
      return record
    }
    if (!this.accepts(report)) return undefined
    const { agent, event, payload } = report
    // Another agent started from the session, or another harness's: nested there as in any
    // terminal, which its own rules judge.
    const known = this.showing(background.job)
    const sessionId = text(payload.session_id)
    if (!harnesses[agent].background || !sessionId || report.instance === null) return known
    const nested = known !== undefined && !this.ofSession(known, report, sessionId)
    if (nested) return known
    const prompt = askOf(agent, event) === "prompt"
    const nonce = prompt ? ringOf(text(payload.prompt) ?? "")?.nonce : undefined
    const rung = nonce === undefined ? undefined : this.rung(nonce, known)
    if (rung && rung !== known) {
      const before = this.unplaced.get(keyOf(report))
      // The harness took the line for a new task, and started a session for it.
      if (!known && before?.began && !before.prompted)
        this.host.messaging().astray(rung.summary.id, nonce!, ringAstray)
      else return this.bind(rung, report, "rung")
    }
    if (known) return this.restarted(known, report)
    // Where the conversation went, not what shows now: once bound and left since, as for another
    // session picked in the view, only a ring or a mark says it shows again.
    const parked = this.linked.has(background.job)
      ? undefined
      : await this.parked(report, sessionId)
    if (parked) return this.bind(parked, report, "parked")
    // One started outside Novadeck may have nothing to do with it: nothing it reports is kept.
    if (background.outside) return undefined
    const first = this.firsts.get(background.job)
    if (first === undefined || !alive(first)) {
      this.firsts.delete(background.job)
      this.firsts.set(background.job, report.instance)
      for (const old of this.firsts.keys()) {
        if (this.firsts.size <= maxUnplaced) break
        this.firsts.delete(old)
      }
    }
    this.keep(report, prompt)
    return undefined
  }

  /** Whether a report is of the session bound there, not of a run nested in it. */
  private ofSession(record: Record, report: Report, sessionId: string): boolean {
    const binding = record.bound!.binding
    return (
      binding.agent === report.agent &&
      (binding.instance === report.instance ||
        // The service stopped its process and started another for it.
        (binding.sessionId === sessionId &&
          (binding.instance === null || !alive(binding.instance))))
    )
  }

  /** The terminal, its session's process the one that reports now. */
  private restarted(record: Record, { instance }: Report): Record {
    const { bound, root } = record
    if (!bound || bound.binding.instance === instance) return record
    record.bound = { ...bound, binding: { ...bound.binding, instance } }
    if (root) {
      record.root = { ...root, instance }
      const from = root.sessionId
      this.host
        .messaging()
        .rooted(record.summary.id, [
          { type: "corrected", from, root: record.root, confirmed: false },
        ])
    }
    return record
  }

  /**
   * The terminal a doorbell ring is being typed into, by its nonce, or was a moment ago with its
   * hook only late (`unheard`), which counts for a session no terminal is `known` to show: a late
   * hook's is none's yet. An older ring's line, which a terminal may still have in its box,
   * could as well be one the person submits from another session's history: the mark says where
   * that shows.
   */
  private rung(nonce: string, known: Record | undefined): Record | undefined {
    const messaging = this.host.messaging()
    for (const record of this.host.records().values())
      if (
        messaging.ringing(record.summary.id) === nonce ||
        (!known && this.lateIn(record)?.nonces.includes(nonce))
      )
        return record
    return undefined
  }

  /** The terminal whose own process says its conversation went on as the reporting session. */
  private async parked(report: Report, sessionId: string): Promise<Record | undefined> {
    const said = harnesses[report.agent].background
    if (!said) return undefined
    for (const record of this.host.records().values()) {
      const binding = record.bound?.binding
      if (binding?.agent !== report.agent || binding.moved || binding.instance === null) continue
      // eslint-disable-next-line no-await-in-loop -- One small file for each terminal it may be.
      const process = await said.parked(
        report.background!.job,
        { pid: binding.instance, sessionId: binding.sessionId },
        sessionId,
      )
      if (!process) continue
      // eslint-disable-next-line no-await-in-loop -- Read once, for the terminal it names.
      const same = await this.stillRuns(record, process)
      return same && record.bound?.binding === binding ? record : undefined
    }
    return undefined
  }

  /**
   * Whether the process bound in the terminal, which the harness's file names, still runs, and
   * its pid is no other's by now. Windows lists no processes by their starts: there it is the
   * bound one if it began no later than the terminal's agent last reported, as a process that
   * took the pid since would have (give or take 50 ms, as clocks are rounded).
   */
  private async stillRuns(record: Record, process: ApartProcess): Promise<boolean> {
    const platform = this.host.platform()
    if (platform !== "win32")
      return (await this.listing())?.some((row) => sameProcess(row, process, platform)) ?? false
    const agent = record.bound?.binding.agent
    const reported = agent && record.agents[agent]?.seq
    const tree = await this.host.trees().read(process.pid, closeListMs)
    const root = tree?.find(({ pid }) => pid === process.pid)
    return root !== undefined && reported !== undefined && root.startedAt <= reported + 50
  }

  /** Keeps what a session no terminal shows reported since its latest prompt. */
  private keep(report: Report, prompt: boolean): void {
    const key = keyOf(report)
    const before = this.unplaced.get(key)
    this.unplaced.delete(key)
    this.unplaced.set(key, {
      began:
        before?.began ?? (report.event === "SessionStart" && report.payload.source === "startup"),
      prompted: prompt || before?.prompted === true,
      kept: [...(prompt ? [] : (before?.kept ?? [])), report].slice(-maxKept),
    })
    for (const old of this.unplaced.keys()) {
      if (this.unplaced.size <= maxUnplaced) break
      this.unplaced.delete(old)
    }
  }

  /** Notes the terminal a lease was given in, which its session may leave before it is printed. */
  private lease(leaseId: string, { summary }: Record): void {
    this.leases.set(leaseId, summary.id)
    for (const old of this.leases.keys()) {
      if (this.leases.size <= maxUnplaced) break
      this.leases.delete(old)
    }
  }

  /**
   * The answer with a mark for the terminal showing the session: at its prompts and its turns'
   * ends, where the person may have opened it elsewhere, and at every ask while none is known.
   */
  private async marked(report: Report, answer: HookAnswer): Promise<HookAnswer> {
    const { background, agent, event, instance } = report
    const said = harnesses[agent].background
    if (!background || !said || answer.stdout === null || !this.accepts(report)) return answer
    // It may show in another app's terminal, which nothing of Novadeck's is written to.
    if (background.outside) return answer
    const known = this.showing(background.job)
    if (known && (known.bound?.binding.instance !== instance || askOf(agent, event) === "tool"))
      return answer
    if (!known && (await this.nests(report))) return answer
    const now = Date.now()
    for (const [code, mark] of this.marks) if (mark.until < now) this.marks.delete(code)
    const code = randomBytes(12).toString("base64url")
    this.marks.set(code, { report, until: now + markMs })
    return { ...answer, stdout: said.showing(answer.stdout, markOf(code)) }
  }

  /**
   * Whether a report no terminal is known for comes from a run nested in the session, whose mark
   * would bind the terminal to that run: another process than the one the harness's files name as
   * the session's, or, where they name none, than the first that reported.
   */
  private async nests({ agent, instance, background }: Report): Promise<boolean> {
    const job = background!.job
    const process = await harnesses[agent].background?.running(job)
    const first = this.firsts.get(job)
    return process ? String(process.pid) !== instance : first !== undefined && first !== instance
  }

  /** The terminal shows the session a mark was handed to: what it reported meanwhile applies. */
  private async show(record: Record, report: Report): Promise<void> {
    const key = keyOf(report)
    const kept = this.unplaced.get(key)?.kept ?? []
    await this.bind(record, kept[0] ?? report, "shown")
    // As they came: nothing waits for their answers any more.
    for (const each of kept) this.reports.queueReport(ownReport(each, record))
  }

  /**
   * Binds the terminal to the session a report is of. Messages that wait for the terminal follow
   * it to whichever session it shows, and so does the lead it has; its open asks and its permits
   * follow only the conversation itself, moved. `shower` is the process that shows it, where the
   * caller has found it.
   */
  private bind(
    record: Record,
    report: Report,
    link: Link,
    shower?: string,
  ): Promise<Record | undefined> {
    this.unplaced.delete(keyOf(report))
    const work = async (): Promise<Record | undefined> => {
      const { terminal, summary } = record
      if (terminal.exit !== null || terminal.exiting || record.closed) return undefined
      const { agent, instance, payload, background } = report
      const sessionId = text(payload.session_id)
      if (!sessionId) return undefined
      const { bindings, messaging, inbox } = this.host
      const before = record.bound?.binding
      if (before?.sessionId === sessionId && before.instance === instance) return record
      // Two terminals are never one session's: the one it left waits for what it shows next.
      const other = background && this.showing(background.job)
      if (other && other !== record) bindings().endBinding(other)
      const holder = before ? holderOf(before) : (shower ?? (await this.showingIn(record, agent)))
      if (terminal.exiting) return undefined
      const binding: Binding = {
        agent,
        sessionId,
        instance,
        ...(background && { moved: { job: background.job, holder } }),
      }
      const kept = record.agents[agent]
      const known = before
        ? record.agents[before.agent]
        : kept?.sessionId === sessionId
          ? kept
          : undefined
      // The same conversation, moved or shown again.
      const same = link === "parked" || known?.sessionId === sessionId
      const own = same ? known : undefined
      const cwd = text(payload.cwd)
      const transcript = text(payload.transcript_path)
      record.agents = {
        ...record.agents,
        [agent]: {
          sessionId,
          // Just before the report that says so, which is the session's to apply.
          seq: report.seq - 1,
          // Another session has a folder of its own, and flags nobody here told.
          ...((own?.cwd ?? cwd) && { cwd: own?.cwd ?? cwd }),
          ...(transcript && { transcript }),
          ...(own?.launch && { launch: own.launch }),
          // Until its first prompt there, only the session it was is saved (`resumeOf`).
          ...(link === "parked" && before
            ? { before: before.sessionId }
            : same && known?.before && { before: known.before }),
          // What it was told is in the conversation, which went on with it.
          ...(same && known?.told && { told: known.told }),
          ...(same && known?.knew && { knew: known.knew }),
          ...(background && { job: background.job }),
        },
      }
      if (before) leftBehind(record, before)
      const { wakes, records } = harnesses[agent]
      record.bound = {
        binding,
        activity:
          same && record.bound
            ? record.bound.activity
            : fresh(boundSince(starts(report)), wakes, records),
        telemetry: null,
      }
      // Before anything reads the gate: a card or permit of another session than the bound one ends.
      this.host.shipping()?.moved(summary.id, same ? before?.sessionId : undefined, sessionId)
      // One back from Ctrl+Z, or the session that ended, bound again, keeps its lead.
      if (record.suspended !== null && holder !== record.suspended) bindings().endLead(record)
      if (record.goneSession !== undefined && record.goneSession !== sessionId)
        bindings().endLead(record)
      record.suspended = null
      record.goneSession = undefined
      const event: SessionObserved = {
        type: "session-observed",
        agent,
        sessionId,
        instance,
        ...starts(report),
        evidence: "native-switch",
        ...(transcript && { transcript }),
      }
      bindings().follow(record, event)
      const from = record.root
      const root: Root = { agent, sessionId, instance, source: "binding" }
      record.root = root
      if (background) {
        this.linked.add(background.job)
        for (const told of this.waiting) told()
      }
      const changes = changesTo(root, from, link)
      messaging().rooted(summary.id, changes, record.agents[agent]?.told?.notes ?? {})
      inbox().rooted(summary.id, same ? changes : changesTo(root, null, link))
      this.reports.tallyWork(record, [], changes)
      if (!same) {
        record.nudges = sessionBegan(record.nudges, Date.now())
        this.host.companion().bound(summary.id, sessionId)
      }
      this.host.typing().settleBox(record)
      bindings().publishAgent(record, false)
      this.host.save(record)
      return record
    }
    return this.reports.queue(record.summary.id, work, undefined)
  }

  /** The process of `agent` that comes to show in the terminal; null once it no longer `waits`, or too long. */
  private async shownBy(
    waits: () => boolean,
    record: Record,
    agent: AgentName,
  ): Promise<string | null> {
    const platform = this.host.platform()
    // The tree is asked for the agent by name; a foreground is anyone's.
    const runs = async () =>
      platform === "win32" || (await foregroundRuns(record.terminal.pty.pid, agent)) === true
    for (const until = Date.now() + attachMs; waits() && Date.now() < until;) {
      // eslint-disable-next-line no-await-in-loop -- Looked at again until it runs.
      const found = (await runs()) ? await this.showingIn(record, agent) : null
      if (found !== null) return found
      // eslint-disable-next-line no-await-in-loop -- As above.
      await new Promise((resolve) => setTimeout(resolve, lookMs(platform)).unref())
    }
    return null
  }

  /**
   * The process that shows a session in the terminal: the one that holds it in front of its
   * shell, or on Windows, which names none, the outermost `agent` in the shell's process tree.
   */
  private async showingIn({ terminal }: Record, agent: AgentName): Promise<string | null> {
    const shell = terminal.pty.pid
    if (this.host.platform() === "win32") {
      const tree =
        shell === undefined ? undefined : await this.host.trees().read(shell, closeListMs)
      const found = tree?.find(({ name }) => name?.toLowerCase() === `${agent}.exe`)
      return found ? String(found.pid) : null
    }
    const group = await terminalForeground(shell)
    return group === undefined || group === shell ? null : String(group)
  }
}

/** Who a terminal's own reports and calls are from. */
const senderOf = (record: Record): { readonly terminalId: string; readonly token: string } => ({
  terminalId: record.summary.id,
  token: record.token,
})

/** The report as the terminal's own. */
const ownReport = (report: Report, record: Record): Report => {
  const { background: _, ...own } = report
  return { ...own, ...senderOf(record) }
}

const starts = ({ seq, firedAt }: Report) => ({
  startedAt: seq,
  ...(firedAt !== undefined && { firedAt }),
})

/**
 * How the terminal's root changed: what waited for the session it had waits for the one it
 * shows now. One the person picked there is new to it besides, at a state of its own.
 */
const changesTo = (root: Root, from: Root | null, link: Link): readonly RootChange[] => {
  const follows: RootChange[] = from
    ? [{ type: "corrected", from: from.sessionId, root, confirmed: false }]
    : []
  return from && link !== "shown"
    ? follows
    : [...follows, { type: "new", root, guess: false, ready: false }]
}
