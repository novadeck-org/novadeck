import type { Effort, Install, Model } from "@novadeck/harness-core/harness"
import type { AgentMode, AgentName, TerminalShell } from "@novadeck/protocol"
import type { ProcessTrees, PtyOptions } from "@novadeck/terminal/pty"
import type { InterruptOptions, PromptOptions } from "@novadeck/tui-input"

import type { CompanionItems } from "../companions/items.js"
import type { Nova } from "../harnesses/nova.js"
import type { DoorbellOptions } from "../messaging/doorbell.js"
import type { InboxRecords } from "../messaging/inbox.js"
import type { MessageRecords } from "../messaging/records.js"
import type { Describer } from "../murmur/describer.js"
import type { ShellSearch } from "../shell/choices.js"
import type { InstalledShell } from "../shell/install.js"
import type { Shipping } from "../shipping/service.js"
import type { ClosedRecords } from "../workspaces/closed.js"
import type { WorktreesWiring } from "../worktrees/calls.js"
import type { AnswersOptions } from "./answers.js"
import type { ClientWindows } from "./client-windows.js"
import type { MurmurTimes } from "./descriptions.js"
import type { DialogsOptions } from "./dialogs.js"
import type { HibernationOptions } from "./hibernation.js"
import type { HistoryTimes } from "./history.js"
import type { TranscriptRedactor } from "./redaction.js"
import type { TerminalRecords } from "./saved-terminals.js"
import type { TranscriptSealer } from "./sealing.js"
import type { Connections } from "./sleepers.js"

/**
 * What the runner decides of an agent's `open_agent`, before anything starts: a refusal, or the
 * flags the agent it opens starts with, by harness (the tour's write flags), for that launch only.
 */
export type OpenPolicy = {
  readonly refusal?: string
  /** Why `agent` may not be opened in `cwd`, the folder the call resolved (the tour runs Nova only). */
  readonly refuseAgent?: (agent: AgentName, cwd: string) => string | undefined
  /** The flags for the agent opened in `cwd`, the folder the call resolved. */
  readonly flags?: (agent: AgentName, cwd: string) => readonly string[]
  /**
   * The model and effort a new agent starts on in `cwd`, the folder the call asks for, whatever
   * the call names (the tour's agents all run on the one model Novadeck pays for): taken as
   * given, never judged against the person's own models. A resume keeps its session's own.
   */
  readonly pinned?: (
    agent: AgentName,
    cwd: string,
  ) => { readonly model: string; readonly effort?: Effort } | undefined
  /**
   * The program word a new agent in `cwd` starts with in place of its harness's own, which then
   * needs no connection of the person's (Nova, `novaProgram`, in the tour's folder).
   */
  readonly program?: (agent: AgentName, cwd: string) => string | undefined
}

export type TerminalOptions = {
  /** The system shell: `$SHELL`, or `%COMSPEC%` on Windows, when omitted (see `systemShell`). */
  shell?: string
  shellArgs?: readonly string[]
  /**
   * The shell the person picked for new terminals, asked as each starts: `shell` for the
   * system's, or none, or one that isn't installed. Open terminals keep theirs.
   */
  shellChoice?: () => TerminalShell | undefined
  /**
   * Where the picked shell is looked for: the person's login environment, whose PATH holds the
   * shells Homebrew, Nix or Scoop put where an app's own PATH has none, and /etc/shells (which a
   * test may give its own). `env` and the system's /etc/shells when omitted.
   */
  shellSearch?: () => ShellSearch
  /** Variables shells get on top of `baseEnv`. */
  env?: NodeJS.ProcessEnv
  /** The environment shells start from: the runner's own when omitted. */
  baseEnv?: NodeJS.ProcessEnv
  /**
   * Whether each new shell's PATH is read anew, as Windows keeps it, so a program
   * installed since the app started is on it (see `refreshPath`). On unless `baseEnv`
   * sets the environment exactly.
   */
  freshPath?: boolean
  /** Running and retained terminals together; unlimited when omitted. */
  maxTerminals?: number
  /** Exited, unattached records kept for viewing or restart; the oldest go first. */
  maxRetained?: number
  historyBytes?: number
  subscriberBytes?: number
  snapshotBytes?: number
  ackWindowBytes?: number
  /** How often running terminals' foreground processes are sampled, in milliseconds. */
  processPollMs?: number
  /**
   * The shell integration and hook, once written (see `installShellFiles`). Without
   * them, shells start as they are and no agent session is reported.
   */
  shellFiles?: Promise<InstalledShell | undefined>
  /** Nova, which its launcher has fetch it and its sessions resume on; none is fetched when omitted. */
  nova?: Pick<Nova, "fetch" | "owns" | "starts" | "followSwitch">
  /** Where terminals are saved for restoring; unsaved when omitted. */
  records?: TerminalRecords
  /** The git worktrees agents open and own, and whether they are on; agents get none when omitted. */
  worktrees?: WorktreesWiring
  /** Where closed terminals are kept for History; none is kept when omitted. */
  closed?: ClosedRecords
  /** Every project's id, for History's list of all closed terminals. */
  projects?: () => readonly string[]
  /** How long History waits, as in some tests. */
  historyTimes?: Partial<HistoryTimes>
  /** The order each session gives handle words in: its own shuffle when omitted (see `handleOrder`). */
  handleOrder?: (sessionId: string) => readonly string[]
  /** How long a handle rests after its terminal is gone, in milliseconds: an hour when omitted (see `handleCooldown`). */
  handleCooldown?: number
  /** The connected harnesses whose shims new shells put first on PATH. */
  shims?: () => Promise<readonly AgentName[]>
  /**
   * Whether Novadeck's plugin is installed into the harness: a disconnected one resumes
   * nothing and its reports are ignored. Every harness counts as connected when omitted.
   */
  connected?: (agent: AgentName) => Promise<boolean>
  /**
   * Stops the session the harness keeps running as `job` in its background service, which it
   * won't resume in a terminal meanwhile; settles whether or not it could.
   */
  stopBackground?: (agent: AgentName, job: string) => Promise<void>
  /** How each harness's connection changes, which sleeping agents wait on (see `Connections`). */
  connections?: Connections
  /** Whether terminals' transcripts are kept, until `keepTranscripts` changes it. */
  transcripts?: boolean
  /**
   * After how many idle minutes an agent is stopped to rest as a sleeper (see `Hibernation`),
   * asked each time it looks; null for never, as when omitted.
   */
  hibernateAfterMinutes?: () => number | null
  /**
   * How long Novadeck was gone before this runner, in milliseconds, which decides whether the
   * person is asked to wake the agents it cut short (`WakeAsks`); as if long when omitted.
   */
  away?: number | null
  /** The shipping gate, answering shell commands agents are about to run; none where it isn't offered. */
  shipping?: Shipping
  /** How agents work with each other, asked each time an agent's tools are listed: Herd when omitted. */
  agentMode?: () => AgentMode
  /** The waits of hibernation, as in some tests. */
  hibernation?: HibernationOptions
  /** How often changed terminals are saved, in milliseconds. */
  saveMs?: number
  /** How often a changed terminal's transcript is saved, in milliseconds. */
  transcriptMs?: number
  /** How long the last transcripts get as the runner shuts down, in milliseconds. */
  transcriptShutdownMs?: number
  /** Masks secrets in transcripts before they are saved; a worker thread by default. */
  redactor?: TranscriptRedactor
  /** Seals transcripts to save and opens them; none is saved or shown without it. */
  sealer?: TranscriptSealer
  /** How long a restored terminal waits for the sealer's key, in milliseconds. */
  transcriptKeyMs?: number
  /** The longest transcript kept per terminal, in characters. */
  transcriptChars?: number
  /**
   * What agents show beside terminals, and the plans each terminal's agent keeps there;
   * agents show nothing without it.
   */
  items?: CompanionItems
  /**
   * Which project each client shows (see `ClientWindows`), which agents' requests to a
   * client go by; without it they go to the client that connected last.
   */
  clients?: ClientWindows
  /** The folder of the project a session belongs to, which names the files its agents show. */
  projectFolder?: (sessionId: string) => string | undefined
  /**
   * Runs a create the runner makes itself, for an agent's request no client follows, as the
   * router runs a client's: refused for a session or project being removed. Run as it is when
   * omitted.
   */
  creatingIn?: <T>(sessionId: string, work: () => Promise<T>) => Promise<T>
  /** How long an agent's request for a new terminal waits for the client's answer, in milliseconds. */
  openMs?: number
  /** Where agents' messages, their threads and the messaging pause are kept; in memory when omitted. */
  messages?: MessageRecords
  inbox?: InboxRecords
  /**
   * The project a session belongs to, whose terminals' agents message each other; each
   * session counts as its own when omitted, or when that cannot be told.
   */
  projectOf?: (sessionId: string) => string | undefined
  /**
   * Writes terminals' titles and summaries (see `Murmur`); nothing is described without it.
   * `murmurTimes` shortens its waits, as in some tests.
   */
  describer?: Describer
  murmurTimes?: Partial<MurmurTimes>
  /** How the doorbell rings idle agents; it never rings with `false`, as in some tests. */
  doorbell?: DoorbellOptions | false
  /** How prompts the chat gives agents are typed, with its waits, as in some tests. */
  prompts?: PromptOptions
  /** How interrupts wait, as in some tests. */
  interrupts?: InterruptOptions
  /** How answers the chat gives agents' dialogs are pressed, and how dialogs are read, with their waits, as in some tests. */
  answers?: AnswersOptions & DialogsOptions
  /**
   * Where a harness lives on this machine, which says how it may start with a task; a
   * harness counts as having none when omitted.
   */
  install?: (agent: AgentName) => Promise<Install | undefined>
  /**
   * The models a harness can start with on this machine, which an agent's request for a
   * model is checked against; none when omitted.
   */
  models?: (agent: AgentName) => Promise<readonly Model[]>
  /**
   * What the caller's `open_agent` is subject to, asked first of every one: a refusal (the
   * tour's teammates may not open agents).
   */
  openPolicy?: (terminalId: string) => OpenPolicy
  /**
   * Whether the agent in a terminal asks the person in the dialog at once, rather than in their
   * Inbox first: the tour's, whose steps point at the dialog.
   */
  asksAtOnce?: (terminalId: string) => boolean
  /**
   * Whether Novadeck's hooks run for the harness in a folder, where it runs them only
   * once the person trusts them (`Harness.hooksTrusted`); asked of the harness itself when
   * omitted. Undefined, or a failure, is unknown.
   */
  hooksTrusted?: (agent: AgentName, cwd: string) => Promise<boolean | undefined>
  /**
   * The platform harnesses run their hooks on, which sets how long a hook may take to come
   * (see `hookShellSlackMs`); the runner's own when omitted.
   */
  platform?: NodeJS.Platform
  /**
   * The runner's own relay, which on Windows reads the registry's PATH and terminals'
   * process trees; the one `@novadeck/relay` built when omitted. Never the copy installed
   * for agents, which may be another build's, and waits on the shell files being written.
   */
  relay?: string
  /**
   * The pty: where its program is kept, and as a test plays it, node-pty's `spawn`, the
   * platform its ending follows (this system's when omitted, whatever `platform` says, as
   * real shells run here), and the process trees a Windows terminal's programs end by.
   */
  pty?: PtyOptions & { readonly trees?: ProcessTrees }
}

/** A session may have gone away since its terminal was opened. */
export const safeFolder = (folder: TerminalOptions["projectFolder"]) => (sessionId: string) => {
  try {
    return folder?.(sessionId)
  } catch {
    return undefined
  }
}
