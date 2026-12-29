import { basename, isAbsolute, relative } from "node:path"

import type { PullRequest } from "@novadeck/forges"
import type { AgentActivity, AgentName, CompanionItem, StartupScreen } from "@novadeck/protocol"
import { redact } from "@novadeck/secrets"

import { isLoopback } from "../config.js"
import { wakeGraceMs } from "../harnesses/waits.js"
import type { GitState } from "../terminals/git-state.js"
import { mention } from "../terminals/handles.js"
import { cut, shorten } from "../text.js"
import { checksLine, pullsOf, statedLine, type Stack, type Statement } from "./coordination.js"
import {
  address,
  agentLabel,
  agentLabelOf,
  clock,
  holdOf,
  isNotice,
  type Message,
} from "./messages.js"

/**
 * What the terminal manager knows of a terminal beyond messaging: its title; the summary its
 * own agent gave of its work; the git checkout its agent works in; when its agent's turn
 * last started or ended; what it waits on; what its agent session told the person and how
 * its turns ended; and, for a plain shell, what runs there.
 */
export type Whereabouts = {
  /** Whether its agent is Nova, as its summary says. */
  readonly nova?: boolean
  readonly title: string | null
  readonly summary: string | null
  /** The git checkout its agent works in now (see `Git`); null outside one. */
  readonly git: Git | null
  /** Whether its agent works, as its terminal shows: a turn, what it left running, or a shell-mode command. */
  readonly working: boolean
  /** When its agent's latest turn started, or ended once it has; null before one. */
  readonly since: number | null
  /** What its agent waits on the person for, if anything; null otherwise. */
  readonly waiting: Waiting | null
  /** What its idle agent waits on to wake it, if anything: see `Peer.waitsOn`. */
  readonly waitsOn: string | null
  /** Which of its screens holds the agent expected there for the person, if one does. */
  readonly startup: StartupScreen | null
  /** What its agent session told the person and how its turns ended, oldest first. */
  readonly happenings: readonly Happening[]
  /** Whether the latest `done` of its agent session still stands (see `standingDone`). */
  readonly standing: boolean
  /** Whether a program runs in its shell besides the prompt, and that program as shown. */
  readonly shell: Shell
  /** The background shells its agent started that run, or failed lately; null for none. */
  readonly background: Background | null
  /** What its terminal's bar holds, as a listing may name it (see `Shown`); oldest first. */
  readonly shown: readonly Shown[]
  /** The git worktrees it owns, oldest first (see `OwnedWorktree`); empty for none. */
  readonly worktrees: readonly OwnedWorktree[]
  /** The folders its work wrote in most, inside its project, busiest first; for a lookup. */
  readonly folders?: readonly string[]
  /** What its agent said, through `describe`, its work waits on; null or absent for nothing. */
  readonly waitingFor?: Statement | null
  /** The terminals whose work its worktrees' work is based on (see `Stack`); absent for none. */
  readonly stacks?: readonly Stack[]
  /** The model its agent runs on, as telemetry reports it; null before it starts or when unknown. */
  readonly model?: string | null
  /** The effort level its agent runs at, as telemetry reports it; null before or when unknown. */
  readonly effort?: string | null
}

/**
 * A git worktree Novadeck tracks that a terminal owns, as listings name it: its folder, its
 * branch, and its `GitState`, null while unknown; `gone` when its folder is no longer there.
 */
export type OwnedWorktree = {
  readonly path: string
  readonly branch: string
  readonly state: GitState | null
  readonly gone: boolean
  /** Its branch's pull request, where a forge found one. */
  readonly pullRequest?: PullRequest | undefined
  /** Its repository's git common dir and the commit it started from, where known. */
  readonly commonDir?: string | undefined
  readonly base?: string | undefined
  /** The branch its work belongs on, where that isn't the repository's main. */
  readonly home?: string | undefined
}

/**
 * An agent's background shells as a listing shows them: the running ones, newest first
 * (the first few, and how many more), and the ones that failed lately. Each is named
 * safely (see `shellName`), never by its raw command.
 */
export type Background = {
  readonly running: readonly { readonly name: string; readonly since: number }[]
  readonly moreRunning: number
  readonly ended: readonly { readonly name: string; readonly code: number; readonly at: number }[]
}

/**
 * An item open on a terminal's bar, as listings name it: its kind, a short name that gives
 * away no secret (see `shownLabel`), whether it may hold secrets, and when it was shown.
 */
export type Shown = {
  readonly kind: CompanionItem["kind"]
  readonly label: string
  readonly secret: boolean
  readonly at: number
}

/**
 * The git checkout an agent works in, as listings name it: the checkout's folder name as its
 * repository (a uberepo task's worktree is named after its repository), its branch, and
 * its `GitState`, null while unknown.
 */
export type Git = {
  readonly repo: string
  readonly branch: string | null
  readonly state: GitState | null
}

/** A plain shell's program: whether one runs besides the prompt, and its command as shown. */
export type Shell = { readonly running: boolean; readonly command: string | null }

/** A report an agent gave the person through `tell` or `done`: its subject, and when. */
export type Report = { readonly subject: string; readonly at: number }

/** An agent session's latest `tell` and latest `done`, each null before one. */
export type Reports = { readonly tell: Report | null; readonly done: Report | null }

/**
 * What an agent session told the person, or how one of its turns ended, as the report log
 * keeps it and `team` lists it: a `tell` (`update`) or `done` report, an ask, or a finished
 * turn with the start of its reply (or its error, failed).
 */
export type Happening =
  | {
      readonly kind: "update" | "done"
      readonly at: number
      readonly subject: string
      /** What it said at length; null where it was not read (see `read`). */
      readonly body: string | null
      /** Reads its body from the store when called, for the listing that quotes it (`team`). */
      readonly read?: () => string
      /** The pull request link it gave, found as it was written (see `pullRequestIn`). */
      readonly pr: string | null
    }
  | {
      readonly kind: "asked"
      readonly at: number
      readonly subject: string
      /** Its Inbox entry's id, where the log knows it. */
      readonly id?: string
      /** Whether it is still open in the Inbox, waiting for the person's answer. */
      readonly open?: boolean
    }
  | {
      readonly kind: "turn"
      readonly at: number
      /** When the turn started; null where Novadeck didn't see it, as after a restart. */
      readonly from: number | null
      readonly outcome: "completed" | "failed"
      readonly text: string | null
    }

/**
 * A request waiting on the person, as listing it shows: its kind, the tool it is about, a
 * short subject (a command, a file, a question), and how many more wait behind it.
 */
export type Waiting = {
  readonly kind: "permission" | "question" | "plan"
  readonly tool: string
  readonly subject: string | null
  readonly more: number
  /** When the oldest of them was asked; null where that isn't known. */
  readonly since: number | null
}

/** Whereabouts by terminal; undefined for one the manager can't tell of. */
export type About = (terminalId: string) => Whereabouts | undefined

/**
 * A terminal another can message, and what tells an agent which it is, all of it Novadeck's
 * own knowledge but the summary its own agent gave: its handle; the agent bound there, or
 * expected; its title; its state and since when; what it waits on; who leads it; the git
 * checkout it works in and the latest pull request its agent reported; for a plain shell,
 * what runs there; and what its agent session told the person.
 */
export type Peer = {
  readonly terminalId: string
  readonly handle: string
  readonly agent: AgentName | null
  /** Its agent is Nova, which its lines call by that name. */
  readonly nova?: true
  /** The agent it was opened to run, which messages may already be sent to, before it binds. */
  readonly expecting: AgentName | null
  /**
   * The agent whose prompt shows there with no session bound, but whose hooks Novadeck
   * can't run there until the person trusts them (Codex's `/hooks`): nothing can deliver.
   */
  readonly untrusted: AgentName | null
  /** Which of its screens holds the expected agent for the person; its work waits on them. */
  readonly startup: StartupScreen | null
  readonly title: string | null
  /** What its own agent said it works on, through `describe`. */
  readonly summary: string | null
  readonly state: "busy" | "idle" | "asleep" | null
  /**
   * Why its asleep agent can't be woken now, as its harness not connected, or an idle one
   * can't be rung, as its terminal shows no session: messages to it wait until it can be.
   */
  readonly stuck?: string
  /**
   * Since when it is busy or idle: its latest turn's start, or its end. When it is asleep,
   * when its last turn ended.
   */
  readonly since: number | null
  /** What its agent waits on the person for; its work is blocked until they answer. */
  readonly waiting: Waiting | null
  /**
   * What its idle agent waits on to wake it, with no word from anyone: its job's own
   * description, cut short, or "a job it started" where it gave none (never its command,
   * which may carry a secret), and how many more; or a wake-up it set.
   */
  readonly waitsOn: string | null
  /**
   * The background shells its agent started that run, or failed lately, named safely;
   * null for none, and for an asleep agent, which runs no process.
   */
  readonly background: Background | null
  /**
   * The items open on its bar, oldest first; empty for none, for an asleep agent (its
   * dev server's page is gone with its process), and for a plain shell.
   */
  readonly shown: readonly Shown[]
  /** The handle of the terminal that leads it now: running, and in its session; else null. */
  readonly lead: string | null
  readonly git: Git | null
  /** The worktrees it owns; empty for none, and for a plain shell. */
  readonly worktrees: readonly OwnedWorktree[]
  /** The folders its work wrote in most, inside its project; empty for none or a plain shell. */
  readonly folders: readonly string[]
  /** The latest pull request link its agent gave in a `tell` or `done`; null without one. */
  readonly pr: string | null
  /** What runs in a terminal with no agent there or expected; null for an agent's. */
  readonly shell: Shell | null
  readonly happenings: readonly Happening[]
  /** Whether the latest `done` in its happenings still stands (see `standingDone`). */
  readonly standing: boolean
  /** What its agent said its work waits on, through `describe`; absent for nothing. */
  readonly waitingFor?: Statement | null
  /** The terminals whose work its work is based on; absent for none. */
  readonly stacks?: readonly Stack[]
  /** The model its agent runs on, as telemetry reports it; null before it starts or when unknown. */
  readonly model: string | null
  /** The effort level its agent runs at, as telemetry reports it; null before or when unknown. */
  readonly effort: string | null
}

/**
 * The `done` of an agent session that still stands: its latest, read or not, unless the
 * person's prompt or a message delivered to the agent came after it and gave it more to do.
 * The one rule behind the terminal summary's `reported`.
 */
export const standingDone = (
  reports: Reports | undefined,
  personAt: number | undefined,
  deliveredAt: number | null,
): Report | null => {
  const since = Math.max(personAt ?? 0, deliveredAt ?? 0)
  return reports?.done && reports.done.at > since ? reports.done : null
}

/**
 * When the latest message delivered to a terminal was delivered, a peer's or the person's,
 * never one of Novadeck's own notices, which give its agent nothing to do; null before one.
 */
export const deliveredTo = (messages: Iterable<Message>, terminalId: string): number | null => {
  let last: number | null = null
  for (const message of messages) {
    const { to, deliveredAt } = message
    if (to.terminalId !== terminalId || deliveredAt === null || isNotice(message)) continue
    if (last === null || deliveredAt > last) last = deliveredAt
  }
  return last
}

/** `deliveredTo` for every terminal, in one pass over the messages. */
export const deliveredToAll = (messages: Iterable<Message>): ReadonlyMap<string, number> => {
  const last = new Map<string, number>()
  for (const message of messages) {
    const { to, deliveredAt } = message
    if (deliveredAt === null || isNotice(message)) continue
    if ((last.get(to.terminalId) ?? -Infinity) < deliveredAt) last.set(to.terminalId, deliveredAt)
  }
  return last
}

/** A pull request or merge request's address, as an agent reports one. */
const pullRequest = /\bhttps?:\/\/[^\s<>"'`()[\]]+\/(?:pull|pulls|merge_requests)\/\d+/g

/** The last pull request link in a report's text; null without one. */
export const pullRequestIn = (text: string): string | null => {
  const found = [...text.matchAll(pullRequest)].at(-1)
  return found ? cut(found[0], 300) : null
}

/**
 * The latest pull request link an agent session gave in a `tell` or `done`; null without
 * one. The log found it when the report was made, so no body is read for it.
 */
export const reportedPullRequest = (happenings: readonly Happening[]): string | null => {
  for (const happening of happenings.toReversed())
    if ((happening.kind === "update" || happening.kind === "done") && happening.pr)
      return happening.pr
  return null
}

/** A peer, from what messaging knows of it and the manager's whereabouts. */
export const peerOf = (input: {
  readonly terminalId: string
  readonly handle: string
  readonly agent: AgentName | null
  readonly expecting: AgentName | null
  readonly untrusted?: AgentName | null
  /** Whether no process runs there: its agent's session rests, and a message wakes it. */
  readonly asleep?: boolean
  /** Why its asleep agent can't be woken now, if it can't. */
  readonly stuck?: string | undefined
  readonly busy: boolean
  readonly where: Whereabouts | undefined
  /** Its running lead's handle; null when it has none, or the terminal that leads it is gone. */
  readonly lead: string | null
}): Peer => {
  const { where, agent } = input
  const untrusted = agent ? null : (input.untrusted ?? null)
  const expecting = agent || untrusted ? null : input.expecting
  const happenings = agent ? (where?.happenings ?? []) : []
  return {
    terminalId: input.terminalId,
    handle: input.handle,
    agent,
    ...(agent === "pi" && where?.nova === true && { nova: true as const }),
    expecting,
    untrusted,
    // A session's only mark is its prompt saying it isn't signed in.
    startup: untrusted
      ? null
      : agent
        ? where?.startup === "sign-in" && !input.asleep
          ? "sign-in"
          : null
        : (where?.startup ?? null),
    title: where?.title ?? null,
    summary: where?.summary ?? null,
    state: agent ? (input.asleep ? "asleep" : input.busy ? "busy" : "idle") : null,
    ...(agent && input.stuck !== undefined && { stuck: input.stuck }),
    since: agent ? (where?.since ?? null) : null,
    waiting: agent && !input.asleep ? (where?.waiting ?? null) : null,
    waitsOn: agent && !input.busy && !input.asleep ? (where?.waitsOn ?? null) : null,
    background: agent && !input.asleep ? (where?.background ?? null) : null,
    shown: agent && !input.asleep ? (where?.shown ?? []) : [],
    lead: input.lead,
    git: where?.git ?? null,
    worktrees: agent ? (where?.worktrees ?? []) : [],
    folders: agent ? (where?.folders ?? []) : [],
    pr: reportedPullRequest(happenings),
    shell: agent || expecting || untrusted ? null : (where?.shell ?? null),
    happenings,
    standing: agent ? (where?.standing ?? false) : false,
    waitingFor: agent ? (where?.waitingFor ?? null) : null,
    stacks: agent ? (where?.stacks ?? []) : [],
    model: agent ? (where?.model ?? null) : null,
    effort: agent ? (where?.effort ?? null) : null,
  }
}

/**
 * Text an agent or the person wrote, as a listing shows it: one line, cut short, so it can
 * never begin a line of its own that reads as Novadeck's.
 */
export const flat = (text: string, max: number): string => shorten(text, max)

/** How long ago a moment was, in words. */
export const ago = (at: number, now: number): string => {
  const minutes = Math.round((now - at) / 60_000)
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`
}

/** How long since a moment, in words: "6 min". */
const span = (since: number, now: number): string => {
  const minutes = Math.floor((now - since) / 60_000)
  if (minutes < 1) return "under a minute"
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  return hours < 48 ? `${hours} h` : `${Math.floor(hours / 24)} days`
}

/** How long since a moment, in words: "for 6 min". */
export const lasted = (since: number, now: number): string => `for ${span(since, now)}`

/** Who is reading a listing: its handle, and the handle of the terminal that leads it. */
export type Viewer = { readonly handle: string; readonly lead: string | null }

/** How a peer relates to its reader, by who leads whom now. */
export type Relation = "your lead" | "your teammate" | "led by you" | "peer"

/**
 * How a peer relates to the reader, from the running leads only: the reader's lead, led by
 * the same lead as the reader, led by the reader, or any other agent. A plain shell has none.
 */
export const relationOf = (peer: Peer, viewer: Viewer): Relation | null => {
  if (!peer.agent && !peer.expecting && !peer.untrusted) return null
  if (peer.handle === viewer.lead) return "your lead"
  if (peer.lead !== null && peer.lead === viewer.handle) return "led by you"
  if (peer.lead !== null && peer.lead === viewer.lead) return "your teammate"
  return "peer"
}

/** How long a question's or plan's subject shows in `agents`, in characters; `team` shows more. */
const waitingChars = 80
const fullWaitingChars = 600

/**
 * What a request waiting on the person is: its kind and subject, whole in `team`, never
 * more; a permission's subject never shows (see `waitingOf`).
 */
const waitingNote = (
  { kind, tool, subject, more, since }: Waiting,
  now: number,
  full: boolean,
): string => {
  const shown = subject && flat(subject, full ? fullWaitingChars : waitingChars)
  const what =
    kind === "permission"
      ? `permission to use ${tool}`
      : kind === "question"
        ? `a question${shown ? `: ${shown}` : ""}`
        : `approval of its plan${shown ? `: ${shown}` : ""}`
  const long = since === null ? "" : ` ${lasted(since, now)}`
  return `waiting on the user${long}: ${what}${more > 0 ? ` (and ${more} more)` : ""}`
}

/**
 * What an idle agent waits on, shortly, at `now`: a job still within its timeout, or a
 * wake-up not long past; null when nothing is left to wake it. Its own words only: a
 * command may carry a secret (`KEY=… cmd`), as a permission's subject may, so peers never
 * read one.
 */
export const waitsOnNote = (
  waiting: NonNullable<AgentActivity["waiting"]>,
  now: number,
): string | null => {
  const [first, ...rest] = waiting.jobs.filter(({ until }) => until === null || until > now)
  const wake = waiting.wake && waiting.wake.at + wakeGraceMs > now ? waiting.wake : null
  const more = rest.length > 0 ? ` (and ${rest.length} more)` : ""
  if (first)
    return `${first.description ? shorten(first.description, 80) : "a job it started"}${more}`
  return wake ? `a wake-up it set${wake.reason ? `: ${shorten(wake.reason, 80)}` : ""}` : null
}

/**
 * Why nothing can deliver to an agent whose hooks Novadeck can't run where it runs: Codex's
 * aren't trusted yet, or the person's own settings turned them, or Novadeck's plugin, off.
 */
export const untrustedNote = (agent: AgentName): string =>
  agent === "codex"
    ? `${agentLabel(agent)} runs there, but Novadeck's hooks aren't trusted for it yet ` +
      "(the user can trust them with /hooks)"
    : `${agentLabel(agent)} runs there, but Novadeck's hooks are off for it in the user's ` +
      `settings (${agent === "claude" ? "disableAllHooks, or Novadeck's plugin disabled" : "Novadeck's plugin disabled"})`

/**
 * A send's refusal for an agent on a linked runner, `word`, whose hooks aren't trusted there:
 * as for one here, by its harness where this build knows it.
 */
export const untrustedThere = (named: string, agent: AgentName | null, word: string): string =>
  `${named} has no agent Novadeck can deliver to: ` +
  `${agent ? untrustedNote(agent) : `its hooks aren't trusted on ${word}`}.`

/** That a terminal's own session never bound, so replies can't reach it. */
export const unboundNote =
  "Novadeck hasn't seen this terminal's own agent session, so replies can't reach you " +
  "until Novadeck's hooks run here (in Codex, trust them with /hooks)."

/** What `agents` says once of every agent asleep there, where `team` says it on each line. */
export const asleepNote = "(Asleep: no process runs there; a message wakes it.)"

/** What `agents` says once where an agent asleep there can't be woken now. */
export const stuckNote =
  "(Can't be woken now: messages to it wait there, and wake it once it can be.)"

/**
 * What runs there and what it is doing: an agent busy or idle and since when, waiting on
 * the user, for how long and for what (whole in `team`), waiting on its own job or wake-up,
 * or asleep since its last turn ended (what that means whole in `team`, once in `agents`);
 * an agent expected there; why no agent there takes messages; or a plain shell's program.
 */
const statusOf = (peer: Peer, now: number, full: boolean): string => {
  if (peer.agent) {
    const doing =
      peer.startup === "sign-in"
        ? "waiting on the user to sign in there: its prompt says it isn't signed in"
        : peer.state === "asleep"
          ? full
            ? `asleep${peer.since !== null ? ` (last turn ended ${ago(peer.since, now)})` : ""}, no process running; ${
                peer.stuck !== undefined
                  ? `it can't be woken now: ${peer.stuck}. Messages to it wait there, and wake it once it can be`
                  : "a message wakes it"
              }`
            : `asleep${peer.since !== null ? ` ${lasted(peer.since, now)}` : ""}${
                peer.stuck !== undefined ? `, can't be woken now: ${peer.stuck}` : ""
              }`
          : peer.waiting
            ? waitingNote(peer.waiting, now, full)
            : peer.waitsOn
              ? `waiting on ${peer.waitsOn}, will wake by itself`
              : `${peer.state}${peer.since !== null ? ` ${lasted(peer.since, now)}` : ""}${
                  peer.stuck !== undefined
                    ? `, can't be rung now: ${peer.stuck}${full ? ". Messages to it wait there" : ""}`
                    : ""
                }`
    return `${agentLabelOf(peer.agent, peer.nova)}, ${doing}`
  }
  if (peer.untrusted) return `no agent Novadeck can deliver to: ${untrustedNote(peer.untrusted)}`
  if (peer.expecting)
    return `expecting ${agentLabel(peer.expecting)}, ${peer.startup ? `waiting on the user: ${peer.startup === "hooks" ? "its hooks review, as Novadeck's hooks aren't trusted yet" : `its ${peer.startup} screen`}` : "not started yet"}`
  if (peer.shell?.running)
    return peer.shell.command ? `shell, running ${peer.shell.command}` : "shell, running a program"
  return "shell, at its prompt"
}

/** Title as a listing shows it, one line. */
const titleChars = 80

/** An entry's first line: its handle and title, what runs there and its state, and its relation. */
export const headLine = (peer: Peer, now: number, viewer: Viewer, full = false): string => {
  const title = peer.title ? ` · ${flat(peer.title, titleChars)}` : ""
  const relation = relationOf(peer, viewer)
  return `- ${mention(peer.handle)}${title}: ${statusOf(peer, now, full)}${relation ? `, ${relation}` : ""}`
}

/**
 * What a checkout's `GitState` says beyond its branch, as listings show it: how far ahead of
 * its upstream (or that it has none, or that it is gone), and uncommitted changes.
 */
const stateParts = (
  branch: string | null,
  state: GitState | null,
): (string | false | null | undefined)[] => [
  state && branch && !state.detached
    ? state.ahead !== null
      ? state.ahead > 0 && `${state.ahead} ahead`
      : state.gone
        ? "upstream gone"
        : "no upstream"
    : null,
  state?.dirty && "uncommitted changes",
]

/**
 * Where an agent works, as listings show it: its repository and branch, how far ahead of
 * its upstream (or that it has none), uncommitted changes, and its reported pull request.
 */
const gitText = (peer: Peer): string | null => {
  const { git, pr } = peer
  const parts = git
    ? [[git.repo, git.branch].filter(Boolean).join(" "), ...stateParts(git.branch, git.state)]
    : []
  const all = [...parts, pr && `PR ${pr}`].filter((part): part is string => Boolean(part))
  return all.length > 0 ? all.join(", ") : null
}

/** How many worktrees an agent's listing names (a lookup more), and how long a path shows. */
const shownWorktrees = 4
const lookedWorktrees = 12
const worktreePathChars = 160

/**
 * A branch's pull request as a lookup names it: its number, how it stands, and its checks
 * while open, as a forge found them.
 */
const requestText = ({ number, state, ci }: PullRequest): string =>
  `PR #${number} ${state}${ci && ci !== "none" ? `, checks ${ci}` : ""}`

/**
 * The git worktrees a terminal owns, in one line: each with its path, branch, home where it
 * isn't the repository's main, and state (commits ahead, uncommitted changes, or that its
 * folder is gone), so agents find each
 * other's work; a lookup (`full`) names more, each with its pull request. Null without any.
 */
export const worktreesLine = (peer: Peer, full = false): string | null => {
  if (peer.worktrees.length === 0) return null
  const shown = peer.worktrees.slice(0, full ? lookedWorktrees : shownWorktrees)
  const named = shown.map(({ path, branch, state, gone, pullRequest: found, home }) => {
    const notes = gone ? ["folder gone"] : stateParts(branch, state)
    const request = full && found ? requestText(found) : null
    const detail = [
      flat(branch, titleChars),
      home !== undefined && `home ${flat(home, titleChars)}`,
      ...notes,
      request,
    ].filter((part) => Boolean(part))
    return `${flat(path, worktreePathChars)} (${detail.join(", ")})`
  })
  const more = peer.worktrees.length - named.length
  return `  worktrees: ${[...named, ...(more > 0 ? [`and ${more} more`] : [])].join(" · ")}`
}

/** How many folders a lookup names, and how long each shows. */
const shownFolders = 5
const folderChars = 120

/**
 * The folders an agent's work wrote in most, inside its project, as a lookup names them,
 * so another agent can tell whether their work would meet. Null without any.
 */
export const foldersLine = (peer: Peer): string | null => {
  if (!peer.agent || peer.folders.length === 0) return null
  const named = peer.folders.slice(0, shownFolders).map((folder) => flat(folder, folderChars))
  return `  works in: ${named.join(" · ")}`
}

/** How long an open ask's subject shows in a lookup. */
const askChars = 160

/**
 * The asks an agent has open in the person's Inbox, waiting for their answer, as a lookup
 * names them: each when and its subject quoted. Null without any.
 */
export const asksLine = (peer: Peer, now: number): string | null => {
  const open = peer.happenings.flatMap((happening) =>
    happening.kind === "asked" && happening.open === true ? [happening] : [],
  )
  if (!peer.agent || open.length === 0) return null
  const named = open.map(
    ({ at, subject }) => `${ago(at, now)} "${flat(redact(subject), askChars)}"`,
  )
  return `  open in the user's Inbox: ${named.join(" · ")}`
}

/** How long a summary shows, in characters. */
const summaryChars = 160

/** An agent's second line: the summary its agent gave, quoted, and where it works. */
export const detailLine = (peer: Peer): string | null => {
  if (peer.shell) return null
  const parts = [peer.summary && `"${flat(peer.summary, summaryChars)}"`, gitText(peer)].filter(
    (part): part is string => Boolean(part),
  )
  return parts.length > 0 ? `  ${parts.join(" · ")}` : null
}

/** How many of an agent's latest `done` subjects `agents` lists, and how long each shows. */
const shownDones = 3
const doneChars = 100

/**
 * An agent's `done` reports as `agents` lists them: the latest few, newest first, each when
 * and its subject quoted, the latest marked while it still stands, then how many came
 * before. An asleep agent's latest only: what it did before that is history. Subjects only;
 * a report at length is for `team`. Null before one.
 */
export const doneLine = (peer: Peer, now: number, full = false): string | null => {
  const dones = peer.happenings.flatMap((happening) =>
    happening.kind === "done" ? [happening] : [],
  )
  if (!peer.agent || dones.length === 0) return null
  const asleep = peer.state === "asleep" && !full
  const shown = dones.slice(asleep ? -1 : -shownDones).toReversed()
  const parts = shown.map(
    (done, index) =>
      `${ago(done.at, now)} "${flat(redact(done.subject), doneChars)}"${index === 0 && peer.standing ? " (still current)" : ""}`,
  )
  const earlier = asleep ? 0 : dones.length - shown.length
  return `  done: ${[...parts, ...(earlier > 0 ? [`and ${earlier} earlier`] : [])].join(" · ")}`
}

/**
 * What an agent's background shells are doing, in one line: those running, newest first,
 * each with how long, and how many more; busy or idle alike. Null without any. Shells are
 * named by `shellName`, so no command and no secret in one shows.
 */
export const runningLine = (peer: Peer, now: number): string | null => {
  const running = peer.background?.running ?? []
  if (!peer.background || running.length === 0) return null
  const more = peer.background.moreRunning
  const parts = running.map(({ name, since }) => `${name} (${span(since, now)})`)
  return `  running: ${[...parts, ...(more > 0 ? [`and ${more} more`] : [])].join(" · ")}`
}

/** How many of an agent's latest `tell` subjects `agents` lists, and how long each shows. */
const shownTells = 3
const tellChars = 100

/**
 * An agent's `tell` reports as `agents` lists them, only those since its latest `done`, as
 * that done says how the work they were about ended: the latest few, newest first, each when
 * and its subject quoted, then how many came before. Subjects only. Null without one.
 */
export const toldLine = (peer: Peer, now: number): string | null => {
  // By place, not time: happenings are oldest first, and a tell may share its done's moment.
  const done = peer.happenings.findLastIndex((happening) => happening.kind === "done")
  const tells = peer.happenings
    .slice(done + 1)
    .flatMap((happening) => (happening.kind === "update" ? [happening] : []))
  if (!peer.agent || tells.length === 0) return null
  const shown = tells.slice(-shownTells).toReversed()
  const parts = shown.map(
    (tell) => `${ago(tell.at, now)} "${flat(redact(tell.subject), tellChars)}"`,
  )
  const earlier = tells.length - shown.length
  return `  told: ${[...parts, ...(earlier > 0 ? [`and ${earlier} earlier`] : [])].join(" · ")}`
}

/** How many bar items `agents` lists, and how long a page's address or a name shows. */
const shownItems = 3
const shownChars = 60

/** Text without any control or format character (a newline, an escape, a bidi mark). */
const plain = (text: string): string => text.replace(/[\p{Cc}\p{Cf}]/gu, " ")

/**
 * What names a bar item in a listing, and nothing that could be a secret or a home folder:
 * a page by its scheme, host, port and path (no login, query or fragment); a file or image
 * by its path inside `folder`, else by its file name; a plan, changes or shells by its kind alone.
 * Redacted before it is cut, so a cut never leaves half a secret.
 */
export const shownLabel = (
  item: Pick<CompanionItem, "kind" | "name" | "path" | "url">,
  folder: string | undefined,
): string => {
  const named = (): string => {
    if (item.kind === "plan" || item.kind === "changes" || item.kind === "shells") return item.kind
    if (item.kind === "page") {
      // Only http and https pages are ever shown (`pageAt`).
      try {
        const url = new URL(item.url ?? "")
        // Only a page this machine serves keeps its path: a dev server's routes. Elsewhere a
        // path may carry a token no pattern knows (`/invite/<token>`), so only the site shows,
        // as it does where the path, read as its escapes spell it, holds what looks like one.
        const local = isLoopback(url.hostname) || url.hostname === "0.0.0.0"
        return local && !secretIn(url.pathname) ? `${url.origin}${url.pathname}` : url.origin
      } catch {
        return "a page"
      }
    }
    const path = item.path ?? item.name
    const within = folder ? relative(folder, path) : ""
    return within !== "" && !within.startsWith("..") && !isAbsolute(within)
      ? within
      : basename(path)
  }
  // A middle dot is how a listing parts its entries, so a name can't fake one.
  return flat(redact(plain(named())).replaceAll("·", "-"), shownChars)
}

/** Whether a page's path, as written or with its escapes read, holds what looks like a secret. */
const secretIn = (path: string): boolean => {
  let read = path
  try {
    read = decodeURIComponent(path)
  } catch {
    return true
  }
  return redact(path) !== path || redact(read) !== read
}

/**
 * The items open on an agent's bar, in one line: up to three, pages first (often its dev
 * server), then the newest shown, each with its kind and how long since it was shown, then
 * how many more. A secret item is left out of the three but counts among the more. Null
 * before any to name.
 */
export const showingLine = (peer: Peer, now: number): string | null => {
  const open = peer.shown.filter(({ secret }) => !secret)
  const shown = open
    .toSorted((a, b) => Number(b.kind === "page") - Number(a.kind === "page") || b.at - a.at)
    .slice(0, shownItems)
  if (!peer.agent || peer.shown.length === 0) return null
  // Every item may hold secrets: none is named, but that there are some still shows.
  if (shown.length === 0)
    return `  showing: ${peer.shown.length} ${peer.shown.length === 1 ? "item" : "items"} not named, as they may hold secrets`
  const parts = shown.map(({ label, kind, at }) => {
    // Named again here as a backstop, whoever made the label.
    const name = flat(redact(plain(label)).replaceAll("\u00b7", "-"), shownChars)
    // A plan or changes is named by its kind, which needn't show twice.
    return name === kind ? `${kind} (${span(at, now)})` : `${name} (${kind}, ${span(at, now)})`
  })
  const more = peer.shown.length - shown.length
  return `  showing: ${[...parts, ...(more > 0 ? [`and ${more} more`] : [])].join(" · ")}`
}

/**
 * The background shells of an agent that failed lately, in one line: its name, the exit
 * code and when. Null without any.
 */
export const endedLine = (peer: Peer, now: number): string | null => {
  const ended = peer.background?.ended ?? []
  if (ended.length === 0) return null
  return `  ended: ${ended.map(({ name, code, at }) => `${name} exited ${code}, ${ago(at, now)}`).join(" · ")}`
}

/** How much of a failed turn's error shows. */
const failureChars = 120

/**
 * That an agent's last turn failed, when, and why: only while it is not at work again,
 * since a new turn has no outcome yet. Null otherwise.
 */
export const failureLine = (peer: Peer, now: number): string | null => {
  if (!peer.agent || peer.state === "busy") return null
  const last = peer.happenings.findLast((happening) => happening.kind === "turn")
  if (last?.kind !== "turn" || last.outcome !== "failed") return null
  return `  last turn failed ${ago(last.at, now)}${last.text ? `: ${flat(last.text, failureChars)}` : ""}`
}

/**
 * The model and effort its agent runs at, when known: null for a plain shell or unknown.
 * Shown early so a lead can verify what a worker runs at before trusting its output.
 */
export const modelLine = (peer: Peer): string | null => {
  if (!peer.agent || (!peer.model && !peer.effort)) return null
  const parts: string[] = []
  if (peer.model) parts.push(`model: ${peer.model}`)
  if (peer.effort) parts.push(`effort: ${peer.effort}`)
  return `  ${parts.join(" · ")}`
}

/** One terminal as `agents` shows it: one line for a shell, up to nine for an agent. */
export const renderPeer = (peer: Peer, now: number, viewer: Viewer): readonly string[] =>
  [
    headLine(peer, now, viewer),
    detailLine(peer),
    modelLine(peer),
    worktreesLine(peer),
    checksLine(pullsOf(peer.worktrees), now),
    statedLine(peer.waitingFor, now),
    runningLine(peer, now),
    endedLine(peer, now),
    doneLine(peer, now),
    toldLine(peer, now),
    showingLine(peer, now),
    failureLine(peer, now),
  ].filter((line): line is string => Boolean(line))

/** Words as a list reads them: "a", "a and b", "a, b and c". */
export const listed = (words: readonly string[]): string =>
  words.length < 2 ? (words[0] ?? "") : `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`

/**
 * The teams there, one line each, from the running leads only: who leads and who it leads,
 * the reader as "you". The reader's own come first; with `own`, only those.
 */
export const rosterLines = (
  viewer: Viewer,
  peers: readonly Peer[],
  own = false,
): readonly string[] => {
  const leads = [
    ...new Set(
      [viewer.lead, viewer.handle, ...peers.map((peer) => peer.lead)].filter(
        (lead): lead is string => lead !== null,
      ),
    ),
  ]
  const lines = leads.flatMap((lead) => {
    const mine = lead === viewer.handle || lead === viewer.lead
    if (own && !mine) return []
    const members = [
      ...peers.filter((peer) => peer.lead === lead).map((peer) => mention(peer.handle)),
      ...(viewer.lead === lead ? ["you"] : []),
    ]
    if (members.length === 0) return []
    const leader = lead === viewer.handle ? "you" : mention(lead)
    return [{ mine, line: `- led by ${leader}: ${listed(members)}` }]
  })
  return lines.toSorted((a, b) => Number(b.mine) - Number(a.mine)).map(({ line }) => line)
}

/**
 * Whether a checkout is known to hold no work of its own: none, or one read as clean and
 * pushed (or a detached head). A branch with no upstream, or one not read yet, may hold
 * commits nowhere else, so it doesn't count.
 */
const settled = (git: Git | null): boolean =>
  git === null ||
  (git.state !== null && !git.state.dirty && (git.state.detached || git.state.ahead === 0))

/**
 * Whether an asleep agent has nothing but its handle to tell it apart: no title but its
 * session's default, no summary, no report, no failed last turn, no worktree, no checkout
 * that may hold its work, and no team, leading or led. `agents` names such terminals
 * together on one line.
 */
export const blank = (peer: Peer, leads: ReadonlySet<string | null>): boolean =>
  peer.agent !== null &&
  peer.state === "asleep" &&
  peer.stuck === undefined &&
  peer.startup === null &&
  !peer.title &&
  !peer.summary &&
  peer.pr === null &&
  peer.worktrees.length === 0 &&
  settled(peer.git) &&
  !peer.happenings.some(
    (happening) =>
      happening.kind === "update" ||
      happening.kind === "done" ||
      (happening.kind === "turn" && happening.outcome === "failed"),
  ) &&
  peer.lead === null &&
  !leads.has(peer.handle)

/** Blank asleep agents (see `blank`) on one line, by agent: their handles are all there is. */
const blankLine = (peers: readonly Peer[]): string | null => {
  if (peers.length === 0) return null
  // By the agent's name, so Nova's are told from the person's pi's.
  const byAgent = new Map<string | null, string[]>()
  for (const peer of peers) {
    const label = peer.agent && agentLabelOf(peer.agent, peer.nova)
    byAgent.set(label, [...(byAgent.get(label) ?? []), mention(peer.handle)])
  }
  const groups = [...byAgent].map(
    ([label, handles]) => `${listed(handles)}${label ? ` (${label})` : ""}`,
  )
  return `- asleep, never described and nothing reported: ${groups.join(" · ")}`
}

/** The other terminals in the project and session, as agents read them. */
const renderPeers = (peers: readonly Peer[], now: number, viewer: Viewer): string => {
  if (peers.length === 0) return "There are no other terminals in this project and session."
  const teams = rosterLines(viewer, peers)
  const leads = new Set([viewer.lead, ...peers.map((peer) => peer.lead)])
  const quiet = peers.filter((peer) => blank(peer, leads))
  const asleep = peers.some(
    (peer) => peer.agent && peer.state === "asleep" && peer.stuck === undefined,
  )
  const stuck = peers.some(
    (peer) => peer.agent && peer.state === "asleep" && peer.stuck !== undefined,
  )
  const blanks = blankLine(quiet)
  return [
    ...(teams.length > 0 ? ["Teams in this project and session:", ...teams] : []),
    "Other terminals in this project and session:",
    ...(asleep ? [asleepNote] : []),
    ...(stuck ? [stuckNote] : []),
    ...peers.flatMap((peer) => (quiet.includes(peer) ? [] : renderPeer(peer, now, viewer))),
    ...(blanks ? [blanks] : []),
  ].join("\n")
}

/** What `agents` says of the caller's own message not yet delivered, or gone. */
const standing = (
  message: Message,
  hold: ReturnType<typeof holdOf>,
  why: string | undefined,
): string => {
  if (message.state === "held")
    return hold === "release"
      ? why
        ? `held: ${why}`
        : "held until the user releases its thread"
      : "held while the user has messaging paused"
  if (message.state === "gone")
    return message.stopped
      ? "won't arrive: the user stopped it in Novadeck"
      : "won't arrive: the agent session it was for ended"
  return message.state
}

/** What `agents` answers, as agents read it. */
export const renderAgents = (input: {
  readonly handle: string
  /** The handle of the caller's running lead; null when it has none. */
  readonly lead: string | null
  readonly peers: readonly Peer[]
  readonly messages: readonly {
    readonly message: Message
    readonly hold: ReturnType<typeof holdOf>
    /** Why a message held for release is (`Holds.holdWhy`), as `send` told it. */
    readonly why?: string
  }[]
  readonly unbound: boolean
  readonly now: number
  /** The coordination lines (see `coordinationLines`): runners in use, and work based on work. */
  readonly coordination?: readonly string[]
}): string =>
  [
    `You are ${mention(input.handle)} in Novadeck.`,
    renderPeers(input.peers, input.now, { handle: input.handle, lead: input.lead }),
    ...(input.coordination ?? []),
    ...(input.messages.length > 0
      ? [
          "Your messages not yet delivered:",
          ...input.messages.map(
            ({ message, hold, why }) =>
              `- ${message.id} to ${mention(address(message.to.handle, message.to.project))}, sent ${clock(message.sentAt)}: ${standing(message, hold, why)}`,
          ),
        ]
      : []),
    ...(input.unbound ? [unboundNote] : []),
  ].join("\n")

/**
 * The terminals of one project as `agents` with `in` lists them: of the caller's own, in
 * every session, each by its handle; of another, each by the address that reaches it
 * (`@moth@api`). An asleep one takes its first line only, which says enough to pick it.
 */
export const renderPlace = (input: {
  readonly handle: string
  readonly lead: string | null
  /** The project's word; null for the caller's own. */
  readonly word: string | null
  readonly peers: readonly Peer[]
  readonly now: number
}): string => {
  const viewer: Viewer = { handle: input.handle, lead: input.lead }
  const header = input.word === null ? "this project, in every session" : `project ${input.word}`
  if (input.peers.length === 0) return `There are no other terminals in ${header}.`
  const asleep = input.peers.some(
    (peer) => peer.agent && peer.state === "asleep" && peer.stuck === undefined,
  )
  return [
    `You are ${mention(input.handle)} in Novadeck.`,
    `Terminals in ${header}:`,
    ...(asleep ? [asleepNote] : []),
    ...input.peers.flatMap((peer) =>
      peer.state === "asleep"
        ? [headLine(peer, input.now, viewer)]
        : renderPeer(peer, input.now, viewer),
    ),
  ].join("\n")
}

/** The line that ends the listing: the other projects' words, where there are any. */
export const projectsLine = (words: readonly string[]): string | null =>
  words.length === 0
    ? null
    : `Other projects: ${words.join(", ")}. Message a terminal there as handle@project.`

/**
 * Why `send` refused a `to` that is no current handle of a terminal there: handles are
 * exact, and a closed terminal's goes to a new terminal of the project an hour after it
 * closed, so a `to` that names none of them is refused, with every one described.
 */
export const unknownHandle = (
  to: string,
  self: string,
  peers: readonly Peer[],
  now: number,
  lead: string | null,
  verb = "Send to",
): string =>
  [
    to === self
      ? `${mention(self)} is this terminal.`
      : `"${cut(to, 64)}" is no terminal's handle here. ${verb} one of these by its exact ` +
        "handle, picking by its title, summary and branch; if more than one could be meant, " +
        "ask the user rather than guess.",
    renderPeers(peers, now, { handle: self, lead }),
  ].join("\n")
