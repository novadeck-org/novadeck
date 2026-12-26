import type { IMarker } from "@novadeck/emulator/headless"
import type { AgentName, StartupScreen } from "@novadeck/protocol"
import type { Terminal } from "@novadeck/terminal/host"
import type { Foreground } from "@novadeck/terminal/pty"
import type { Line } from "@novadeck/terminal/shell"

import type { Activity } from "../harnesses/activity.js"
import type { Binding } from "../harnesses/bindings.js"
import type { Root } from "../harnesses/roots.js"
import type { Telemetry } from "../harnesses/telemetry.js"
import type { Restoring } from "./history.js"
import type { Nudges } from "./nudges.js"
import type { AgentReport, AgentTurn, KeptInterruption } from "./saved-terminals.js"
import type { Schedule } from "./schedules.js"
import type { Sending } from "./sent.js"
import type { AgentSummary } from "./summary.js"
import type { Naming } from "./titles.js"
import type { Work } from "./work.js"

/** The processes under an agent, by pid and start, recorded once it was up. */
export type Baseline = {
  /** The agent process it was recorded for; another process, another baseline. */
  readonly instance: string
  /** The processes; undefined until the read ends, and for ever if it could not tell. */
  taken?: ReadonlySet<string> | undefined
  /** Whether the read was begun, which happens once. */
  begun: boolean
  readonly timer: ReturnType<typeof setTimeout>
}

/** A harness session bound to a terminal (`Record.bound`). */
export type Bound = {
  /** The session; `summary.agent` shows it. */
  readonly binding: Binding
  /** What the agent is doing, as its hooks said. */
  readonly activity: Activity
  /** Its tokens and quotas, as its records said; null until they did. */
  readonly telemetry: Telemetry | null
}

/**
 * What the runner holds of a terminal while it runs, or exited and retained: one mutable
 * object per terminal, which every part of the agent layer reads and writes through the
 * slice of it its host names (see architecture/manager-split.md). Saved terminals are
 * `saved-terminals.ts`'s.
 */
export type Record = {
  /** The agent layer's half of its summary; `summaryOf` composes the whole with the host's. */
  summary: AgentSummary
  /** Its run, its screen, its events and who reads them. */
  terminal: Terminal
  /** Closed by the person or an agent, and forgotten: nothing saves it again. */
  closed: boolean
  /** The current shell's last foreground sample; undefined until the first. */
  foreground: Foreground | undefined
  /** Where the terminal was created, for a restart once its last directory is gone. */
  origin: string
  /** The latest session each agent reported in this terminal, across its shells. */
  agents: { [agent in AgentName]?: AgentReport }
  /**
   * The harness session holding the current shell's foreground, with what its hooks and
   * records told of it; null without one. They move as one: a session binds with its fresh
   * activity, and every end takes all of it (`Bindings.endSession`).
   */
  bound: Bound | null
  /**
   * The last binding ended as its process was found gone or its pid reused: a late report of
   * that session from no process or from that one, as from a hook that outlived it, binds
   * it no more. It stays past later bindings, until another such end replaces it: what it
   * drops is only that session's reports from no process or from its dead pid, and an
   * outliving hook of it may still come after the next session of the same agent bound,
   * which it would otherwise replace. A resume of that session in a new process names its
   * own pid, so it binds all the same.
   */
  left?: Binding
  /**
   * The sessions the terminal left for others its harness process started, last at `at`, whose
   * turns may run on behind them in that process (Codex's /new): what they do binds nothing
   * (see `Reports.late`). In memory only.
   */
  replaced?: {
    readonly agent: AgentName
    readonly instance: string | null
    readonly sessions: ReadonlySet<string>
    readonly at: number
  }
  /** Stops following the bound session's own sources, as its transcript. */
  watching: AbortController | null
  /**
   * Stops following each of its subagents with a request waiting, by its id, in its own
   * sources, from when its oldest such request was asked.
   */
  actorWatches: Map<string, { readonly controller: AbortController; readonly since: number }>
  /** The bound session's transcript, where its hooks named one. */
  transcript: string | null
  /** Ends the `agents.transcript` streams reading the bound session's. */
  sourceReaders: Set<AbortController>
  /** When the shell last showed its prompt, in epoch milliseconds. */
  promptedAt: number | null
  /**
   * Markers on the screen's lines where the shell integration reported its latest
   * prompt and the prompt before the latest one a command was entered at, oldest first.
   * A marker follows its line through scrolling, trimming and reflow, and is disposed
   * with it.
   */
  prompts: IMarker[]
  /** The line being typed at the prompt, as far as the keys tell (see `afterKeys`). */
  line: Line
  /** Whether a non-empty line was entered since the last prompt (an empty Enter runs no command). */
  lineEntered: boolean
  /** The title/input generation, so checks made stale by a title or the person's keys are dropped. */
  titles?: number
  /** The latest title the terminal set, which a trust check may read again. */
  title?: string
  /** Reads the latest title again once the person's keys pause, while hooks are untrusted. */
  recheck?: NodeJS.Timeout | undefined
  /** Waits out the harness's say on how the turn the person's Escape ended ended. */
  verdict?: NodeJS.Timeout | undefined
  /**
   * The last step the bound session's transcript had when the person's latest Escape came,
   * at `key`, where the transcript records no interruption (`Harness.records` false,
   * Antigravity): once the Escape stands, `interruptions` keeps it.
   */
  escape?: { readonly key: number; readonly step: Promise<number | undefined> } | undefined
  /**
   * Where the person interrupted turns whose transcript records no interruption, each
   * with its session, for the chat to show among its items (`transcriptChanges`). Saved
   * with the terminal, so a runner restart keeps them.
   */
  interruptions?: readonly KeptInterruption[]
  /** Shows the agent's prompt ready again, once an Enter there started nothing. */
  readyReturn?: NodeJS.Timeout | undefined
  /** Whether its title said a turn runs since the person's Enter at its ready prompt. */
  readyTurned?: boolean
  /** What names it: the person's title, murmur's, and the opening agent's. */
  naming: Naming
  /**
   * What its agent said, through `describe`, its work waits on, and when it said so; in
   * memory only, so a restart forgets it and the agent says it again. Undefined for none.
   */
  waitingFor?: { readonly text: string; readonly at: number } | undefined
  /**
   * The root session of the bound agent, which messages, its prompts and its activity are
   * for, followed as its harness's profile says (see `followRoot`); null without one.
   */
  root: Root | null
  /**
   * The sessions its running agent process left for another, as a `/clear` does, by their ids
   * and the process's own (`instance`); in memory only. Antigravity's next process resumes
   * such a conversation as one interrupted, which it still holds (`namesHeldConversation`).
   */
  passed?: { readonly instance: string; readonly sessions: ReadonlySet<string> } | undefined
  /** What the root session worked on, kept with the terminal; null before any did. */
  work: Work | null
  /** Last submission of the person's own words, including during a turn. In memory only. */
  personSaidAt?: number
  /** The id of the terminal whose agent opened this one, closed since or not; null otherwise. */
  openedBy: string | null
  /**
   * The command the agent that opened it started there, whose prompt is never the
   * person's; kept for this runner's lifetime, for its first root session.
   */
  openerCommand: string | null
  /** Whether its first root session after an agent opened it is still to come. */
  awaitsOpened: boolean
  /** The nonce of the doorbell line its agent was started with, as a task, if it was. */
  startedWith?: string
  /**
   * The last typed entry its agent's transcript held at a root turn, by its id, where
   * its hooks name no prompt; undefined before one was read.
   */
  seenEntry: { readonly transcript: string; readonly id: number } | undefined
  /**
   * When the system said it is ending the session (the app's `persist`), in epoch
   * milliseconds; undefined before. Where no sample names the foreground program, no
   * agent's end counts while it stands (see `sessionEnding`).
   */
  ending?: number
  /**
   * The line being typed, as far as the keys tell, to find an exit command in; null where
   * keys may have brought text in (see `afterTyped`); undefined before any.
   */
  typed?: string | null
  /** What the person types and sends, to time their prompts by (see `sentAt`); in memory only. */
  sending?: Sending
  /**
   * The session of the agent whose end is pending while its lead waits to end (null if
   * none was bound); undefined when none is. A different session bound meanwhile ends
   * that lead first.
   */
  goneSession?: string | null | undefined
  /**
   * When the person's Ctrl+C or Ctrl+D, or a line that is its agent's exit command, last
   * reached the terminal, in epoch milliseconds:
   * the keys that end an agent (see `endWaitMs`); undefined before any.
   */
  endKeyAt?: number
  /** The shell's own name, as its foreground sample shows it at its prompt; undefined where none is told. */
  shellName: string | undefined
  /** When its agent is next nudged to describe its work; kept for this runner's lifetime. */
  nudges: Nudges
  /** The agent its shell was opened or restarted to run, until one binds or its startup ends. */
  expecting: AgentName | null
  /** The latest foreground-verified prompt's thread, before its first hook binds. */
  conversationPrompt?: { readonly agent: AgentName; readonly prefix: string | null } | undefined
  /** Which screen that agent last said it was at before its first session, and in which report. */
  startupScreen?: { readonly screen: StartupScreen; readonly seq: number } | undefined
  /** The bound session whose prompt says it isn't signed in, as the startup watch read it. */
  signedOut?: Binding | undefined
  /** Unsaved changes to what restores it: its directory, program, prompts. */
  changed: boolean
  /** Unsaved output: its transcript, saved on its own schedule. */
  screenChanged: boolean
  /**
   * Whether a line was entered since the last prompt, or the shell resumed an agent, so
   * a program may be running.
   */
  submitted: boolean
  /**
   * Whether the shell was given a command to run at its first prompt (an agent opened or
   * resumed there) that has not been seen to end: the next prompt is then the first after
   * it ran, unless typing cancelled it.
   */
  startupRuns: boolean
  /**
   * The process of a bound agent whose shell prompt came back while it still lived
   * (suspended, as by Ctrl+Z), kept while its lead waits to see whether it returns: a
   * later prompt with no session bound and that process gone ends the lead. Cleared when
   * a session binds again, or the lead ends.
   */
  suspended: string | null
  /**
   * Whether the person pressed Enter at the agent's own prompt shown before any session
   * bound: its first prompt's hooks bind it, so until then nothing says it is idle.
   */
  readyEntered: boolean
  /**
   * When this shell was started to wake a sleeping agent (epoch milliseconds), until a
   * session binds, its prompt shows, or the person types a line there: while it stands, a
   * prompt back with nothing bound does not end the lead nor let the sampler forget the
   * program, so the row stays resumable (see `Sleepers`).
   */
  woken?: number | undefined
  /**
   * Set while its agent is being stopped to rest (see `Hibernation`): the shell's end is no
   * exit, and nothing is announced, attached or started on it meanwhile.
   */
  hibernating?: true | undefined
  /** When the person's keys last reached it, in epoch milliseconds. */
  keyedAt?: number
  /** When a client last attached to it, or let go of it, in epoch milliseconds. */
  attachedAt?: number
  /** What its agent scheduled that dies with its process, by the session that did (see `schedules.ts`). */
  schedules?:
    | { readonly sessionId: string; readonly items: ReadonlyMap<string, Schedule> }
    | undefined
  /** The processes under its agent when that was up, which hibernation tells its own from. */
  baseline?: Baseline
  /** The last delivery epoch whose uncertain box got a screen-settling window. */
  boxDoubtEpoch?: number
  /** `performance.now()` at the last save of its screen, so saves take turns. */
  savedAt: number
  /**
   * Whether a line was ever entered in it, or an agent ran there: closing one where none
   * did leaves no row in History. Sticky: a save never lowers it.
   */
  ran: boolean
  /** The History row it was restored from, which a repeated create answers with this terminal. */
  restoredFrom?: string
  /** The restore of an agent's conversation still to be confirmed; undefined once it is or failed. */
  restoring?: Restoring | undefined
  /** What `restorable` was last judged for (the bound session and its ended turns, or none), so it is judged again only when that moves. */
  restorableFor?: string
} & Started

/**
 * A shell's launch, before its terminal belongs to a record: the token
 * its agents report with, whether it runs a startup command, as one that resumes an
 * agent, and the file holding that command, until the shell takes it or it is cancelled.
 */
export type Started = {
  /** The shell's program this run started, which a restart starts again while it's there. */
  shell: string
  token: string
  resumes: boolean
  resumeFile: string | undefined
  /** The session claimed for the resume, as agent:session, once the shell runs it. */
  resumeClaim?: string | undefined
  /** Whether a binding has ended since the shell started: the claimed session is then past. */
  resumeEnded?: true | undefined
  /** Whether the resumed agent was already judged for a turn the stop cut short (`interruptedFor`). */
  resumeTold?: true | undefined
  /** What the resumed agent was doing when the runner stopped, until judged (`restored`). */
  resumeTurn?: AgentTurn | undefined
}
