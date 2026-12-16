import { existsSync } from "node:fs"
import { basename, isAbsolute, relative } from "node:path"

import type { PullRequest } from "@novadeck/forges"
import type {
  CompanionItem,
  LinkedAgent,
  TerminalMessages,
  TerminalRings,
} from "@novadeck/protocol"

import { keysOfBranch } from "../checkouts/home.js"
import { planTitle } from "../companions/content.js"
import { secrets } from "../companions/secrets.js"
import { DomainError } from "../errors.js"
import { asking, type Activity } from "../harnesses/activity.js"
import type { Statement } from "../messaging/coordination.js"
import type { Messaging } from "../messaging/messaging.js"
import {
  shownLabel,
  standingDone,
  waitsOnNote,
  type Git,
  type Happening,
  type OwnedWorktree,
  type Waiting,
  type Whereabouts,
} from "../messaging/peers.js"
import {
  lookedHandles,
  placeOf,
  lookedMost,
  namedHandles,
  type AgentsAnswer,
  type PeerAnswer,
  type SendAnswer,
  type TeamAnswer,
} from "../messaging/sending.js"
import { unansweredCalls, type Ack, type Call } from "../shell/reports.js"
import { shorten } from "../text.js"
import type { HintFacts } from "../voice/hint.js"
import { backgroundOf } from "./background-shells.js"
import { gitBranch, gitCheckout } from "./branch.js"
import { GitStates } from "./git-state.js"
import {
  introduction,
  Introductions,
  unknownTo,
  type Caller,
  type Former,
} from "./introductions.js"
import type { Facts } from "./nudges.js"
import type { Bound, Record } from "./record.js"
import { shownCommand } from "./shown-command.js"
import { gitAncestry, stacksOf } from "./stacks.js"
import type { AgentSummary } from "./summary.js"
import type { Naming } from "./titles.js"
import { busiestFolders, currentCheckout, type Work } from "./work.js"

/** What the terminal manager tells of a terminal, for its agent to message others. */
export type PeerTerminal = {
  /** Its summary as the agent layer keeps it: what its host keeps, as its size, isn't read. */
  readonly summary: AgentSummary
  readonly naming: Naming
  readonly work: Work | null
  readonly activity: Activity | null
  /** The handle of the terminal whose agent opened it; null otherwise. */
  readonly openedBy: string | null
  /** What its agent said, through `describe`, its work waits on; absent for nothing. */
  readonly waitingFor?: Statement | undefined
}

/** What peers read of a terminal's record, as the terminal manager keeps it. */
export type PeerRecord = Pick<Record, "summary" | "naming" | "work" | "openedBy"> &
  Partial<Pick<Record, "waitingFor">> &
  Caller & {
    readonly bound: Pick<Bound, "activity"> | null
  }

/**
 * The terminal a record is, as peers read it: read through to the record, so what is read
 * after a wait, as for its branch, is the record's then.
 */
export const peerOf = (record: PeerRecord): PeerTerminal => ({
  get summary() {
    return record.summary
  },
  get naming() {
    return record.naming
  },
  get work() {
    return record.work
  },
  get activity() {
    return record.bound?.activity ?? null
  },
  get openedBy() {
    return record.openedBy
  },
  get waitingFor() {
    return record.waitingFor
  },
})

/** How many folders a terminal's work wrote in a lookup names. */
const workedMost = 5

/** A path inside a folder, relative to it ("." for the folder itself); undefined outside. */
const pathIn = (folder: string, path: string): string | undefined => {
  const within = relative(folder, path)
  return within.startsWith("..") || isAbsolute(within) ? undefined : within || "."
}

/**
 * The folders a terminal's work wrote in most, busiest first: inside one of its own
 * worktrees, named by its branch and the path in it, else inside its project, by the path
 * there; any other folder (a home folder, a scratchpad) left out before the most are taken.
 */
export const workedFolders = (
  folders: { readonly [folder: string]: number },
  project: string,
  worktrees: readonly Pick<OwnedWorktree, "path" | "branch">[],
): readonly string[] =>
  busiestFolders(folders, Number.POSITIVE_INFINITY)
    .flatMap(({ folder }) => {
      for (const { path, branch } of worktrees) {
        const within = pathIn(path, folder)
        if (within !== undefined) return [`${branch}: ${within}`]
      }
      const within = pathIn(project, folder)
      return within === undefined ? [] : [within]
    })
    .slice(0, workedMost)

const tooMany = { ok: false, reason: `Look up at most ${lookedMost} terminals at once.` } as const

export type PeersOptions = {
  readonly messaging: Messaging
  /** The running terminal whose shell's own token this is; undefined for any other. */
  readonly caller: (terminalId: string, token: string) => PeerRecord | undefined
  /** A terminal the runner holds, running or exited. */
  readonly terminal: (terminalId: string) => PeerRecord | undefined
  /** The running terminals of a session. */
  readonly running: (sessionId: string) => readonly PeerRecord[]
  /** The folder of the project a session belongs to, when one is known. */
  readonly projectFolder: (sessionId: string) => string | undefined
  /**
   * What the agent session bound in a terminal told the person, and how its turns ended,
   * from the report log; with `bodies`, what its reports said at length too.
   */
  readonly happenings: (terminalId: string, bodies: boolean) => readonly Happening[]
  /** The items one terminal's bar holds, oldest shown first (`CompanionItems.bar`). */
  readonly bar: (
    terminalId: string,
  ) => readonly Pick<CompanionItem, "kind" | "name" | "path" | "url" | "secret" | "shownAt">[]
  /** The git worktrees a terminal owns, oldest first, each with its branch's pull request. */
  readonly worktrees: (terminalId: string) => readonly {
    readonly path: string
    readonly branch: string
    readonly pullRequest?: PullRequest | undefined
    readonly commonDir?: string | undefined
    /** The commit it started from. */
    readonly base?: string | undefined
  }[]
  /** Whether the runner is stopping. */
  readonly stopping: () => boolean
  /** Keeps a caller's reports, which now hold what its session was shown (`Introductions`). */
  readonly save?: (caller: Caller) => void
  /**
   * When and under what title the terminal that last held the handle in the caller's
   * project closed before `before`, if History still keeps it.
   */
  readonly former?: (sessionId: string, handle: string, before: number) => Former | undefined
  /**
   * What the listing says of the host's load for a terminal, given the terminals of its
   * project and session (`HostWatch.listing`); undefined when the host is quiet.
   */
  readonly hostLoad?: (callerId: string, peers: readonly PeerRecord[]) => string | undefined
  /** The shipping gate's cards open in a terminal, oldest first; none without the gate. */
  readonly cards?: (terminalId: string) => readonly { readonly askedAt: number }[]
}

/**
 * What of a request's subject other agents may read. A permission's is often a command, an
 * address or a path, any of which may hold a secret in a form no rule can recognise, so
 * peers learn only its tool, never its subject.
 */
const shareable = (kind: Waiting["kind"], subject: string | null): string | null =>
  kind === "permission" ? null : subject

/**
 * The oldest request an agent waits on the person for, with how many wait after it: its
 * harness's, then the cards the shipping gate holds open for it (`request_permit`'s).
 */
export const waitingOf = (
  activity: Pick<Activity, "pending"> | null,
  cards: readonly { readonly askedAt: number }[] = [],
): Waiting | null => {
  const [oldest, ...rest] = asking(activity?.pending)
  if (oldest)
    return {
      kind: oldest.kind,
      tool: oldest.toolName,
      subject: shareable(oldest.kind, oldest.subject),
      more: rest.length + cards.length,
      since: oldest.askedAt,
    }
  const [card] = cards
  return card
    ? {
        kind: "permission",
        tool: "request_permit",
        subject: null,
        more: cards.length - 1,
        since: card.askedAt,
      }
    : null
}

/** How long a folder's git branch, or its checkout, is trusted once read, in milliseconds. */
const branchMs = 5_000

/**
 * What the terminal manager answers agents messaging each other, and the runner API about
 * their messages: it reads where each terminal is (its git checkout, branch and state) only
 * when an answer describes the terminals, and passes the rest to messaging.
 */
// How long a rostered terminal's former holder, as History said, is told before it is read again.
const formerReadMs = 60_000

export class TerminalPeers {
  /**
   * The terminal that held each rostered terminal's handle before, as History last said, for the
   * handle given at `givenAt`, and when it was read: the roster is told each second, History
   * reads a project's closed terminals, and the answer only changes as History forgets.
   */
  private readonly formers = new Map<
    string,
    { readonly givenAt: number; readonly at: number; readonly former: Former | undefined }
  >()
  /** Each folder's git branch, as last read, and when, so agents listing peers read few. */
  private readonly branches = new Map<
    string,
    { readonly branch: string | null; readonly at: number }
  >()
  /** The top of the git checkout each folder is in, as last read, and when. */
  private readonly checkouts = new Map<
    string,
    { readonly top: string | null; readonly at: number }
  >()
  /** Each checkout's commits ahead and uncommitted changes, read by `git status` now and then. */
  private readonly states: GitStates
  /** Reads whether a commit lies in a branch, for the work based on another's. */
  private readonly ancestry = gitAncestry()
  /** What each agent session was shown of the terminals it may call by handle. */
  private readonly introductions: Introductions

  constructor(
    private readonly options: PeersOptions,
    states?: GitStates,
  ) {
    this.states = states ?? new GitStates()
    this.introductions = new Introductions((caller) => options.save?.(caller))
  }

  /**
   * Notes that the caller's session was shown these terminals by name, as by a notice or the
   * result of opening one; a call to their handles then goes through (`unknownTo`).
   */
  introduce(terminalId: string, ...ids: readonly string[]): void {
    const caller = this.options.terminal(terminalId)
    if (caller) this.introductions.show(caller, ids)
  }

  /**
   * Why a call to these handles is refused this once: one resolves to a terminal given its
   * handle after the caller's session began, which the session was never shown, and another
   * terminal held that handle while the session ran, so the handle may name the one it knew. Undefined when none does; asking tells the
   * session of them, so the same call goes through next.
   */
  private strangers(caller: Caller, handles: readonly string[]): string | undefined {
    const knew = this.introductions.knew(caller)
    if (!knew) return undefined
    const now = Date.now()
    const told: string[] = []
    const ids: string[] = []
    const known: string[] = []
    for (const handle of handles) {
      // A send's recipient, wherever it reaches: in another session, or another project.
      const found = this.options.messaging.reach(caller.summary.id, handle)
      if (!found.ok) continue
      // On a linked runner, its roster says (`reused`); here, the terminal and History do.
      const { remote } = found
      const holder = remote ? undefined : this.options.terminal(found.terminalId)
      if (!remote && !holder) continue
      const givenAt = remote ? remote.givenAt : (holder?.summary.handleGivenAt ?? 0)
      const target = { id: found.terminalId, givenAt }
      if (!unknownTo(knew, target, (since) => this.exchanged(caller, target.id, since))) continue
      // A handle no terminal held while the session ran names only this one to it: there is
      // nothing to mistake it for, and never will be, so the session knows it from here. The
      // holder's project's History says, which is the caller's unless it named another.
      const former = remote
        ? remote.former
        : holder && this.options.former?.(holder.summary.sessionId, found.handle, givenAt)
      if (!former || former.closedAt <= knew.since) {
        known.push(target.id)
        continue
      }
      const title = remote ? remote.title : (holder?.summary.title ?? found.handle)
      const summary = remote ? remote.summary : (holder?.naming.summary ?? null)
      told.push(introduction(handle, { title, summary, givenAt }, former, now))
      ids.push(target.id)
    }
    if (known.length > 0) this.introductions.show(caller, known)
    if (ids.length === 0) return undefined
    this.introductions.show(caller, ids)
    return told.join("\n\n")
  }

  /**
   * Whether the caller and the terminal exchanged a message since `since`: one the caller
   * sent, or one delivered to it, which names the terminal by its handle at the time.
   */
  private exchanged(caller: Caller, terminalId: string, since: number): boolean {
    const { id, handle } = caller.summary
    const { threads } = this.options.messaging.list(id, handle)
    return threads.some(
      (thread) =>
        thread.peer.kind === "agent" &&
        thread.peer.terminalId === terminalId &&
        thread.messages.some((message) =>
          message.from.kind === "agent" && message.from.terminalId === id
            ? message.sentAt >= since
            : message.deliveredAt !== null && message.deliveredAt >= since,
        ),
    )
  }

  /** The caller's session is shown every other terminal of its project and session. */
  private listed(caller: Caller): void {
    this.introductions.show(
      caller,
      this.options.running(caller.summary.sessionId).map((peer) => peer.summary.id),
    )
  }

  /**
   * Sends another terminal's agent a message, as an agent asked through Novadeck's MCP
   * server: from the terminal and its agent session, never a name the model passes. A
   * call without the shell's own token learns nothing more.
   */
  async send(call: Call): Promise<SendAnswer | TeamAnswer> {
    const { messaging } = this.options
    const caller = this.options.caller(call.terminalId, call.token)
    if (!caller) return unansweredCalls.send
    const stranger = this.strangers(caller, namedHandles(call.request))
    if (stranger) return { ok: false, reason: stranger }
    // Where `to` is a handle there, nothing needs describing: no branches or plans read.
    if (!messaging.describes(call.terminalId, call.request))
      return messaging.remote.settled(messaging.sendAny(call.terminalId, call.request))
    const about = await this.whereabouts(caller.summary.sessionId)
    return messaging.remote.settled(
      messaging.sendAny(call.terminalId, call.request, (id) => about.get(id)),
    )
  }

  /**
   * This runner's agents as a link's roster lists them (`link.roster`), in every project:
   * what `agents` says of each, read from the records alone, as the roster is read each
   * second; durations in seconds.
   */
  roster(now = Date.now()): readonly LinkedAgent[] {
    const rostered = this.options.messaging.remote.rostered()
    const listed = new Set(rostered.map((each) => each.terminalId))
    for (const terminalId of this.formers.keys())
      if (!listed.has(terminalId)) this.formers.delete(terminalId)
    return rostered.flatMap(({ asleep, untrusted, ...entry }) => {
      const record = this.options.terminal(entry.terminalId)
      if (!record) return []
      const terminal = peerOf(record)
      const { summary, activity } = terminal
      const busy = activity?.state === "working" || summary.shellCommand != null
      const since = summary.activity?.lastTurn?.at ?? activity?.turnAt ?? summary.lastTurnAt ?? null
      const waiting = asleep ? null : waitingOf(activity, this.options.cards?.(entry.terminalId))
      const signIn = summary.startup?.screen === "sign-in"
      // A handle another terminal held: what the reuse guard on the other runner reads.
      const givenAt = summary.handleGivenAt ?? 0
      const former = givenAt > 0 ? this.formerOf(summary, entry.handle, givenAt, now) : undefined
      return [
        {
          ...entry,
          ...(summary.nova === true && { nova: true as const }),
          ...(untrusted && { untrusted: true as const }),
          title: summary.titleSource.kind === "default" ? null : shorten(summary.title, 80),
          summary: terminal.naming.summary === null ? null : shorten(terminal.naming.summary, 200),
          state: entry.agent ? (asleep ? "asleep" : busy ? "busy" : "idle") : null,
          for: since === null ? null : Math.max(0, (now - since) / 1000),
          waiting: waiting
            ? {
                kind: waiting.kind === "question" ? "question" : "approval",
                subject: shorten(waiting.subject ?? "", 200),
              }
            : signIn && !asleep
              ? { kind: "sign-in", subject: "" }
              : null,
          waitingFor: record.waitingFor ? shorten(record.waitingFor.text, 200) : null,
          ...(former && {
            reused: {
              given: Math.max(0, (now - givenAt) / 1000),
              ago: Math.max(0, (now - former.closedAt) / 1000),
              title: shorten(former.title, 80),
            },
          }),
        },
      ]
    })
  }

  /** The terminal that held a rostered terminal's handle before it, read again each minute. */
  private formerOf(
    summary: { readonly id: string; readonly sessionId: string },
    handle: string,
    givenAt: number,
    now: number,
  ): Former | undefined {
    const kept = this.formers.get(summary.id)
    if (kept && kept.givenAt === givenAt && now - kept.at < formerReadMs && now >= kept.at)
      return kept.former
    const former = this.options.former?.(summary.sessionId, handle, givenAt)
    this.formers.set(summary.id, { givenAt, at: now, former })
    return former
  }

  /**
   * The other terminals in the caller's project and session, each described by what
   * Novadeck knows of it, and the caller's messages yet to arrive; or the terminals it
   * names by handle, each looked up whole, a handle checked as `send` checks it.
   */
  async agents(call: Call): Promise<AgentsAnswer> {
    const caller = this.options.caller(call.terminalId, call.token)
    if (!caller) return unansweredCalls.agents
    const handles = lookedHandles(call.request)
    if (handles.length > lookedMost) return tooMany
    const stranger = this.strangers(caller, handles)
    if (stranger) return { ok: false, reason: stranger }
    // A lookup quotes reports at length, as `team` does.
    // What it lists beyond the caller's session, as `in` or an address names, is described too.
    const shown = this.options.messaging.beyond(call.terminalId, call.request)
    // A linked runner's terminals have no record here: they are shown, not described.
    const beyond = shown.flatMap((id) => this.options.terminal(id) ?? [])
    const about = await this.whereabouts(caller.summary.sessionId, handles.length > 0, beyond)
    const answer = this.options.messaging.agents(
      call.terminalId,
      (id) => about.get(id),
      call.request,
    )
    // A lookup shows only the terminals it names, which `strangers` introduced; its
    // refusal of a handle shows them all, as the listing does. A project's listing shows its
    // terminals.
    const place = placeOf(call.request)
    if (place === undefined && (handles.length === 0 || !answer.ok)) this.listed(caller)
    if (shown.length > 0 && handles.length === 0) this.introductions.show(caller, shown)
    if (handles.length > 0 || !answer.ok || place !== undefined) return answer
    const host = this.options.hostLoad?.(
      call.terminalId,
      this.options.running(caller.summary.sessionId),
    )
    return host === undefined ? answer : { ok: true, text: `${answer.text}\n\n${host}` }
  }

  /**
   * The caller's team in its project and session, each member described as `agents`
   * describes it, with what happened since the caller last asked.
   */
  async team(call: Call): Promise<AgentsAnswer> {
    const caller = this.options.caller(call.terminalId, call.token)
    if (!caller) return unansweredCalls.team
    const about = await this.whereabouts(caller.summary.sessionId, true)
    this.listed(caller)
    return this.options.messaging.team(call.terminalId, (id) => about.get(id), call.request)
  }

  /**
   * The terminal an agent named by its handle, among the other running terminals of its
   * project and session, as `send` finds its recipient, with the agent running there; or
   * why none is, with every terminal there described, as `send` refuses an unknown handle.
   */
  async target(caller: PeerTerminal, to: string): Promise<PeerAnswer> {
    const { messaging } = this.options
    const found = messaging.peer(caller.summary.id, to)
    // Where `to` is a handle there, nothing needs describing: no branches or plans read. Only
    // such a handle is guarded: one elsewhere, as on a linked runner, can't be called again.
    if (found.ok) {
      const record = this.options.terminal(caller.summary.id)
      const stranger = record && this.strangers(record, [to])
      return stranger ? { ok: false, reason: stranger } : found
    }
    const about = await this.whereabouts(caller.summary.sessionId)
    return messaging.peer(caller.summary.id, to, (id) => about.get(id))
  }

  /** A hook printed what a lease delivered; one without the shell's own token is ignored. */
  acknowledge(ack: Ack): void {
    if (this.options.caller(ack.terminalId, ack.token))
      this.options.messaging.acknowledge(ack.terminalId, ack.leaseId)
  }

  /** A terminal's threads and messages with their states. */
  messages(terminalId: string): TerminalMessages {
    if (this.options.stopping()) throw new DomainError("CLOSING")
    const terminal = this.options.terminal(terminalId)
    if (!terminal) throw new DomainError("TERMINAL_NOT_FOUND")
    return this.options.messaging.list(terminalId, terminal.summary.handle)
  }

  /** What a terminal's rings and deliveries say after sequence `since`. */
  rings(terminalId: string, since: number): TerminalRings {
    if (this.options.stopping()) throw new DomainError("CLOSING")
    if (!this.options.terminal(terminalId)) throw new DomainError("TERMINAL_NOT_FOUND")
    return this.options.messaging.rings(terminalId, since)
  }

  /** Pauses messaging across the whole runner, or resumes it. */
  pause(paused: boolean): void {
    if (this.options.stopping()) throw new DomainError("CLOSING")
    this.options.messaging.pause(paused)
  }

  /** Releases a held thread, and its pair's other held threads. */
  release(thread: string): void {
    if (this.options.stopping()) throw new DomainError("CLOSING")
    this.options.messaging.release(thread)
  }

  /** Stops a thread: its messages not yet delivered are gone, and nothing continues it. */
  stop(thread: string): void {
    if (this.options.stopping()) throw new DomainError("CLOSING")
    this.options.messaging.stop(thread)
  }

  /**
   * What Novadeck knows of each running terminal in a session beyond its agent's hooks:
   * its title and its agent's summary; the git checkout its agent works in now, with its
   * branch, commits ahead and uncommitted changes; when its agent's turn last started or
   * ended; what it waits on; the background shells its agent started; what its agent session
   * told the person; and what its shell runs.
   * A report's body is read only with `bodies`, as `team` quotes it.
   */
  private async whereabouts(
    sessionId: string,
    bodies = false,
    beyond: readonly PeerRecord[] = [],
  ): Promise<Map<string, Whereabouts>> {
    // Read once, and only where a `done` needs it.
    let delivered: ReadonlyMap<string, number> | undefined
    const running = this.options.running(sessionId)
    const records = [
      ...running,
      ...beyond.filter((record) => !running.some((each) => each.summary.id === record.summary.id)),
    ]
    const entries = await Promise.all(
      records.map(peerOf).map(async (terminal) => {
        const { cwd, activity } = terminal.summary
        // Where its agent works now, when that is another checkout than its terminal's.
        const now = terminal.activity ? await this.current(terminal.work, cwd) : null
        const happenings = this.options.happenings(terminal.summary.id, bodies)
        const owned = await this.owned(terminal.summary.id)
        const done = happenings.findLast((each) => each.kind === "done")
        const where: Whereabouts = {
          ...(terminal.summary.nova === true && { nova: true }),
          // Its session's default title ("Terminal") says nothing of it, so no listing names it.
          title: terminal.summary.titleSource.kind === "default" ? null : terminal.summary.title,
          summary: terminal.naming.summary,
          git: await this.git(now ?? cwd),
          working: activity?.state === "working" || terminal.summary.shellCommand != null,
          // A sleeper has no process to tell: its summary keeps when its last turn ended.
          since: activity?.lastTurn?.at ?? terminal.activity?.turnAt ?? terminal.summary.lastTurnAt,
          waiting: waitingOf(terminal.activity, this.options.cards?.(terminal.summary.id)),
          waitsOn: activity?.waiting ? waitsOnNote(activity.waiting, Date.now()) : null,
          startup: terminal.summary.startup?.screen ?? null,
          happenings,
          standing:
            done !== undefined &&
            standingDone(
              { tell: null, done: { subject: "", at: done.at } },
              terminal.work?.personAt,
              (delivered ??= this.options.messaging.deliveredAt()).get(terminal.summary.id) ?? null,
            ) !== null,
          background: backgroundOf(activity, Date.now()),
          // A sleeper's bar is read too; `peerOf` shows it only for an agent that runs.
          shown: this.options.bar(terminal.summary.id).map((item) => ({
            kind: item.kind,
            label: shownLabel(item, this.options.projectFolder(terminal.summary.sessionId)),
            secret: item.secret,
            at: item.shownAt,
          })),
          worktrees: owned,
          waitingFor: terminal.waitingFor ?? null,
          folders: workedFolders(
            terminal.work?.folders ?? {},
            this.options.projectFolder(terminal.summary.sessionId) ?? cwd,
            owned,
          ),
          shell: {
            running: terminal.summary.busy,
            command: terminal.summary.busy ? shownCommand(terminal.summary.process?.argv) : null,
          },
          model: terminal.summary.telemetry?.model ?? null,
          effort: terminal.summary.telemetry?.effort ?? null,
        }
        return [terminal.summary.id, where] as const
      }),
    )
    // Whose work is based on whose: read across the terminals once all are known.
    // Work based on work is the caller's session's, as its listing says it.
    const stacks = await stacksOf(
      running.map((terminal) => ({
        terminalId: terminal.summary.id,
        handle: terminal.summary.handle,
        worktrees: entries.find(([id]) => id === terminal.summary.id)?.[1].worktrees ?? [],
      })),
      this.ancestry,
    )
    return new Map(
      entries.map(([id, where]) => [id, { ...where, stacks: stacks.get(id) ?? [] }] as const),
    )
  }

  /** The worktrees a terminal owns with their states, as last read (see `GitStates`). */
  private owned(terminalId: string): Promise<OwnedWorktree[]> {
    return Promise.all(
      this.options
        .worktrees(terminalId)
        .map(async ({ path, branch, pullRequest, commonDir, base }) => {
          const gone = !existsSync(path)
          const state = gone ? null : await this.states.of(path)
          // Only a home that isn't the repository's main is a key, and is said.
          const home = gone ? undefined : (await keysOfBranch(path, branch)).home
          return {
            path,
            branch,
            gone,
            state,
            commonDir,
            base,
            ...(home !== undefined && { home }),
            ...(pullRequest && { pullRequest }),
          }
        }),
    )
  }

  /**
   * The git checkout a folder is in, as listings name it: its top folder's name, its
   * branch, and its state as last read (see `GitStates`); null outside a checkout.
   */
  private async git(folder: string): Promise<Git | null> {
    const top = await this.checkout(folder)
    if (top === null) return null
    const [branch, state] = await Promise.all([this.branch(folder), this.states.of(top)])
    return { repo: basename(top), branch, state }
  }

  /**
   * What tells whether a terminal's work drifted from where its agent last described it: its root's own
   * plan's title (never a subagent's), the folder it writes in most, and its git branch.
   */
  async facts(terminal: PeerTerminal): Promise<Facts> {
    const [branch, plan] = await Promise.all([
      this.branch(terminal.summary.cwd),
      this.plan(terminal, true),
    ])
    const [main] = busiestFolders(terminal.work?.folders ?? {}, 1)
    return { plan, folder: main?.folder ?? null, branch }
  }

  /**
   * What a terminal's dictation hint is made of, but its project's name: its folder and
   * git branch, the folders its work wrote in most, as paths inside its project (or its
   * own folder, without one), and the names of the files `shown` in its bar, then of
   * those its work wrote in last. Only what is inside counts, and never a file that may
   * hold secrets, judged by the person's environment `env`; the runner's own when omitted.
   */
  async hint(
    terminal: PeerTerminal,
    shown: readonly Pick<CompanionItem, "kind" | "path" | "secret">[],
    env?: NodeJS.ProcessEnv,
  ): Promise<Omit<HintFacts, "project" | "handles">> {
    const { cwd, sessionId } = terminal.summary
    const base = this.options.projectFolder(sessionId) ?? cwd
    const inside = (path: string): string | undefined => {
      const within = relative(base, path)
      return within.startsWith("..") || isAbsolute(within) ? undefined : within
    }
    const files = [
      ...shown.flatMap((item) => (item.kind === "file" && !item.secret && item.path) || []),
      ...(terminal.work?.files ?? []),
    ]
    const held = secrets(env)
    return {
      cwd,
      branch: await this.branch(cwd),
      folders: busiestFolders(terminal.work?.folders ?? {})
        .map(({ folder }) => inside(folder))
        .filter((path) => path !== undefined),
      files: files.filter((path) => inside(path) && !held(path)).map((path) => basename(path)),
    }
  }

  /**
   * The title of the terminal's agent's current plan, the root's or else, unless `own`,
   * the latest; null without one.
   */
  private async plan(terminal: PeerTerminal, own = false): Promise<string | null> {
    const plans = terminal.activity?.plans ?? []
    const plan = plans.find(({ actor }) => actor === null) ?? (own ? undefined : plans.at(-1))
    const title = plan ? await planTitle(plan.source) : undefined
    return title === undefined ? null : shorten(title, 120)
  }

  /**
   * The git checkout a terminal's agent works in now, from its latest tool calls (see
   * `currentCheckout`), when it is another than the one its terminal's folder is in; null
   * when it is the same, or nothing tells.
   */
  private async current(work: Work | null, cwd: string): Promise<string | null> {
    const places = work?.places ?? []
    if (places.length === 0) return null
    const folders = [...new Set([cwd, ...places])]
    const tops = new Map(
      await Promise.all(
        folders.map(async (folder) => [folder, await this.checkout(folder)] as const),
      ),
    )
    return currentCheckout(places, (folder) => tops.get(folder) ?? null, tops.get(cwd) ?? null)
  }

  /**
   * The top of the git checkout a terminal works in: where its agent works now when that is
   * another than its folder's (`current`), else its folder's; null outside any. Without an
   * agent bound its folder is all there is to go by.
   */
  async workingCheckout(cwd: string, work: Work | null, agent: boolean): Promise<string | null> {
    return (agent ? await this.current(work, cwd) : null) ?? (await this.checkout(cwd))
  }

  /** The top of the git checkout a folder is in, read again once a few seconds old. */
  private async checkout(folder: string): Promise<string | null> {
    const known = this.checkouts.get(folder)
    if (known && Date.now() - known.at < branchMs) return known.top
    const top = await gitCheckout(folder)
    if (this.checkouts.size > 256) this.checkouts.clear()
    this.checkouts.set(folder, { top, at: Date.now() })
    return top
  }

  /** The git branch checked out in a folder, read again once what was read is a few seconds old. */
  private async branch(cwd: string): Promise<string | null> {
    const known = this.branches.get(cwd)
    if (known && Date.now() - known.at < branchMs) return known.branch
    const branch = await gitBranch(cwd)
    if (this.branches.size > 256) this.branches.clear()
    this.branches.set(cwd, { branch, at: Date.now() })
    return branch
  }
}
