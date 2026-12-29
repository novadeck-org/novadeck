import type {
  AgentCoverage,
  AgentTelemetry,
  AgentIntegration,
  AgentName,
  StartupScreen,
  TranscriptItem,
} from "@novadeck/protocol"
import type { BoxProfile } from "@novadeck/tui-input/box"

import type { Conversation, ConversationScan, Known } from "./conversation.js"
import type { DialogAdapter } from "./dialogs.js"
import type {
  HarnessEvent,
  LimitsCover,
  PlanSource,
  PromptShown,
  SessionObserved,
} from "./events.js"
import type { Dialect } from "./hook-command.js"
import type { OwnedFlags } from "./launch-args.js"
import type { Report } from "./report.js"
import type { Shape } from "./shapes.js"
import type { SliceProfile } from "./slices.js"

/** The reasoning efforts agents may ask for, the same words in every harness that has them. */
export const efforts = ["low", "medium", "high", "xhigh", "max"] as const
export type Effort = (typeof efforts)[number]

/** A model a harness can start with, and the efforts it takes. */
export type Model = { readonly id: string; readonly efforts: readonly Effort[] }

/**
 * Where a harness runs in a terminal, as its hooks would be asked about there: the install,
 * and its own program and the words it was started with, where the platform tells them (Linux).
 */
export type Where = Install & {
  readonly program?: string
  readonly argv?: readonly string[]
}

/** Where a harness lives on this machine, as its setup and inspection need it. */
export type Install = {
  /** The person's login environment, which may move the harness's home. */
  readonly env: NodeJS.ProcessEnv
  readonly home: string
  readonly platform: NodeJS.Platform
  /** Novadeck's directory holding this harness's plugin files. */
  readonly plugin: string
}

/**
 * How to ask a harness itself for usage windows its sessions' own records leave out, as
 * Claude Code's status line leaves out a model's own weekly window: its program, run from a
 * folder of no project with `args`, is written `input` and read line by line until `read`
 * finds the answer, whose windows replace those `cover` names. `account` says whose
 * account a session's transcript (`transcript`, as it reported it) belongs to, so one ask
 * serves every session of one account: by `key`, with the variables (`env`) that point the
 * program at it, set over the person's own, where one undefined is unset.
 */
export type LimitsReading = {
  readonly args: readonly string[]
  readonly input: string
  /** Undefined for a line that isn't the answer, null for an answer that tells nothing. */
  readonly read: (line: string) => AgentTelemetry["limits"] | null | undefined
  readonly cover: LimitsCover
  readonly account: (
    install: Install,
    transcript: string | undefined,
  ) => { readonly key: string; readonly env: Readonly<Record<string, string | undefined>> }
}

/**
 * What a harness's program answered when asked for its account's windows: the windows; `none`
 * for an answer that says the account has none to tell, as one not signed in or paid by an API
 * key; or `failed` for an answer that couldn't say, as with no network, which leaves what was
 * known as it was. `partial` for windows that say nothing of a model's or a quota's own, as
 * Claude Code's answer from what it remembers: those last read stand until they reset. Any
 * other answer is the whole account, and a window it leaves out is one the account has no more.
 */
export type AccountAnswer =
  | { readonly limits: AgentTelemetry["limits"]; readonly partial?: true }
  | "none"
  | "failed"

/**
 * How to ask a harness's program for its account's rate-limit windows with no session of it
 * running, so the account shows whichever terminals are open, and usage from outside Novadeck
 * counts: the program, run from a folder of no project with `args`, is written `input` and
 * read line by line, and what it left unended as it exits, until `read` finds the answer
 * (undefined for a line that isn't it). Where `held`, its input stays open until it answers,
 * as for a server that ends with its input. `env` are the variables that point it at the
 * person's own account, set over their login environment, where one undefined is unset.
 * `since` is the oldest release that has the ask, where older ones may take its words for
 * something else, as a prompt: the program is asked its `--version` first, and one older, or
 * that names none, isn't asked. The ask spends nothing and leaves no session behind.
 */
export type AccountReading = {
  readonly args: readonly string[]
  readonly input: string
  readonly held?: true
  readonly read: (line: string) => AccountAnswer | undefined
  readonly env: (install: Install) => Readonly<Record<string, string | undefined>>
  readonly since?: string
}

/** One of a harness's plugin commands; a failing one marked `optional` is skipped. */
export type Command = { readonly argv: readonly string[]; readonly optional?: boolean }

/** A file Novadeck writes for a harness, relative to the directory that holds it. */
export type File = { readonly path: string; readonly content: string; readonly mode?: number }

/**
 * One harness, as its own files and commands describe it. Novadeck only reads its
 * configuration; installing and removing its plugin goes through its own commands,
 * which own that configuration. A feature it lacks is a field it leaves out.
 */
export type Harness = {
  readonly id: AgentName
  /** Where Novadeck keeps its plugin, under the plugins directory. */
  readonly plugin: string
  /**
   * Where its installers put the program when it is not on PATH, as the one a person has
   * had longest first: a freshly installed program is found there before the person's PATH
   * catches up.
   */
  readonly fallbacks?: (install: Install) => readonly string[]
  /**
   * Whether the program found under its name is the harness's: for a harness whose name another
   * program shares (Ubuntu's `pi` prints digits of π), so that one is never taken for it, nor
   * launched. Absent where nothing else goes by the name.
   */
  readonly identifies?: (program: string, install: Install) => Promise<boolean>
  /**
   * The one-line command that installs it on `platform`, which Novadeck's terminal runs
   * for the person, so it works in any shell Novadeck starts there (see `installer.ts`).
   */
  readonly installer: (platform: NodeJS.Platform) => string
  /** Its own home, whose presence says it has run here; the program's own says it is installed. */
  readonly home: (install: Install) => string
  /**
   * The folders under which it keeps the plans it writes as files, beside any in a
   * project: Novadeck saves the person's edits to a plan file only there or in the
   * project's folder. None for a harness whose plans live in its messages.
   */
  readonly planFolders?: (install: Install) => readonly string[]
  /**
   * The same folders for one session, from the path of its transcript, which the session
   * itself reported: a terminal whose agent was started with another home (as a second
   * account's) keeps its plans there, which the runner's own install cannot tell.
   * Empty where the path says nothing.
   */
  readonly planFoldersOf?: (transcript: string) => readonly string[]
  /**
   * The folders under its home that it writes for itself (its plans, memory, conversations,
   * logs), not for the person: what an agent writes there is no work the person asked for, and
   * what it writes elsewhere in its home (a skill, a settings file) is.
   */
  readonly bookkeeping?: (install: Install) => readonly string[]
  /**
   * The same folders for one session, from the path of its transcript, as `planFoldersOf`:
   * a terminal started with another home keeps them there. Empty where the path says nothing.
   */
  readonly bookkeepingOf?: (transcript: string) => readonly string[]
  /**
   * Whether a conversation of this id can still be found in its files, by `stat` and
   * `readdir` alone: it never opens one. `gone` only where the file is missing from a folder
   * that holds such files and is there; any other failure is `unknown`.
   */
  readonly conversation: (
    install: Install,
    sessionId: string,
    known?: Known,
  ) => Promise<Conversation>
  /**
   * The same check for many rows of one list: each folder is read once for the scan's life,
   * so make one per pass. `known` is the transcript path the session reported at bind, which
   * finds a session whose harness a wrapper pointed at another home than `install.env` says.
   */
  readonly conversations: (install: Install) => ConversationScan
  /** Whether its own configuration lists Novadeck's plugin as installed. */
  readonly connected: (install: Install) => Promise<boolean>
  /** Its plugin commands, run in order. */
  readonly connect: (install: Install) => readonly Command[]
  readonly disconnect: readonly Command[]
  /**
   * For a harness Novadeck connects with no command of its own, as opencode, whose plugin
   * its shim loads per launch and which keeps no list of plugins Novadeck may write to: a
   * file of Novadeck's own, in its plugin directory, that connecting writes and
   * disconnecting removes, before and after its (empty) commands. `connected` reads it.
   */
  readonly marker?: (install: Install) => string
  /**
   * The shell it runs its hook commands in on `platform` (see `hook-command.ts`), or the
   * command for `event`, as Claude Code's status line, where that runs in another.
   */
  readonly hookDialect: (platform: NodeJS.Platform, event?: string) => Dialect
  /**
   * The command its plugin runs for a hook `event`, in that shell: `hookCommand`'s, with
   * what it prints without Novadeck.
   */
  readonly hook: (platform: NodeJS.Platform, event: string) => string
  /**
   * Its plugin's manifests, hook registrations and MCP server, relative to its plugin
   * directory. The MCP server starts as `launchers.mcp` says, and the hooks as `machine`
   * lets them.
   */
  readonly files: (
    platform: NodeJS.Platform,
    launchers: Launchers,
    machine?: Machine,
  ) => readonly File[]
  /**
   * Where the agent keeps a copy of the plugin it installed, and the files of it that must
   * match Novadeck's, for a harness that copies its plugin as it installs it: where they
   * differ, as once a Novadeck renders them otherwise, the plugin is installed again.
   */
  readonly installed?: {
    readonly directory: (install: Install) => string
    readonly files: readonly string[]
    /**
     * Compared only while the shipping gate is on, or just after it was switched, which
     * is when its hooks differ from the copy: with the gate off and never on, nothing
     * is compared, as before.
     */
    readonly gated?: boolean
  }
  /**
   * What keeps its messaging from working whole once connected, where something does, as
   * Antigravity's own status line on Windows (`AgentIntegration.limited`).
   */
  readonly limited?: (install: Install) => Promise<AgentIntegration["limited"]>
  /** Asking it for the usage windows its records leave out; none where they tell them all. */
  readonly limitsReading?: LimitsReading
  /**
   * Asking it for its account's windows with no session running; none where its program has
   * nothing to ask, as a harness that runs on other makers' accounts.
   */
  readonly accountReading?: AccountReading
  /**
   * Changes its own settings once connected, and puts them back before disconnecting, for
   * what it offers no way to set per launch, as Antigravity's status line.
   */
  readonly settings?: {
    readonly apply: (install: Install) => Promise<void>
    readonly revert: (install: Install) => Promise<void>
  }
  /**
   * Programs Novadeck's shells put first on PATH while it is connected; `machine` is what the
   * machine does to a hook.
   */
  readonly shims?: (platform: NodeJS.Platform, machine?: Machine) => readonly File[]
  /**
   * What shows a command starts no interactive session (see the runner's
   * `terminals/commands.ts`): its `commands` other than a session, as the first word that is
   * not an option; its help and version `flags`, anywhere; the options that `takesValue`,
   * whose next word is theirs; and those of them that `takesMany`, whose later words are
   * theirs too, up to the next option. Its `print` flags, anywhere, run it on a prompt, so
   * they make the command a session's use whatever else it has; none where it has none.
   */
  readonly nonSession: {
    readonly commands: readonly string[]
    readonly flags: readonly string[]
    readonly takesValue: readonly string[]
    readonly takesMany: readonly string[]
    readonly print: readonly string[]
  }
  /** Where its actors' transcripts are, and what each of their records says. */
  readonly transcripts?: {
    /**
     * The transcript of a session's root, or of one of its subagents by its own id, given
     * the root's as the session's hooks reported it; undefined when it cannot be found.
     * The reported root is checked: where it holds no file, the session's own file is
     * looked for by id in the store the path names (see `reportedOr`), and the reported
     * path is kept only where none is found, as one not written yet.
     */
    readonly locate: (
      root: string,
      sessionId: string,
      subagent: string | null,
    ) => Promise<string | undefined>
    /** The items one line of it records, oldest first; none for a line of anything else. */
    readonly items: (line: string) => readonly TranscriptEntry[]
    /**
     * The shapes one line of it holds, each read, skipped knowingly or unknown to `items`
     * (see shapes.ts): how a record a harness release added, which `items` drops without a
     * word, is caught.
     */
    readonly shapes: (line: string) => readonly Shape[]
    /**
     * The images of the person's prompt that one line holds, in the order its items list them
     * (`TranscriptEntry.images` numbers them by their place here); none for any other line.
     */
    readonly images: (line: string) => readonly ImageSource[]
    /**
     * The folder under which the session keeps the images it saved for a prompt, from its
     * transcript's path, for a harness whose lines name a file rather than hold the bytes; the
     * runner reads a file of `images` only from there. Absent where lines hold the bytes.
     */
    readonly imageFolder?: (transcript: string, sessionId: string) => string | undefined
    /**
     * Whether a shape of that key sits inside the conversation: a block of the person's or
     * the agent's message, or a step of theirs. One `shapes` calls unknown there is words
     * the chat may be missing, which it tells the person; any other unknown shape is
     * metadata, which a harness release adds often, and only the runner's log tells.
     */
    readonly conversational: (key: string) => boolean
    /**
     * Where one line stands in it, where the line says (Antigravity's `step_index`), growing
     * through the conversation though lines may come out of order: what the runner keeps an
     * interruption the transcript doesn't record against (`records` false), as a rewrite of
     * the file that keeps each step's index keeps the mark's place, where a byte offset would
     * not. None for a harness that records its own.
     */
    readonly step?: (line: string) => number | undefined
  }
  /**
   * The plans one line of its transcript or rollout records, as its own decoders read
   * them, each with when it was written: how a plan it presented as text, which no file
   * of its own holds, is read back once its hooks and activity are gone.
   */
  readonly plans?: (line: string) => readonly WrittenPlan[]
  /**
   * Whether the shipping gate is its hook alone: no permission dialog of its own stands behind a
   * hook that says nothing (opencode's built-in default allows a shell command, and pi never
   * asks). The gate's deny is then the hook's refusal, a permitted command's permits are spent
   * at the call, and where the runner gives no answer the relay refuses what looks like shipping
   * (`backend/relay`, `hook_gated`, pinned equal to this by its `rule-cases.json`).
   */
  readonly hookGate?: true
  /** How much of each feature Novadeck tells of it, from the sources its adapter reads. */
  readonly coverage: AgentCoverage
  /**
   * Whether work a turn leaves running, as a background subagent or command, wakes the
   * agent with a turn of its own once done, so it works on until then (see
   * dev-docs/harness-coverage.md, "Activity").
   */
  readonly wakes: boolean
  /**
   * Whether it says more of how a turn ended than its Stop hook, after the person's
   * Escape: Claude Code's transcript and Codex's `Interrupt` hook and rollout record the
   * interruption or the finish, and their Stop fires for a turn they took the key just
   * after the reply of, so the Stop alone is not the end. Antigravity fires its Stop only
   * for a turn that finished, so there it is (see dev-docs/harness-coverage.md, "Escape against
   * a reply on its way").
   */
  readonly records: boolean
  /** How it starts: plain, on a first prompt, or continuing a session, on a model of its own. */
  readonly launch: LaunchProfile
  /** How it takes part in agents' messaging: what its hooks print, and how it behaves. */
  readonly messaging: MessagingProfile
  /**
   * How a release of it takes part in agents' messaging, where that differs from `messaging`,
   * by the version its session is bound with; `messaging` holds where the version is unknown.
   */
  readonly messagingAt?: (version: string) => MessagingProfile
  /** How its input box reads off its screen, which a prompt checks before and after it pastes. */
  readonly box: BoxProfile
  /** Where it draws its own things at its input, for the chat's live slice. */
  readonly slice: SliceProfile
  /**
   * The variable of its hooks' environment that names its own process, as Claude Code's
   * `CLAUDE_PID`, where it sets one: the hook names the agent that ran it by that, and
   * otherwise by the nearest ancestor process of its name. The relay forwards it (the
   * runner's `hookVariables`).
   */
  readonly pidVariable?: string
  /** The normalized facts in one of its hooks' reports; none for one it ignores. */
  readonly decode: (report: Report) => readonly HarnessEvent[]
  /**
   * The session and transcript any of its hooks' reports names, where one that is not its
   * session start names them too (Claude Code's and Codex's), so a session bound without a
   * transcript learns it from a later report. Absent where its other reports already
   * observe the session with its transcript, as Antigravity's hooks do.
   */
  readonly transcriptOf?: (report: Report) => { sessionId: string; transcript: string } | undefined
  /**
   * The release of the process a report came from, where the report names it whether or not
   * a session is bound: what `messagingAt` reads while the session's binding names none yet.
   */
  readonly processVersion?: (report: Pick<Report, "event" | "payload">) => string | undefined
  /**
   * How its TUI's dialogs for requests waiting on the person read on screen and take an
   * answer, so the chat can answer them (see `dialogs.ts`); absent where none can be.
   */
  readonly dialogs?: DialogAdapter
  /**
   * The fields of its hooks' payloads that hold a command the person may be asked to
   * approve. Reports keep these whole, where they cut all other text, as a dialog's `detail`
   * is the request's own command and a yes runs every line of it.
   */
  readonly commandFields?: readonly string[]
  /**
   * Whether one of its hooks' reports says its prompt shows before any session it names
   * has bound, as Antigravity's status line saying idle with no conversation yet.
   */
  readonly shown?: (report: Report) => PromptShown | undefined
  /**
   * Which screen one of its hooks' reports says it is at before any session, where it says:
   * the screen's look alone decides whether that holds it for the person.
   */
  readonly startupScreen?: (report: Report) => StartupScreen | undefined
  /**
   * Which of its screens a screen holding it for the person is, read off its rows, where its
   * text tells (its sign-in screen, Codex's hooks review); undefined for any other. Only a
   * screen the startup watch already counts as held is named.
   */
  readonly heldScreen?: (rows: readonly string[]) => StartupScreen | undefined
  /**
   * Whether its screen says it isn't signed in, with its prompt up and a session bound, where
   * it starts so (Claude Code without a login, onboarding done): its first prompt fails.
   */
  readonly signedOut?: (rows: readonly string[]) => boolean
  /**
   * Whether the terminal title it sets, as Novadeck's shells start it (Codex's shim names
   * the title's items), says its prompt shows. It counts only while the terminal's
   * foreground runs a process of the harness's name.
   */
  readonly title?: (title: string, at: number) => PromptShown | undefined
  /**
   * The version of the harness running, read off the rows of its screen, where it draws one
   * (Codex's banner, "OpenAI Codex (v0.166.0)", at each process's start, a resume's too);
   * undefined where they show none. It names the running release, which its records may not.
   */
  readonly screenVersion?: (rows: readonly string[]) => string | undefined
  /**
   * What its version line starts with, and within how many columns, so the runner looks at
   * a screen's rows cheaply on every draw and has `screenVersion` read only those that hold
   * it (Codex: `>_` within the first 8 columns).
   */
  readonly screenMarker?: { readonly text: string; readonly columns: number }
  /** Whether the terminal title it sets says a turn runs, as Codex's Working does. */
  readonly titleWorking?: (title: string) => boolean
  /**
   * Whether Novadeck's hooks run for it in `cwd`: Codex runs them only once the person
   * trusts them, and the person's own settings may turn them, or Novadeck's plugin, off
   * (Claude Code's `disableAllHooks` or `enabledPlugins`, Antigravity's disabled plugin). A
   * prompt it shows counts only then, as nothing could deliver a message, or confirm a ring,
   * without them. `where` holds the terminal's own program and environment where the runner
   * can tell them. Undefined when the harness couldn't answer; trusted when omitted.
   */
  readonly hooksTrusted?: (where: Where, cwd: string) => Promise<boolean | undefined>
  /**
   * Whether the session a title shows, whose id starts with `prefix`, is one it just
   * started as a new root (Codex's /clear), not another it only shows, as a forked side
   * conversation or a spawned agent: only then does a title naming another session end
   * the bound one's binding. `holds` tells whether a process of the terminal's
   * foreground group, where the harness runs, holds a file open, where the platform
   * tells; `turning`, whether a turn ran as the title came. Where omitted, nothing but the session's own hooks ends it.
   */
  readonly startedSession?: (
    where: Install,
    prefix: string,
    since: number,
    holds?: (path: string) => Promise<boolean | undefined>,
    turning?: boolean,
  ) => Promise<boolean>
  /**
   * Whether a session its hooks name is one the harness keeps beside its root, never the
   * terminal's own, though its start names a transcript as a root's does: Codex's `/side`
   * conversation from 0.171.0, whose rollout says so. Its `session-observed` binds nothing and
   * names no new root. Where omitted, every session its hooks name may.
   */
  readonly aside?: (event: SessionObserved) => Promise<boolean>
  /**
   * Whether a session its hooks name as freshly started is a root of its own, by its
   * transcript, not one kept beside the root nor an agent it spawned: asked of one started by
   * the process of the bound session, which such a root replaces, as Codex's `/new` does.
   * Where omitted, a fresh start never replaces a bound session.
   */
  readonly freshRoot?: (event: SessionObserved) => Promise<boolean>
  /**
   * The variables of its process that say where it lives and which program it runs (as
   * Codex's `CODEX_HOME`), read from the terminal's own process where the platform tells,
   * for asking it about its hooks and sessions.
   */
  readonly environment?: readonly string[]
  /**
   * Follows a bound session's own sources beyond its hooks, as its transcript, emitting
   * what they say until `signal` aborts.
   */
  readonly watch?: (
    run: Run,
    signal: AbortSignal,
    emit: (event: HarnessEvent) => void,
  ) => Promise<void>
  /**
   * Follows one of a bound session's subagents, by its id, in its own sources, for what
   * ends its turn that no hook reports, as Codex's rollout records a request dismissed
   * with Esc: from `since` until `signal` aborts. Novadeck follows it while that
   * subagent's request waits, from when its oldest still waiting was asked, or, where
   * `watchesRunning` says, for as long as it runs, from its start.
   */
  readonly watchActor?: (
    run: Run,
    actor: string,
    since: number,
    signal: AbortSignal,
    emit: (event: HarnessEvent) => void,
  ) => Promise<void>
  /**
   * Whether `watchActor` follows every running subagent, not only one with a request
   * waiting: where a subagent's turn may end in its own sources alone, as a Codex
   * subagent's aborts when the root closes it.
   */
  readonly watchesRunning?: true
  /**
   * What it runs apart from any one terminal's processes, shared with the person's other
   * sessions, which a terminal's close leaves running though its agent started it, as Claude
   * Code's background service.
   */
  readonly apart?: Apart
  /** The sessions it runs in that service, where a terminal may show them (Claude Code's ←). */
  readonly background?: BackgroundSessions
  /**
   * How long, in milliseconds, its agent is left running after a turn's end was told before
   * Novadeck ends it: where its hook reports a turn's end before the agent has saved the
   * conversation, so ending it at once leaves the conversation looking interrupted, which its
   * next process resumes and runs by itself (Antigravity's, as it starts).
   */
  readonly saveMs?: number
  /**
   * Set where a process that starts resumes the conversations of its home that look
   * interrupted, running them by itself (Antigravity's 1.5.17, as it starts), and a conversation
   * whose process ends mid-turn looks so. A terminal closed while its agent works then has the
   * turn stopped first, as the person's Stop does, so the work they closed isn't carried on
   * by the next agent started there. Unset for Claude Code, Codex, opencode and pi, which
   * leave an interrupted conversation as it is until the person resumes it.
   */
  readonly resumesInterrupted?: true
}

/**
 * A process a harness runs apart from a terminal, named as the harness recorded it, so it
 * is known only while its pid still names it: `start` as Linux's /proc/<pid>/stat holds it
 * (clock ticks since boot) or as macOS's `ps -o lstart` gives it in UTC.
 */
export type ApartProcess = { readonly pid: number; readonly start: string }

/**
 * Read as a terminal closes, before its agent is hung up, from the harness's own files,
 * never written: the processes the close leaves, with all they run, though the agent started
 * them and they still lead back to it. `transcript` is the closed session's: it says where the
 * harness kept its files for that terminal, which its shell may have moved from where the
 * runner would look. Without it, none.
 */
export type Apart = (closed: {
  readonly transcript?: string | undefined
}) => Promise<readonly ApartProcess[]>

/**
 * What a harness that runs sessions in a background service says of one, by the folder it keeps
 * it in (`Background.job`), so Novadeck can tell which terminal shows it.
 */
export type BackgroundSessions = {
  /**
   * The process of a terminal's `session` whose conversation went on as `job`, now session
   * `next`, as the harness's own files say, which are only read; undefined where they don't say
   * so. A hint: the process is the caller's to check, and its absence says nothing.
   */
  readonly parked: (
    job: string,
    session: { readonly pid: string; readonly sessionId: string },
    next: string,
  ) => Promise<ApartProcess | undefined>
  /**
   * The name of the folder the session of a terminal's own process went on in, if it did, as the
   * harness's own files say, found from `path`, a transcript or a job's folder of its.
   */
  readonly moved: (
    path: string,
    session: { readonly pid: string; readonly sessionId: string },
  ) => Promise<string | undefined>
  /**
   * The process the service runs the session as now, as the harness's own files say, which are
   * only read; the process is the caller's to check. Undefined where none is named: the session
   * resumes in a terminal as any other.
   */
  readonly running: (job: string) => Promise<ApartProcess | undefined>
  /** The words that show in a terminal the session the service runs, which runs on. */
  readonly attach: (job: string) => readonly string[]
  /**
   * A hook's answer `stdout` with `sequence` added, for the harness to write to the terminal that
   * shows the session, and to no other; the agent never sees it.
   */
  readonly showing: (stdout: string, sequence: string) => string
}

/**
 * What a harness knows of agents' messaging (see dev-docs/agent-messaging.md): what its hooks
 * print when they ask Novadeck, each a whole line of the JSON it reads, and how it
 * behaves, so shared code never asks which harness it is. Nothing here says how it draws
 * its screen: the doorbell's checks are the same for every TUI.
 */
export type MessagingProfile = {
  /**
   * The hook events that ask, and when each fires: as a turn ends, as a prompt starts it, or
   * as a tool call of the turn finishes (`tool`, which delivers only the lead's messages).
   */
  readonly asks: { readonly [event: string]: "stop" | "prompt" | "tool" }
  /**
   * What a hook prints with nothing to deliver, as it does without Novadeck: by event, and
   * for any other (`*`). The relay prints the same when Novadeck can't answer.
   */
  readonly silent: { readonly "*": string; readonly [event: string]: string }
  /**
   * A Stop's answer that continues the turn with a delivery, given what the Stop hook
   * reported (its `payload`), where the harness reads one shape or another by its version.
   */
  readonly stop: (delivery: string, payload?: Report["payload"]) => string
  /** A prompt's answer that adds a delivery to what the model sees, apart from the prompt. */
  readonly prompt: (delivery: string) => string
  /**
   * A tool call's answer, for the hook `event` that asked, that adds a delivery to what the
   * model reads next, beside the tool's result, while its turn runs. Present exactly where
   * `asks` has a `tool` event; Antigravity's PreInvocation asks before every model call
   * already.
   */
  readonly call?: (delivery: string, event: string) => string
  /**
   * Whether a prompt-time delivery lasts only for the model call it was printed for, so
   * each later call of the turn gets it again, as in Antigravity before 1.5.18.
   */
  readonly reinjectPerCall: boolean
  /**
   * Whether its prompt-time hook asks before every model call of a turn, so a lead's message
   * reaches the agent at its next model call, whether or not what it printed lasts (as in
   * Antigravity). Implied by `reinjectPerCall`.
   */
  readonly asksEveryCall?: true
  /**
   * Whether a prompt given while a turn runs runs its prompt hook as it is queued, not as it
   * is sent. What that hook prints rides the queued prompt, which the person or a Stop may
   * still take back out of the queue, so it delivers nothing; the running turn's Stop does.
   * Omitted where the prompt hook runs with the prompt that goes to the model.
   */
  readonly promptHookOnQueueing?: true
  /**
   * Which session its messages are for: the one bound (`binding`), or, where its hooks
   * name subagents' sessions alike, the one its status line names (`status-line`).
   */
  readonly root: "binding" | "status-line"
  /**
   * The asks whose printed text stays in the session's context for its later turns, until
   * a compaction its hooks report (`compacted`): there Novadeck gives the rules note of
   * its deliveries in full once, and a short pointer after. Elsewhere, as where an
   * injection lasts one model call (Antigravity's) or no hook tells of a compaction, every
   * delivery carries the note in full.
   */
  readonly lasting: readonly ("stop" | "prompt" | "tool")[]
  /**
   * The lines that, typed and submitted at its prompt, make the agent exit, as the person
   * leaves it; the runner takes the end that follows for theirs.
   */
  readonly exitCommands: readonly string[]
  /** The key that queues the person's prompt for after the turn, as Codex's Tab. */
  readonly queueKey?: string
  /** Whether a failed turn fires nothing, so its turn may only end with its next prompt. */
  readonly silentOnFailure: boolean
  /**
   * What an Escape in its question dialog does: `interrupts`, as Claude Code's and Codex's
   * end the turn there, or `skips`, as Antigravity's skips the question on screen and the
   * turn goes on with that answer (see dev-docs/harness-coverage.md). A skipping Escape ends
   * no turn for delivery or the agent's activity. An Escape in a confirmation ends the turn
   * in all three.
   */
  readonly questionEscape: "interrupts" | "skips"
  /**
   * Whether its box takes a prompt at once while only work a stopped turn left running
   * runs (background subagents and shells): the doorbell may ring it then, once its screen
   * shows the box empty. Otherwise that work holds its messages until it ends.
   */
  readonly promptsInBackground: boolean
  /**
   * Whether it takes its MCP servers' tools only as a turn starts, so a turn started before
   * Novadeck's server listed its tools has none of them to its end: the doorbell then
   * rings it only once that server has (or after a while, so a ring isn't lost), and a
   * task never starts it from its command line, whose prompt would go first.
   */
  readonly toolsAtTurnStart: boolean
  /**
   * Where its hooks name no prompt (as Antigravity's, whose every turn decodes as
   * harness-started), what one line of its transcript records as typed into its box, if
   * that is what it records: from it the runner's `typed-prompts.ts` tells a root turn's
   * prompt.
   */
  readonly typedEntry?: (line: string) => UserEntry | undefined
}

/**
 * How a harness starts in a terminal, as the words a shell runs: the program first, then the
 * model and effort `choose` puts right after it.
 */
export type LaunchProfile = {
  /** How it starts without a prompt. */
  readonly start: readonly string[]
  /**
   * How it starts with `line` as its first prompt, which it submits only once past its
   * startup screens; undefined where it may not here, as Antigravity anywhere, whose
   * prompt waits neither for its trust dialog nor for its MCP servers' tools.
   */
  readonly initialPrompt: (
    line: string,
    place: { readonly install: Install | undefined; readonly cwd: string },
  ) => Promise<readonly string[] | undefined>
  /**
   * The words that continue its session by id, with the model and effort `choose` puts,
   * where each is given: after its program, or where its resume command takes its options.
   * Then the `kept` flags of the launch it resumes (see `kept`), but for the model and effort
   * `choice` sets itself. `transcript` is the session's file as its harness named it at bind,
   * where the runner has it: for a harness whose resume by id asks a question from another folder
   * than the session's (pi's), and which takes the file itself. `args` are an agent's own for
   * this launch (`open_agent`'s), after the kept flags, as given.
   */
  readonly resume?: (
    session: string,
    choice?: Choice,
    kept?: readonly string[],
    transcript?: string,
    args?: readonly string[],
  ) => readonly string[]
  /**
   * The flags of a launch a resume carries over, from the words an agent was started with
   * after its program, as words `resume` gives: its permission or approval mode, sandbox,
   * model and effort, which it doesn't remember with the session. Never a prompt, a
   * positional, the session, a print mode or a flag it doesn't know (`kept-flags.ts`).
   */
  readonly kept?: (argv: readonly string[]) => readonly string[]
  /**
   * The model and effort that words `kept` gave set, as a new agent of this harness, started
   * by an agent of its own, takes them for its own: none of its other flags (`chosenFlags`).
   */
  readonly chosen?: (kept: readonly string[]) => Choice
  /**
   * Whether a resume of `claim` worked, from what the terminal shows so far: its bound
   * session (Claude Code's and Antigravity's id equals the claim) and whether its prompt
   * shows (Codex has no id before its first prompt, so reaching ready is its sign).
   * `failed` where it shows it started something else; `waiting` while neither is told.
   */
  readonly resumed: (claim: string, seen: ResumeSeen) => "worked" | "waiting" | "failed"
  /**
   * Of words `kept` gave, those a flag at a time that its harness forgets on a bare resume
   * and so are given back: a flag with its value, if it takes one, for each. The rest it
   * remembers with the session.
   */
  readonly forgets?: (kept: readonly string[]) => readonly (readonly string[])[]
  /**
   * The models it can start with on this machine, each with the reasoning efforts it takes;
   * none where that can't be told. It runs no command.
   */
  readonly models: (install: Install) => Promise<readonly Model[]>
  /**
   * The efforts it takes on a model `models` doesn't list, as named by hand: an alias, a model
   * newer than its list, one of a provider's it hasn't cached. The harness itself judges the
   * model once it starts; these are only the efforts its launch can carry for one.
   */
  readonly unlistedEfforts: (install: Install, model: string) => Promise<readonly Effort[]>
  /** The words that go right after its program to start it with this model and effort. */
  readonly choose: (choice: Choice) => readonly string[]
  /**
   * The flags an agent may not give it in `open_agent`'s `args` (`launch-args.ts`): those
   * Novadeck sets itself or takes in a field, and those that would cut it off from Novadeck.
   */
  readonly owned: OwnedFlags
}

/** What a terminal shows while a resume runs. */
export type ResumeSeen = {
  /** The session its hooks bound, if any. */
  readonly sessionId: string | null
  /** Whether its prompt shows. */
  readonly ready: boolean
  /** How long it has shown, in milliseconds; 0 while it does not. */
  readonly readyMs: number
}

/** The model and reasoning effort an agent starts with; none leaves its own. */
export type Choice = {
  readonly model?: string
  readonly effort?: Effort
}

/**
 * Something a transcript recorded as typed into the agent's box: its text; when, rounded
 * down where the transcript is coarser (Antigravity's is to the second); and its place in
 * the transcript (`id`, growing with each step), where the transcript gives one.
 */
export type UserEntry = {
  readonly text: string
  readonly at: number | null
  readonly id: number | null
}

/**
 * What `profile`'s hook prints for `event` with nothing to deliver: its own answer, never
 * one an object inherits (an event named `constructor` gets the `*` answer).
 */
export const silentFor = (profile: MessagingProfile, event: string): string =>
  (Object.hasOwn(profile.silent, event) ? profile.silent[event] : undefined) ?? profile.silent["*"]

/** How an agent starts a program of Novadeck's: a file, by its absolute path, and arguments. */
export type Start = { readonly command: string; readonly args?: readonly string[] }

/**
 * How agents start what Novadeck installs for them: its MCP server, which they start
 * without a shell that could expand a variable.
 */
export type Launchers = {
  readonly mcp: Start
  /** The hook's launcher, by its path, which Novadeck's shells name in NOVADECK_HOOK. */
  readonly hook?: string
}

/** What the machine does to a hook before the hook's own command runs. */
export type Machine = {
  /**
   * Whether cmd prints something of its own before any command it runs, as an AutoRun
   * (the machine's or the person's account's, `HKLM` or
   * `HKCU\Software\Microsoft\Command Processor\AutoRun`) of `chcp 65001` without `>nul`
   * does, for a harness that runs its hooks in cmd without `/d`: ahead of the hook's
   * answer, which a harness that reads it as JSON then can't.
   */
  readonly cmdPrints?: boolean
  /**
   * For a harness that runs its hooks through the `cmd` it finds on PATH: the folder (a path
   * cmd reads unquoted) holding Novadeck's `cmd.exe` pass-through, which runs the real cmd with
   * `/d` for Novadeck's own hooks, so the AutoRun does not print ahead of their answers. Its
   * shim puts the folder first on PATH for the agent alone. Set only where the pass-through
   * is installed and is the shipped one. It covers the agent in Novadeck's terminals only, so
   * `cmdPrints` stays set.
   */
  readonly cmdShimDir?: string
  /**
   * Set beside `cmdShimDir`: a folder of Novadeck's own (a path cmd reads unquoted) holding the
   * hooks a global plugin can't register where cmd prints, as Antigravity's PreToolUse, which
   * its shim adds to the session (`--add-dir`), so they run in Novadeck's terminals alone.
   */
  readonly hooksFolder?: string
  /**
   * Where agents' worktrees live (`~/.novadeck/worktrees`). A shim gives it to its harness
   * while the folder exists, as `--add-dir` or, for Claude Code, in the settings it passes, so
   * the harness may write there under the person's own permission mode.
   */
  readonly worktreesRoot?: string
  /**
   * Whether the Experimental shipping gate is on: Claude Code's per-launch settings then
   * register its PreToolUse hook for shell commands, and Codex's plugin widens its PreToolUse
   * matcher to them, Antigravity's shim passes its rules, and opencode's plugin waits for the
   * runner's answer to a shell command. Absent when it is off, and every file is written as it
   * always was.
   */
  readonly shippingGate?: boolean
  /**
   * The folders the person's own Codex config lets a session write besides its own
   * (`sandbox_workspace_write.writable_roots`, read from it, never written), which Codex's shim
   * passes on beside the worktrees' folder, as its setting replaces the config's list.
   */
  readonly codexRoots?: readonly string[]
  /**
   * Novadeck's capture of an agent's commands' output (Linux and macOS): what a command's
   * bash loads through BASH_ENV, and the folder a command's zsh is given as ZDOTDIR. A shim
   * sets both for its harness's commands alone, where the harness writes their output
   * nowhere Novadeck can read while they run (Codex); see backend/runner/src/shell/capture.ts.
   */
  readonly capture?: { readonly bashEnv: string; readonly zdotdir: string }
  /**
   * The folder (a path cmd reads unquoted) holding Novadeck's PowerShell pass-through as
   * `pwsh.exe` and `powershell.exe` (Windows), which captures a command's output as it
   * runs it: a shim puts it first on PATH for its harness alone, where the harness finds its
   * shell through PATH (Codex). Set only where the pass-through is installed and is the
   * shipped one.
   */
  readonly pwshShimDir?: string
}

/** A plan a transcript or rollout line records, and when it was written where it says. */
export type WrittenPlan = { readonly source: PlanSource; readonly at: number | null }

/**
 * An item of a transcript, before the runner numbers it. The images a prompt carried are
 * numbered within their line (`ImageSource`'s order), and the runner adds where the line ends.
 */
export type TranscriptEntry = Omit<TranscriptItem, "index" | "images"> & {
  readonly images?: readonly { readonly index: number; readonly mime: string | null }[]
}

/**
 * An image a transcript line holds, to be shown later: its bytes inline (base64), as Claude
 * Code and Codex record them, or the file the harness saved it in, as Antigravity does. A file
 * is only read from the folder `imageFolder` names.
 */
export type ImageSource =
  | { readonly mime: string | null; readonly base64: string }
  | { readonly mime: string | null; readonly file: string }

/**
 * A harness's transcript decoder without its shape lists, which the harness adds beside
 * it: the lists read the decoder's own helpers, so they live in a module of their own.
 */
export type TranscriptDecoder = Omit<
  NonNullable<Harness["transcripts"]>,
  "shapes" | "conversational"
>

/** A session bound to a terminal, as a harness's `watch` follows it. */
export type Run = {
  readonly sessionId: string
  readonly instance: string | null
  /** Its transcript, as its hooks named it. */
  readonly transcript: string
  /**
   * The folder Novadeck writes the harness's own files to (`Install.plugin`), for a harness
   * whose plugin keeps a record of its own beside the harness's transcript; asked for only by
   * the watch that reads one.
   */
  readonly plugin?: () => Promise<string | undefined>
}
