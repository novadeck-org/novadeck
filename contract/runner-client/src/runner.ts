import {
  contract,
  maxUploadBytes,
  maxUploadPartLength,
  uploadPartsAtSince,
  answerReaders,
  maxVoicePartLength,
  compatibility,
  type AgentDetail,
  type AccountLimits,
  type AgentIntegration,
  type AgentName,
  type Approval,
  type ApprovalAnswer,
  type OwedWakes,
  type WakesAnswer,
  type AskAnswer,
  type CompanionChange,
  type CompanionItem,
  type ClosedTerminal,
  type Device,
  type CompanionWindow,
  type FeedbackDraft,
  type CheckoutState,
  type CheckoutUpdate,
  type ProjectSync,
  type FolderListing,
  type ForgeIntegration,
  type ForgeName,
  type HistoryChange,
  type InboxEntry,
  type InterruptResult,
  type QuestionsAnswer,
  type ChangeFileDiff,
  type ChangeRange,
  type ItemContent,
  type FilePart,
  type FolderMatch,
  type WroteFolder,
  type ComputerRequest,
  type ComputerReply,
  type ComputerState,
  type HostLaunch,
  type Machine,
  type MachineInvite,
  type PoolRemovePlan,
  type PoolForgetPlan,
  type PoolLinkPlan,
  type PoolJoinPlan,
  type PoolAdmission,
  type PoolView,
  type MintedDevice,
  type DeviceInvite,
  type DeviceSignIn,
  type Door,
  type Listener,
  type ListenerSettings,
  type TunnelChange,
  type TunnelInvite,
  type TunnelSettings,
  type ServerState,
  type ServerUpdateAnswer,
  type TunnelStatus,
  type MurmurSettings,
  type MurmurState,
  type OriginFailing,
  type WorkAnswer,
  type WorkLeft,
  type PageLook,
  type PageLookAnswer,
  type PageTrouble,
  type PlanSaveResult,
  type Project,
  type RequestAnswer,
  type RunnerSettingsChange,
  type RunnerSettingsState,
  type PreferenceChange,
  type MachineCredential,
  type SessionChange,
  type ProjectsChange,
  type SessionPatch,
  type TourPrepared,
  type SliceChange,
  type TerminalChange,
  type TerminalControl,
  type TerminalMessages,
  type TerminalRings,
  type TerminalRequest,
  type TerminalMove,
  type TerminalMoved,
  type TerminalRequestAnswer,
  type TerminalSummary,
  type TranscriptChange,
  type TranscriptImageResult,
  type VoiceChange,
  type VoiceState,
  type VoiceTranscript,
  type WireClient,
  type WorkChange,
  type WorkMade,
  type WorkClosing,
  type WorkPreview,
  type WorkspaceSession,
} from "@novadeck/protocol"
import { WireError, type ServerIdentity } from "@novadeck/wire"
import {
  connect,
  serves,
  servesValue,
  type Transport,
  type WireStatus,
} from "@novadeck/wire/client"

import { coded, hasCode, lost, type RunnerErrorCode } from "./errors.js"
import { followAll, followRestarting, followSession, type Reset } from "./follow.js"
import { base64Parts } from "./parts.js"
import {
  attachTerminal,
  type AttachedTerminal,
  type AttachMode,
  type ControlHub,
  type TerminalMode,
} from "./terminal.js"

export type ConnectOptions = {
  /** Cancels the initial connection. Afterwards, use `runner.close()`. */
  readonly signal?: AbortSignal
  /** Milliseconds to wait before reconnection attempt `attempt`, counting from zero. */
  readonly retryDelay?: (attempt: number) => number
  /** Milliseconds a connection may take to open and complete its handshake. */
  readonly timeoutMs?: number
}

/**
 * An item of `runner.terminals.watch()`: a runner change, or `reset`, which the client
 * yields before each fresh `changed`…`synced` sequence.
 */
export type TerminalWatchItem = TerminalChange | Reset

/**
 * An item of `runner.companions.watch()`: a runner change, or `reset`, which the client
 * yields before each fresh sequence of items and windows ending in `synced`.
 */
export type CompanionWatchItem = CompanionChange | Reset

/**
 * An item of `runner.history.watch()`: a runner change, or `reset`, which the client
 * yields before each fresh sequence of closed terminals ending in `synced`.
 */
export type HistoryWatchItem = HistoryChange | Reset

/**
 * An item of `runner.works.watch()`: a runner change, or `reset`, which the client yields
 * before each fresh sequence of works ending in `synced`.
 */
export type WorkWatchItem = WorkChange | Reset

// The parts of one upload on their way at once, to a runner that places each by its `at`: enough
// to keep a link with a long round trip busy, few enough (576 KiB of the file) to stay far inside
// the connection's send budget.
const uploadPartsAtOnce = 4

// Each procedure's dotted path in `T`, as `sessions.save`.
type Paths<T, Prefix extends string = ""> = {
  [K in keyof T & string]: T[K] extends { readonly "~orpc": unknown }
    ? `${Prefix}${K}`
    : Paths<T[K], `${Prefix}${K}.`>
}[keyof T & string]

/** A procedure of the runner's contract, by its dotted path. */
export type ProcedurePath = Paths<typeof contract>

export type Runner = {
  readonly status: WireStatus
  /**
   * Whether the runner has the procedure at `path`: one the contract marks `since` a revision
   * newer than the runner's isn't there, and calling it rejects with `UNSUPPORTED` without
   * asking. A UI asks before it offers what such a procedure does. While reconnecting, it
   * answers for the runner it last reached; a runner replaced since shows as a new epoch in
   * `status`, and the UI asks again.
   *
   * With `{ at, value }` it asks instead whether the runner takes `value` at `at` of the
   * procedure's input, where the contract marks it new since a revision (`inputEnum`,
   * `inputUnion`): `at` names the input's keys with `.` between them, `*` for a list's items
   * (`"harness"`), and for a union `value` is the variant's tag value. A call holding such a
   * value rejects with `UNSUPPORTED` without asking the runner.
   */
  supports(path: ProcedurePath, input?: { readonly at: string; readonly value: string }): boolean
  /**
   * Who the runner is: the id it keeps across restarts and updates, which tells one runner from
   * another where an epoch only tells its lifetimes apart, and the name a person knows it by (its
   * machine's, unless set). Undefined from a runner before revision 30. While reconnecting, it
   * answers for the runner last reached.
   */
  readonly identity: ServerIdentity | undefined
  /**
   * Yields the current status, then the latest one after each change, until the runner
   * closes. Quick successive changes may be coalesced. `break` stops it at any time.
   */
  watch(): AsyncIterableIterator<WireStatus>
  readonly projects: {
    list(): Promise<Project[]>
    /**
     * The client names the project with a fresh UUID; a taken one rejects with
     * `CONFLICT`. Without `cwd`, the project opens in the runner owner's home directory.
     */
    create(input: {
      readonly id: string
      readonly name: string
      readonly cwd?: string
    }): Promise<Project>
    rename(input: { readonly projectId: string; readonly name: string }): Promise<Project>
    /**
     * Closes every terminal of the project's sessions, whichever connection controls
     * them, so watchers see each `removed`, then forgets the project, its sessions and its
     * agents' messages. Rejects with `NOT_FOUND` for a project the runner doesn't have, as
     * one already removed, and with `CLOSING` when the runner shuts down first.
     */
    remove(input: { readonly projectId: string }): Promise<void>
    /**
     * The projects as they change, the whole list in the person's order with each one's pin,
     * first and after each change, and a project's sessions in their order once arranged, as
     * `ProjectsChange` says. Opened again after each
     * reconnection, starting with the list again. A runner from before revision 5 has none
     * (`supports("projects.watch")`).
     */
    watch(): AsyncIterableIterator<ProjectsChange, undefined>
    /**
     * Keeps the person's arrangement of the projects: `order` by id, first to last, and the
     * ones `pinned`, at most nine, the first in `order` (one `order` doesn't name isn't
     * pinned). Unknown ids are ignored, and projects `order` leaves out follow, in the order
     * they were added.
     */
    arrange(input: {
      readonly order: readonly string[]
      readonly pinned: readonly string[]
    }): Promise<void>
    /**
     * One folder of the project's directory as it is now, by its path from the project's
     * root with `/` between names ("" for the root); the entries come sorted, folders
     * first, and never include `.git`. Rejects with `NOT_FOUND` for a project the runner
     * doesn't have, and `INVALID_DIRECTORY` for a folder that is missing, no folder, or
     * outside the project's directory.
     */
    folder(input: { readonly projectId: string; readonly folder: string }): Promise<FolderListing>
    /**
     * How the project's own checkout stands against its remote's main: how far behind it is
     * where it is on main with main ahead of it, how many times the runner moved it, and the
     * commit it is at. Rejects
     * with `NOT_FOUND` for a project the runner doesn't have.
     */
    checkout(input: { readonly projectId: string }): Promise<CheckoutState>
    /**
     * Fast-forwards the project's own checkout to its remote's main on the person's say, tracked
     * changes allowed; `ok: false` says git's reason. Rejects with `NOT_FOUND` for a project the
     * runner doesn't have.
     */
    updateCheckout(input: {
      readonly projectId: string
      /** A repository nested in the project, by its `sync` path; the project's own when omitted. */
      readonly path?: string
    }): Promise<CheckoutUpdate>
    /**
     * How each git repository in the project stands against its origin's main, and what the
     * last move of main brought that the person has not seen (revision 23; ask
     * `supports("projects.sync")` first). Rejects with `NOT_FOUND` for a project the runner
     * doesn't have.
     */
    sync(input: { readonly projectId: string }): Promise<ProjectSync>
    /**
     * The person saw what main's last move in the repository at `path` brought: it is gone for
     * every client (revision 23, as `sync`).
     */
    syncSeen(input: {
      readonly projectId: string
      readonly path: string
      /** The commit the landing it saw ended at: a newer landing stays. */
      readonly to?: string
    }): Promise<void>
  }
  readonly sessions: {
    list(input: { readonly projectId: string }): Promise<WorkspaceSession[]>
    /** The client names the session with a fresh UUID; a taken one rejects with `CONFLICT`. */
    create(input: {
      readonly id: string
      readonly projectId: string
      readonly name: string
    }): Promise<WorkspaceSession>
    rename(input: { readonly sessionId: string; readonly name: string }): Promise<WorkspaceSession>
    /**
     * Keeps the person's arrangement of the project's sessions: `order` by id, first to last.
     * Ids the project doesn't have are ignored, and sessions `order` leaves out follow, in
     * the order they had.
     */
    arrange(input: { readonly projectId: string; readonly order: readonly string[] }): Promise<void>
    /**
     * Closes every terminal of the session, whichever connection controls them, keeping each
     * in History, so watchers see each `removed`, then forgets the session. Rejects with
     * `NOT_FOUND` for a session the runner doesn't have, as one already removed, with
     * `CONFLICT` for the project's last session, and with `CLOSING` when the runner shuts
     * down first.
     */
    remove(input: { readonly sessionId: string }): Promise<void>
    /**
     * Replaces the session's `state`, which the runner stores without reading, and its
     * `visitedAt`: null while the person has never had it open.
     */
    save(input: {
      readonly sessionId: string
      readonly state: string
      readonly visitedAt: number | null
    }): Promise<void>
    /**
     * Changes the session's `state` by `patch`, applied to its JSON as the runner holds it,
     * and `visitedAt` where given; resolves its new revision. `writer` names this client and
     * `base` the revision the patch was made on, which `watch` passes on. A runner from before
     * revision 4 has neither (`supports("sessions.change")`).
     */
    change(input: {
      readonly sessionId: string
      readonly writer: string
      readonly base: number
      readonly patch: SessionPatch
      readonly visitedAt?: number | null
    }): Promise<{ revision: number }>
    /**
     * Every session's changes, as `SessionChange` says: each revision first, then each
     * session as it changes. Opened again after each reconnection, starting with the
     * revisions again.
     */
    watch(): AsyncIterableIterator<SessionChange, undefined>
  }
  readonly terminals: {
    list(input: { readonly sessionId: string }): Promise<TerminalSummary[]>
    /**
     * Starts a shell in the session's project directory unless `cwd` is given. The
     * client names the terminal with a fresh UUID; a taken one, even by an exited
     * terminal the runner still retains, rejects with `CONFLICT`.
     */
    create(input: {
      readonly id: string
      readonly sessionId: string
      readonly cwd?: string
      readonly cols: number
      readonly rows: number
      /**
       * Starts where the runner's saved record of this terminal left off: in its last
       * directory, with its saved transcript shown before the shell's output.
       */
      readonly restore?: boolean
      /**
       * The agent that ran there: while it is connected, the runner resumes the session
       * it last reported in this terminal, and shows no transcript.
       */
      readonly resume?: AgentName
      /**
       * Runs once at the shell's first prompt, as if typed there; never with `restore` or
       * `resume`. A shell that can't run one rejects with `SPAWN_FAILED`.
       */
      readonly command?: string
      /**
       * Its title, the person's; a restored terminal keeps its saved one, and a new one
       * takes the session's next default, when left out.
       */
      readonly title?: string
      /**
       * The agent's request this terminal answers: it takes the title that agent asked
       * for, as the agent's.
       */
      readonly requestId?: string
      /**
       * The History row (`history.list`) to restore as this new terminal, in the row's own
       * directory: an agent resumes, a plain terminal gets a fresh shell with its saved
       * output above. Goes with nothing else but `sessionId`, `cols` and `rows`. Rejects
       * with `NOT_FOUND` for a row the runner doesn't have and `CONFLICT` for one that
       * can't be restored now.
       */
      readonly closed?: string
    }): Promise<TerminalSummary>
    /**
     * Follows agents' requests for a new terminal, made through Novadeck's MCP server,
     * across reconnections. The runner sends each to the client that subscribed last and
     * waits a few seconds for `answerRequest`; iteration ends when the runner closes or on
     * `return()`.
     */
    requests(): AsyncIterableIterator<TerminalRequest, undefined>
    /**
     * Answers a request with the terminal this client opened for it, or why it didn't.
     * Rejects with `NOT_FOUND` once the runner no longer waits for it.
     */
    answerRequest(answer: TerminalRequestAnswer): Promise<void>
    /**
     * Follows agents' requests, made through Novadeck's MCP server, to close a terminal that
     * runs an agent they don't lead, or to lead one, across reconnections. The runner
     * sends each to the client that subscribed last and waits, without a time limit, for
     * `answerApproval` or until it withdraws the request; iteration ends when the runner
     * closes or on `return()`.
     */
    approvals(): AsyncIterableIterator<Approval, undefined>
    /**
     * Answers an approval with the person's choice. Rejects with `NOT_FOUND` once the
     * runner no longer waits for it.
     */
    answerApproval(answer: ApprovalAnswer): Promise<void>
    /**
     * Follows the agents the runner's last stop cut short, which the person is asked whether to
     * wake: the whole list, then again with each change. Only of a runner that supports
     * `terminals.wakes`.
     */
    wakes(): AsyncIterableIterator<OwedWakes, undefined>
    /** The person's answer for the terminals it names; one no longer asked about is ignored. */
    answerWakes(answer: WakesAnswer): Promise<void>
    /**
     * Ends a terminal's lead, as the person: the agent's messages are a peer's from then
     * on. Does nothing for a terminal with no lead; rejects with `TERMINAL_NOT_FOUND` for
     * one the runner doesn't hold.
     */
    release(terminalId: string): Promise<void>
    /**
     * Moves a terminal, and the team it leads, to another session of its project without
     * restarting it (see `terminals.move` in the contract for the handles it keeps and the
     * failures: `TERMINAL_NOT_FOUND`, `NOT_FOUND` or `CONFLICT`).
     */
    move(input: TerminalMove): Promise<TerminalMoved>
    /**
     * Follows every terminal on the runner, across sessions. Each time the stream opens,
     * first and again after every reconnection or retried refusal, it yields `reset`,
     * then `changed` for each terminal, then `synced`. On `reset`, clear the set of
     * reported terminals; at `synced`, forget any terminal not reported since, for
     * example one that ended with a restarted runner. Later events report creation,
     * foreground process, size and exit changes, and `removed` for closed or evicted
     * records. Quick successive changes of one terminal may be coalesced. Refusals such
     * as `RESOURCE_LIMIT` are retried with a growing delay; iteration ends only when
     * the runner closes or on `return()`.
     */
    watch(): AsyncIterableIterator<TerminalWatchItem, undefined>
    /**
     * Closes the terminal for good, whoever controls it: the runner forgets it at once,
     * so `list` omits it, watchers see `removed` and a restart does not bring it back,
     * then ends its shell. Needs no attachment.
     */
    close(terminalId: string): Promise<void>
    /**
     * Renames a terminal; the runner keeps the title and `watch` reports it. Rejects with
     * `TERMINAL_NOT_FOUND` for a terminal the runner keeps nothing of.
     */
    rename(terminalId: string, title: string): Promise<void>
    /**
     * Takes away the title the person gave a terminal, so its title is automatic again:
     * murmur's latest, else the one the agent that opened it gave, or its default.
     * Rejects as `rename` does.
     */
    resetTitle(terminalId: string): Promise<void>
    /**
     * The ids of the terminals, in every session, whose shell holds work a restart would end (a
     * program, an unfinished line, a background or suspended job; for an agent, whose own
     * process resumes, only work beside or under it, as the rule that keeps an idle agent from
     * resting sees it), read from the system now (with `fresh`, by a read that starts after the call), and those the runner couldn't read (`unknown`, never
     * idle). Ask only while someone looks at the answer, or is about to act on it.
     */
    /** The terminal this client's person uses now, or none; see the contract's `terminals.active`. */
    active(terminalId: string | null): Promise<void>
    /** The project this client shows now, or none; see the contract's `terminals.showing`. */
    showing(projectId: string | null): Promise<void>
    /**
     * Tells the runner which terminals this client has in sight, replacing its last list
     * (`terminals.seen`); the runner takes any other as unseen.
     */
    seen(terminalIds: readonly string[]): Promise<void>
    busy(options?: {
      readonly fresh?: true
    }): Promise<{ readonly busy: string[]; readonly unknown: string[] }>
    /**
     * Saves a file pasted into a terminal on the runner's machine, sending it in
     * parts that each fit a message, and resolves with its absolute path there. Rejects
     * with `UPLOAD_TOO_LARGE` past `maxUploadBytes`, before sending anything, and as
     * `rename` does.
     */
    upload(
      terminalId: string,
      file: { readonly name: string; readonly data: Uint8Array },
    ): Promise<string>
    /**
     * Starts a fresh shell in an exited terminal the runner still holds, keeping its id,
     * session and directory, and gives this client control. Attach again for the new
     * screen. Rejects with `CONFLICT` while it runs and `SPAWN_FAILED` when the shell
     * cannot start, which leaves it exited.
     */
    restart(
      terminalId: string,
      options: { readonly cols: number; readonly rows: number; readonly resume?: AgentName },
    ): Promise<TerminalSummary>
    /**
     * Resolves once the runner has granted the attachment; `control` is the default mode.
     * `control-else-observe` takes control where it is free and observes where another client
     * has it, also after a reconnection (an observer then learns of a change of control from
     * the attachment's `onMode`, where the runner supports `terminals.controls`).
     */
    attach(terminalId: string, options?: { readonly mode?: AttachMode }): Promise<AttachedTerminal>
  }
  readonly agents: {
    /**
     * Where each agent stands. With `fresh` the runner reads the person's login environment
     * again first (it spawns their shell), for the look after an install.
     */
    list(options?: { readonly fresh?: boolean }): Promise<AgentIntegration[]>
    /**
     * Where each agent stands, then again each time one's connection changes, opened again
     * after each reconnection (revision 14; ask `supports("agents.watch")` first).
     */
    watch(): AsyncIterableIterator<AgentIntegration[], undefined>
    /**
     * Each agent's account limits, as its program last answered the runner's ask, then the
     * whole list again each time one is read, opened again after each reconnection. The
     * runner asks only while this is followed (revision 65; ask `supports("agents.limits")`
     * first).
     */
    limits(): AsyncIterableIterator<AccountLimits[], undefined>
    /**
     * Follows what the agent in a terminal does, in detail: a snapshot, then another on
     * each change, across reconnections, with a fresh one when the stream is opened again. It
     * follows the terminal from agent to agent; iteration ends once the terminal is gone,
     * when the runner closes, or on `return()`.
     */
    detail(terminalId: string): AsyncIterableIterator<AgentDetail, undefined>
    /**
     * Follows the terminal's live slice: a snapshot, then another on each change, across
     * reconnections, with a fresh one when the stream is opened again; `slice` is null while
     * nothing shows. With `screen`, each change carries the whole screen too. Iteration ends
     * as `detail`'s does.
     */
    slice(terminalId: string, screen?: boolean): AsyncIterableIterator<SliceChange, undefined>
    /**
     * Follows an actor's conversation, by the ref `detail` names it by: every item its
     * harness recorded, then each later one. After a reconnection the items follow again
     * from the start, after a `reset`. Iteration ends once the terminal's agent has left
     * the actor's session, the actor or its transcript is not found, the runner closes,
     * or on `return()`.
     */
    transcript(
      terminalId: string,
      actor: string,
    ): AsyncIterableIterator<TranscriptChange, undefined>
    /**
     * The picture of a prompt image a transcript item lists (`TranscriptItem.images`, by its
     * `sessionId`, `offset` and `index`), as the runner finds it again in the terminal's session: a data
     * URL, or why there is none. Rejects with `NOT_FOUND` where the session or the line is
     * gone.
     */
    transcriptImage(
      terminalId: string,
      image: { readonly sessionId: string; readonly offset: number; readonly index: number },
    ): Promise<TranscriptImageResult>
    /**
     * Gives the terminal's agent a prompt as the person would type it: pasted into its
     * input box, then Enter once exactly the text shows there. Rejects with `CONFLICT`
     * without an agent bound or when its box holds a draft already, `PROMPT_FAILED` when the
     * paste never showed as exactly the text, and `PROMPT_REFUSED`, writing nothing, for
     * text the agent's TUI would read as more than a message: one starting with `/` or `!`,
     * ending in an `@` or `$` mention a picker would take the Enter for, holding a control
     * character, or nothing but white space; see `promptRefusal`. Resolves with the ref its
     * receipt in `detail` has (`ref`, where given, else the runner's), and whether one follows.
     */
    prompt(
      terminalId: string,
      text: string,
      options?: {
        readonly automatic?: true
        readonly along?: true
        readonly ref?: string
        /** Paths `terminals.upload` answered, pasted in as images (ahead of the text unless `at` places them), which may then be empty. */
        readonly images?: readonly string[]
        /** Where each image goes in the text (UTF-16 offsets, one per image, never back); absent, they lead. */
        readonly at?: readonly number[]
        /**
         * The person's own Send over the questions the agent asks, by the refs `detail` names
         * them by, as the person saw them: the runner sets those aside and gives the words, in
         * one step. Any other request still refuses it.
         */
        readonly setAside?: readonly string[]
      },
    ): Promise<{ readonly ref: string; readonly tracked: boolean }>
    /**
     * Answers a request waiting on the person through its dialog in the agent's TUI, by the
     * ref `detail` names it by. Rejects with `NOT_FOUND` for a request it doesn't have,
     * `CONFLICT` when the dialog isn't on screen, isn't recognised or doesn't take that
     * answer, and `DIALOG_CHANGED` when it no longer reads as the one the answer names
     * (nothing pressed either way, and `DIALOG_CHANGED` leaves the dialog as it is), and
     * `ANSWER_FAILED` when the keys didn't take, after which the request's dialog is `raw`,
     * and `PROMPT_REFUSED` when the words that follow it as a prompt are ones `promptRefusal`
     * refuses (nothing pressed), and `WORDS_NOT_SENT` when the answer took but the words that
     * follow it as the agent's next prompt did not go (the dialog was answered).
     */
    answer(terminalId: string, request: string, answer: RequestAnswer): Promise<void>
    /**
     * Writes a raw request's dialog, with the screen as it is, to a file for a bug report or a
     * test fixture, and resolves with its path on the runner's machine. `NOT_FOUND` for a
     * request the runner doesn't have, `CONFLICT` for one whose dialog is not raw.
     */
    saveDialog(terminalId: string, request: string): Promise<{ readonly path: string }>
    takeBack(terminalId: string, permit: string): Promise<{ readonly ended: boolean }>
    /**
     * Presses Escape in the terminal's agent, stopping its turn; `CONFLICT` without one.
     * Resolves with the queued words the agent's box took back, cleared out of it, for the
     * chat to put back in the person's draft (`returned`, null for none, and for Codex);
     * rejects with `BOX_NOT_CLEARED` when the box still holds them: the turn is stopped, and
     * the person is to clear the box in the terminal. `setAside`, the person's own Stop, sets
     * aside the questions it names (by ref) and stops the agent, in one step; without it, or
     * for any other request, a waiting request refuses it (`CONFLICT`).
     */
    interrupt(
      terminalId: string,
      options?: { readonly setAside?: readonly string[] },
    ): Promise<InterruptResult>
    /** Writes keys to the terminal's agent as the person's. */
    keys(terminalId: string, keys: string): Promise<void>
    takeBox(terminalId: string): Promise<{
      readonly returned: string | null
      readonly images?: readonly string[] | undefined
      readonly at?: readonly number[] | undefined
    }>
    putBox(terminalId: string, text: string): Promise<{ readonly placed: boolean }>
    clearBox(terminalId: string, seen: string): Promise<{ readonly cleared: boolean }>
    /**
     * Installs or removes Novadeck's plugin in the agent through its own commands;
     * rejects with `AGENT_SETUP_FAILED` saying why when that did not work.
     */
    set(agent: AgentName, connected: boolean): Promise<AgentIntegration>
  }
  /** The forges whose pull requests the Worktrees panel shows. */
  readonly forges: {
    /**
     * Where each forge stands. With `fresh` the runner reads the person's login environment
     * and each tool's sign-ins again first, for the look after an install or a sign-in; with
     * `cached` it asks no tool, answering with the hosts already known, for the app's start.
     */
    list(options?: {
      readonly fresh?: boolean
      readonly cached?: boolean
    }): Promise<ForgeIntegration[]>
    /** Switches a forge on or off; the switch is kept. */
    set(forge: ForgeName, enabled: boolean): Promise<ForgeIntegration>
  }
  /** Terminals closed in the last 7 days, per project, to restore. */
  readonly history: {
    /** A project's closed terminals, newest first, each with whether it can be restored now. */
    list(input: { readonly projectId: string }): Promise<ClosedTerminal[]>
    /**
     * Follows every closed terminal on the runner, across projects, as `terminals.watch()`
     * follows terminals: each time the stream opens it yields `reset`, every closed
     * terminal as `changed`, then `synced`; at `synced`, forget any not reported since.
     * Later events report a close, a change of availability and `removed` for a restored
     * or pruned row. Iteration ends only when the runner closes or on `return()`.
     */
    watch(): AsyncIterableIterator<HistoryWatchItem, undefined>
  }
  /** Each tracked git worktree against its repository's main branch (Worktrees panel). */
  readonly works: {
    /**
     * Follows every work on the runner, as `history.watch()` follows closed terminals: each
     * time the stream opens it yields `reset`, every work as `changed`, then `synced`; at
     * `synced`, forget any not reported since. Later events report a work changed, or
     * `removed` (by root) once its worktree is closed or no longer tracked. Iteration ends
     * only when the runner closes or on `return()`.
     */
    watch(): AsyncIterableIterator<WorkWatchItem, undefined>
    /**
     * Follows the worktrees the runner starts tracking, as one event each, from now on: nothing
     * before the call is replayed, and opening the stream again after a reconnection replays
     * nothing either (a worktree made while disconnected is not told). Iteration ends only
     * when the runner closes or on `return()`.
     */
    made(): AsyncIterableIterator<WorkMade, undefined>
    /** The person has read the work as it is now; `NOT_FOUND` without a work at `root`. */
    look(root: string): Promise<void>
    /**
     * Shows the work as a changes item on its owner's bar (or, for one with no owner,
     * `terminalId`'s) and gives the item's id; `NOT_FOUND` without a work or a bar.
     */
    show(root: string, terminalId?: string): Promise<{ readonly itemId: string }>
    /**
     * Closes the worktree as the person asks. Without `force`, one that holds uncommitted
     * files or unmerged commits is answered `closed: false` with what it holds. `CONFLICT`
     * (its message says why) while its owner's agent is working in it, when git can't be read
     * or it has submodules.
     */
    close(root: string, force?: boolean): Promise<WorkClosing>
    /**
     * A file of a project (its path from the project's folder) as it would be once the project's
     * works merge onto main: main's copy and each work's hunks of it, read as the worktrees
     * are on disk now.
     */
    preview(projectId: string, path: string): Promise<WorkPreview>
    /**
     * Fetches origin now in every repository the project's works are in; resolves once each
     * fetch has ended, failed or not.
     */
    fetch(projectId: string): Promise<void>
    /**
     * The repositories of the project's works whose origin fails to fetch now, oldest failure
     * first; read from what the runner keeps, without git (revision 19; ask
     * `supports("works.origins")` first).
     */
    origins(projectId: string): Promise<readonly OriginFailing[]>
    /**
     * The worktrees of these terminals that would stay if they closed now, with what each holds;
     * the others go by themselves once their terminal closes (revision 63; ask
     * `supports("works.leaving")` first).
     */
    leaving(terminalIds: readonly string[]): Promise<readonly WorkLeft[]>
    /**
     * What the person said of the worktrees `leaving` named, as their terminals close: each goes,
     * whatever it holds, or stays. Said before closing them (revision 63, with `works.leaving`).
     */
    answerLeaving(answers: readonly WorkAnswer[]): Promise<void>
  }
  /**
   * What agents show and the person attaches beside terminals: items, each held by a
   * terminal's bar or a window, kept across restarts as pointers.
   */
  readonly companions: {
    /** A session's items and windows; `NOT_FOUND` for an unknown session. */
    list(input: {
      readonly sessionId: string
    }): Promise<{ items: CompanionItem[]; windows: CompanionWindow[] }>
    /**
     * Follows every item and window on the runner, across sessions, as `terminals.watch()`
     * follows terminals: each time the stream opens it yields `reset`, every item and window,
     * then `synced`; at `synced`, forget any not reported since. Later events
     * report changes and removals, each the latest state of its item or window, in the
     * order they first changed since this client last caught up. A reference may name an
     * item, window or terminal not yet reported, or one whose removal follows: keep both
     * sides and resolve them as the rest arrives, never drop one for it. Iteration ends
     * only when the runner closes or on `return()`.
     */
    watch(): AsyncIterableIterator<CompanionWatchItem, undefined>
    /**
     * Follows what an item points at: read now, then again each time it changes, across
     * reconnections. A file that may hold secrets is `held` unless `reveal` is the
     * path the item points at, the file the person chose to show. A folder item lists the
     * folder `within` names, from its top (the top when absent). Iteration
     * ends once the item is deleted, the runner closes, or on `return()`.
     */
    content(
      itemId: string,
      options?: { readonly reveal?: string; readonly within?: string },
    ): AsyncIterableIterator<ItemContent, undefined>
    /**
     * One file of a changes item as a selection of its layers changed it: one run, from the
     * oldest layer's parent to the newest, with the diff and the text of both sides (`run` is
     * null where the selection did not change the file). Rejects with `NOT_FOUND` for an unknown item or one that is no change.
     */
    changeFile(input: {
      readonly itemId: string
      readonly path: string
      readonly layers: readonly string[]
    }): Promise<ChangeFileDiff>
    /**
     * The files a selection of a changes item's layers changed as one range. Rejects with
     * `NOT_FOUND` for an unknown item or one that is no change.
     */
    changeRange(input: {
      readonly itemId: string
      readonly layers: readonly string[]
    }): Promise<ChangeRange>
    /**
     * The person read a file of a changes item: its content names the file in `read` until it
     * changes again. Rejects with `NOT_FOUND` for an unknown item or one that is no change.
     */
    changeRead(input: { readonly itemId: string; readonly path: string }): Promise<void>
    /**
     * Writes the person's edit to a plan kept in a file, unless it changed since `basedOn`,
     * the stamp the edit was made on: then nothing is written and the plan as it now
     * stands is `current`. Rejects with `NOT_FOUND`, or `PLAN_UNWRITABLE` saying why for a
     * plan the agent keeps in its transcript, past 256 KiB, a file gone, or in a folder the
     * runner may not write to (or no plan at all).
     */
    save(input: {
      readonly itemId: string
      readonly text: string
      readonly basedOn: string
    }): Promise<PlanSaveResult>
    /**
     * Attaches a file to a terminal's bar, by a path absolute or from the terminal's
     * directory. Rejects with `TERMINAL_NOT_FOUND`, or `INVALID_FILE` saying why.
     */
    attach(input: {
      readonly terminalId: string
      readonly path: string
      readonly lines?: { readonly from: number; readonly to: number }
      readonly title?: string
    }): Promise<CompanionItem>
    /**
     * The folders a path being typed may be (see the contract): those under its parent whose
     * names start as its last part does. Rejects with `TERMINAL_NOT_FOUND`.
     */
    folders(input: { readonly terminalId: string; readonly path: string }): Promise<FolderMatch[]>
    /**
     * The folders outside the project a terminal's session's agents wrote a file in, the latest
     * first. Rejects with `TERMINAL_NOT_FOUND`.
     */
    wroteTo(input: { readonly terminalId: string }): Promise<WroteFolder[]>
    /**
     * Points a file's item at another file of its own kind, by a path absolute or from the
     * folder of the file it points at now: the same item and holder, with a later version.
     * Rejects with `NOT_FOUND`, `CONFLICT` for a project window's item, or `INVALID_FILE`
     * saying why (no file, an item that is no file, another kind).
     */
    repoint(input: { readonly itemId: string; readonly path: string }): Promise<CompanionItem>
    /**
     * Opens a file in the session's project window, by a path absolute or from the
     * session's project folder: the window's item is pointed at it, or, with none yet, the
     * window is made under `windowId`. Rejects with `NOT_FOUND` for an unknown session,
     * `CONFLICT` for a taken window id, or `INVALID_FILE` saying why.
     */
    openInProject(input: {
      readonly sessionId: string
      readonly path: string
      readonly windowId: string
    }): Promise<{ item: CompanionItem; window: CompanionWindow }>
    /**
     * Moves an item onto a terminal's bar, from a bar or a window, which goes with it.
     * Rejects with `NOT_FOUND`, `TERMINAL_NOT_FOUND`, or `CONFLICT` for another session or
     * a project window's item.
     */
    move(itemId: string, terminalId: string): Promise<CompanionItem>
    /**
     * Moves an item into a new window this client names; a taken id, or a project window's
     * item, rejects with `CONFLICT`.
     */
    undock(itemId: string, windowId: string): Promise<CompanionWindow>
    /** Deletes an item and the window holding it. */
    close(itemId: string): Promise<void>
    /**
     * Gives a window the person's title; `NOT_FOUND` for an unknown window, `CONFLICT` for
     * a project window, which its file names.
     */
    renameWindow(windowId: string, title: string): Promise<void>
    /** Gives a window its item's name again; rejects as `renameWindow` does. */
    resetWindowTitle(windowId: string): Promise<void>
    /**
     * An item's file from `offset`, up to `partBytes` bytes, for a kind read in parts (a
     * video, a recording), while it is as
     * `stamp` names it; `changed` when it is not. Rejects with `NOT_FOUND` for an unknown
     * item or one of a kind not read in parts. With `file`, a model's file beside it, one its
     * content lists, as its own stamp names it. A folder item's `path` names one of its files,
     * from its top.
     */
    part(input: {
      readonly itemId: string
      readonly stamp: string
      readonly offset: number
      readonly reveal?: string
      readonly file?: string
      readonly path?: string
    }): Promise<FilePart>
    /** What went wrong on a page item during its show `shown`, as the pane saw it. */
    pageTrouble(input: {
      readonly itemId: string
      readonly shown: number
      readonly troubles: PageTrouble[]
    }): Promise<void>
    /**
     * Follows agents' looks at a page item, made through Novadeck's MCP server. The runner
     * sends each to the client that followed last and waits a few seconds for `answerLook`;
     * iteration ends when the runner closes or on `return()`.
     */
    looks(): AsyncIterableIterator<PageLook, undefined>
    /**
     * Answers a look with a picture of the page, or why there is none. Rejects with `NOT_FOUND`
     * once the runner no longer waits for it.
     */
    answerLook(answer: PageLookAnswer): Promise<void>
  }
  /** The person's Inbox: what agents ask and tell them. */
  readonly inbox: {
    list(): Promise<InboxEntry[]>
    /**
     * Follows the Inbox: its entries, then again on each change, across reconnections, with a
     * fresh list when the stream is opened again. Iteration ends when the runner closes, or on
     * `return()`.
     */
    watch(): AsyncIterableIterator<InboxEntry[], undefined>
    /** Answers an agent's ask with the person's answer. */
    answer(id: string, answer: AskAnswer): Promise<void>
    /**
     * Answers an agent's ask of several questions, one answer per question in its order. Only a
     * runner from revision 9 on asks those (`supports("inbox.answerQuestions")`).
     */
    answerQuestions(id: string, answers: QuestionsAnswer): Promise<void>
    /**
     * Marks entries read: a tell stays listed, resolved, a finished turn is removed, an ask is
     * not touched. Unknown ids are skipped.
     */
    read(ids: readonly string[]): Promise<void>
    /**
     * Dismisses an open ask without answering it: it stays listed, resolved, and its agent is
     * told. Rejects with `NOT_FOUND` for one that isn't an open ask.
     */
    dismiss(id: string): Promise<void>
  }
  readonly feedback: {
    /** The agents' feedback drafts waiting for the app, oldest first, then again on each change. */
    watch(): AsyncIterableIterator<FeedbackDraft[], undefined>
    /** Drops a draft the app sent or the person discarded; `NOT_FOUND` when none is held. */
    settle(id: string, outcome: "sent" | "discarded"): Promise<void>
    /** Asks the agent in a terminal for feedback, with the person's hint (empty for none). */
    ask(terminalId: string, hint: string): Promise<void>
  }
  readonly messages: {
    /** A terminal's threads and messages with their states; `TERMINAL_NOT_FOUND` when unknown. */
    list(terminalId: string): Promise<TerminalMessages>
    /**
     * What the terminal's doorbell rings and the hooks' deliveries say after sequence `since` (0 for
     * all the runner keeps), which its view draws over the harness's lines; `list` gives the latest
     * sequence as `ringSeq`. `TERMINAL_NOT_FOUND` when unknown.
     */
    rings(terminalId: string, since: number): Promise<TerminalRings>
    /**
     * Follows a terminal's threads and messages: what `list` says, then again on each
     * change to them, to its delivery state or to the pause, across reconnections.
     * Iteration ends once the terminal is gone, the runner closes, or on `return()`.
     */
    watch(terminalId: string): AsyncIterableIterator<TerminalMessages, undefined>
    /**
     * Pauses messaging across the whole runner, every project and session, or resumes it;
     * the runner keeps the switch.
     */
    pause(paused: boolean): Promise<void>
    /**
     * Releases a held thread, and its pair's other held threads: their holds end and their
     * messages go on. Rejects with `NOT_FOUND` for a thread the runner doesn't keep.
     */
    release(thread: string): Promise<void>
    /**
     * Stops a thread: its messages not yet delivered or leased are gone, their senders told
     * the person stopped it, and the pair may not send to each other for a while. Rejects
     * with `NOT_FOUND` for a thread the runner doesn't keep; stopping a stopped thread does
     * nothing.
     */
    stop(thread: string): Promise<void>
  }
  readonly voice: {
    /**
     * Follows the voice input addon: its state, then again on each change, across
     * reconnections, with a fresh one when the stream is opened again. Iteration ends when the
     * runner closes, or on `return()`.
     */
    watch(): AsyncIterableIterator<VoiceState, undefined>
    /**
     * Starts installing the engine, if missing, and the model that suits this computer; `watch`
     * shows progress.
     */
    install(): Promise<void>
    /** Stops an install. */
    cancel(): Promise<void>
    /** Removes the engine and every model, and turns voice input off. */
    uninstall(): Promise<void>
    /** Changes the settings given; the others stay. */
    set(settings: VoiceChange): Promise<void>
    /**
     * Adds 16 kHz mono 16-bit little-endian PCM to a clip the caller names, at the byte
     * `offset` into it, in as many calls as it takes.
     */
    record(clipId: string, offset: number, audio: Uint8Array): Promise<void>
    /**
     * Transcribes a recorded clip and forgets it; `terminalId` names the terminal it is
     * dictated into, whose words the runner hints to the engine.
     */
    transcribe(clipId: string, options?: { readonly terminalId?: string }): Promise<VoiceTranscript>
    /** Forgets a clip without transcribing it. */
    discard(clipId: string): Promise<void>
  }
  readonly murmur: {
    /**
     * Follows the murmur addon: its state, then again on each change, across
     * reconnections, with a fresh one when the stream is opened again. Iteration ends when the
     * runner closes, or on `return()`.
     */
    watch(): AsyncIterableIterator<MurmurState, undefined>
    /** Starts installing the engine, if missing, and the model; `watch` shows progress. */
    install(): Promise<void>
    /** Stops an install. */
    cancel(): Promise<void>
    /** Removes the engine and the model, and turns murmur off. */
    uninstall(): Promise<void>
    /** Changes the settings given; the others stay. */
    set(settings: Partial<MurmurSettings>): Promise<void>
    /** Counts a session of the app the one-time offer was shown in. */
    noteOffered(): Promise<void>
  }
  readonly settings: {
    get(): Promise<RunnerSettingsState>
    /**
     * Changes the settings given; the others stay. From revision 37 the person's settings take
     * `at`, when the person made the change, and `carried`, for one carried from another runner,
     * which a runner before it drops.
     */
    set(settings: RunnerSettingsChange): Promise<void>
    /**
     * The settings now, then as any client changes them, again after each reconnection
     * (revision 3; ask `supports("settings.watch")` first).
     */
    watch(): AsyncIterableIterator<RunnerSettingsState, undefined>
  }
  /**
   * The person's own preferences, which follow them from device to device (`preferences.*`,
   * revision 3; ask `supports("preferences.get")` first).
   */
  readonly preferences: {
    /** Every preference kept, and their revision. */
    get(): Promise<PreferenceChange>
    /**
     * Keeps `value` (JSON text) as `key`, or forgets it for null, as `writer`; the new revision.
     * From revision 37, `stamp` says when the person made the change (`at`), or that it is one
     * carried from another runner (`carried`), which a runner before it drops.
     */
    set(
      key: string,
      value: string | null,
      writer: string,
      stamp?: { readonly at?: number; readonly carried?: boolean },
    ): Promise<number>
    /** Every preference, then each change, opened again (every preference first) after each reconnection. */
    watch(): AsyncIterableIterator<PreferenceChange, undefined>
  }
  /**
   * Devices with credentials of their own, beside the owner's token (`devices.*`, revision 3;
   * ask `supports("devices.mint")` first).
   */
  readonly devices: {
    /** Gives a new device its credential, answered once; the owner's connection only. */
    mint(name: string): Promise<MintedDevice>
    /** The devices not revoked, oldest first. */
    list(): Promise<Device[]>
    /**
     * Revokes a device's credential and ends its sessions: any, as the owner or, from revision
     * 39, as a device (before, a device only itself).
     */
    revoke(id: string): Promise<void>
    /**
     * A sign-in link for a phone or browser, one use, good for ten minutes (revision 39; ask
     * `supports("devices.invite")` first): FORBIDDEN unless the person's Machines switch is on.
     */
    invite(): Promise<DeviceInvite>
    /** Names a device anew; the owner or any device may rename any (revision 39). */
    rename(id: string, name: string): Promise<Device>
    /** The device this connection is, or null for the owner's (revision 39). */
    me(): Promise<Device | null>
    /** Where a phone or browser comes in through this runner, or why it can't (revision 39). */
    door(): Promise<Door>
    /**
     * The phones and browsers signed in here, newest first, then again on each change, opened
     * again after each reconnection (revision 39): each to tell the person of once.
     */
    signIns(): AsyncIterableIterator<DeviceSignIn[], undefined>
    /** Marks sign-ins read, for every frontend (revision 39). */
    readSignIns(ids: readonly string[]): Promise<void>
  }
  /**
   * A desktop app's listener for other devices (`listener.*`, revision 42; ask
   * `supports("listener.get")` first).
   */
  readonly listener: {
    /** How it stands, what the person set, and whether this connection may set it. */
    get(): Promise<Listener>
    /** Turns it on at `settings`, or off for null; the owner's alone. Answers how it then stands. */
    set(settings: ListenerSettings | null): Promise<Listener>
  }
  /**
   * The tunnel, a phone reaching this computer from anywhere through a relay (`tunnel.*`,
   * revision 46; ask `supports("tunnel.get")` first). The owner's only: a device is FORBIDDEN,
   * and a runner with no tunnel answers CONFLICT.
   */
  readonly tunnel: {
    /** Holds automatic relay access for this session while its pairing dialog is open (60). */
    pairing?(active: boolean): Promise<void>
    /** What the person set: the relay (null for Novadeck's), on or off, whether a secret is kept. */
    get(): Promise<TunnelSettings>
    /** Changes what the person set, each field left out staying; answers it as it then is. */
    set(change: TunnelChange): Promise<TunnelSettings>
    /** A pairing link for a phone: one use, ten minutes. */
    invite(): Promise<TunnelInvite>
    /** "Forget every phone": new keys and slot; answers how many were signed out. */
    forget(): Promise<{ phones: number }>
    /** Owner-only revision 52 preview, naming every retained or omitted machine. */
    forgetPlan(exclude: readonly string[]): Promise<PoolForgetPlan>
    /** Confirms this session's unchanged preview; never falls back to legacy Forget. */
    forgetPool(tx: string): Promise<{ phones: number }>
    /** How it stands now. */
    status(): Promise<TunnelStatus>
    /**
     * How it stands, then again on each change, opened again after each reconnection (revision
     * 47; ask `supports("tunnel.watch")` first).
     */
    watch(): AsyncIterableIterator<TunnelStatus, undefined>
  }
  /**
   * A headless server's updates (`server.*`, revision 49; ask `supports("server.state")`
   * first). The owner's and a device's. A runner that isn't a server install answers null, and
   * refuses `update` as `not-a-server`.
   */
  readonly server: {
    /** What it runs, the newest release on its channel as last checked, and its update. */
    state(): Promise<ServerState | null>
    /**
     * The state, then again on each change, opened again after each reconnection: an update's
     * restart ends the connection, and the runner after it answers how the update ended (`last`).
     */
    watch(): AsyncIterableIterator<ServerState | null, undefined>
    /** Checks for the newest release now, unless it checked in the last minute. */
    check(): Promise<ServerState | null>
    /** Starts `novadeck-server update`; answers once it started, or why it didn't. */
    update(): Promise<ServerUpdateAnswer>
  }
  /**
   * Other runners this one is linked to (`machines.*`, revision 35; ask
   * `supports("machines.list")` first).
   */
  readonly machines: {
    /** Authoritative committed roster and pending decisions, since 53; direct sessions only. */
    pool(): Promise<PoolView>
    /** Complete replacement snapshots, beginning fresh on every connection, since 53. */
    watchPool(): AsyncIterableIterator<PoolView, undefined>
    /** The linked runners, oldest link first. */
    list(): Promise<Machine[]>
    /** The linked runners, then again on each change, opened again after each reconnection. */
    watch(): AsyncIterableIterator<Machine[], undefined>
    /** A one-use invite for another runner to join with, good for ten minutes. */
    invite(): Promise<MachineInvite>
    /** Links this runner to the one that made `invite`, which it dials at `url` from now on. */
    join(url: string, invite: string): Promise<Machine>
    /** Ends the link here and forgets it. */
    remove(id: string): Promise<void>
    /** Revision 52 cut preview. Reading a plan changes nothing. */
    removePlan(id: string): Promise<PoolRemovePlan>
    /** Confirms this session's exact cut preview. */
    removePool(id: string, tx: string): Promise<void>
    /** Revision 54 phone sign-outs, reviewed on either endpoint of a verified link. */
    linkPlan(id: string): Promise<PoolLinkPlan>
    confirmLink(tx: string, digest: string): Promise<void>
    /** Owner-only revision 52 admission preview, separate from ordinary machine linking. */
    joinPlan(id: string): Promise<PoolJoinPlan>
    /** Confirms this session's frozen joining-side display. */
    joinPool(tx: string): Promise<void>
    /** Pending destination requests visible only to a directly authorized session, since 52. */
    admissions(): Promise<PoolAdmission[]>
    /** Approves or denies a digest this same session displayed, since 52. */
    approve(tx: string, digest: string, allow: boolean): Promise<void>
    /** Changes the word a machine goes by here. */
    rename(id: string, word: string): Promise<Machine>
    /**
     * A device credential on that machine for this frontend, which it then dials at the
     * machine's `url`; null where that machine signed it out, which `asked` (the person signing
     * in again) mints over (revision 37; ask `supports("machines.credential")` first).
     */
    credential(id: string, asked?: boolean): Promise<MachineCredential>
  }
  readonly computer: {
    watch(): AsyncIterableIterator<ComputerState, undefined>
    stop(): Promise<void>
  }
  /**
   * What the app that started the runner hands it and follows of it (`host.*`, revision 41; ask
   * `supports("host.working")` first). The owner's only: a device is FORBIDDEN.
   */
  readonly host: {
    computer(signal: AbortSignal): Promise<AsyncIterable<ComputerRequest>>
    computerReply(reply: ComputerReply): Promise<void>
    /**
     * Hands over the key saved transcripts are sealed with, base64 of 32 bytes, or null where
     * none can be kept safe; the first one settles it. A runner with a key of its own refuses
     * it (CONFLICT).
     */
    transcriptKey(key: string | null): Promise<void>
    /** Ends the runner as quitting the app does; answered as the end begins. */
    close(): Promise<void>
    /** Whether any agent is at work, now and each time that changes, again after each reconnection. */
    working(): AsyncIterableIterator<boolean, undefined>
    /** What the launch check says of the runner, now and on each change, again after each reconnection. */
    launch(): AsyncIterableIterator<HostLaunch, undefined>
  }
  /** Novadeck's tour, a live run of Nova in a folder of Novadeck's. */
  readonly tour: {
    /** Readies a run (`tour.prepare`), on Nova: its folder emptied and briefed, its launch line. */
    prepare(): Promise<TourPrepared>
    /**
     * Starts Nova's download where it isn't in place, as the tour is offered (`tour.fetch`); a
     * runner from 26 to 32 does nothing, and one before 21 refuses it (`UNSUPPORTED`).
     */
    fetch(): Promise<void>
    /**
     * Whether the tour is worth offering now: Nova's free model has money left and can be reached
     * (`tour.available`); a runner before 34 refuses it (`UNSUPPORTED`).
     */
    available(): Promise<boolean>
    /** Rings the tour's start line to the agent in the terminal (`tour.brief`). */
    brief(terminalId: string): Promise<void>
    /** Rings the tour's agent in the terminal to carry on with its brief (`tour.nudge`). */
    nudge(terminalId: string): Promise<void>
    /** Rings the artist's brief to the agent in the terminal, which is on no team (`tour.artist`). */
    artist(terminalId: string): Promise<void>
    /** The person keeps the tour's project (`tour.keep`). */
    keep(): Promise<void>
  }
  /** Disconnects. Attached terminals finish; their shells keep running on the runner. */
  close(): Promise<void>
}

/**
 * Connects to a runner and resolves after the first successful handshake. Later
 * disconnections reconnect automatically; `status` and `watch()` report them.
 * Calls made while reconnecting reject with `DISCONNECTED` and are never retried.
 */
export const connectRunner = async (
  transport: Transport,
  options: ConnectOptions = {},
): Promise<Runner> => {
  const connection = await connect({
    ...options,
    contract,
    transport,
    revision: compatibility.revision,
    oldestServer: compatibility.oldestRunner,
    // A newer runner's values and variants this build doesn't know, read as its open
    // schemas say: kept as placeholders, read as a catch-all, or left out.
    outputs: answerReaders,
    fatal: (code) => code === "WORKSPACE_TOO_NEW",
  })
  let revision = connection.session().revision
  let identity = connection.session().server
  const current = (): number => {
    try {
      const session = connection.session()
      revision = session.revision
      identity = session.server
    } catch {
      // Reconnecting or closed: the runner last reached stands.
    }
    return revision
  }
  const call = async <T>(operation: (client: WireClient) => Promise<T>): Promise<T> => {
    const session = connection.session()
    try {
      return await operation(session.client)
    } catch (error) {
      throw lost(error, session)
    }
  }
  const poolSupportError = (method: "pool" | "watchPool"): WireError | undefined => {
    const supportedRevision = current()
    return serves(contract, ["machines", method], supportedRevision)
      ? undefined
      : new WireError(
          "UNSUPPORTED",
          `The server, at revision ${supportedRevision}, doesn't have machines.${method}, which came in revision 53.`,
        )
  }
  // Who holds each terminal this connection is attached to, once an attachment asks and the
  // runner tells (`terminals.controls`): one stream for the connection, which opens again after
  // each reconnection and sets the mode of the attachments it names.
  const supportsControls = (): boolean => serves(contract, ["terminals", "controls"], current())
  const joined = new Map<
    string,
    Set<(mode: TerminalMode, holder: "you" | "other" | "none") => void>
  >()
  const latest = new Map<
    string,
    { readonly mode: TerminalMode; readonly holder: "you" | "other" | "none"; readonly at: number }
  >()
  let controlEvents = 0
  let controlling = false
  const followControls = (): void => {
    if (controlling) return
    controlling = true
    const events = followSession<TerminalControl>(connection, (client, signal) =>
      client.terminals.controls(undefined, { signal }),
    )
    void (async () => {
      try {
        for await (const event of events) {
          if (event.type !== "control") continue
          controlEvents += 1
          const mode = event.holder === "you" ? "control" : "observe"
          latest.set(event.terminalId, { mode, holder: event.holder, at: controlEvents })
          for (const set of joined.get(event.terminalId) ?? []) set(mode, event.holder)
        }
      } catch {
        // The connection ended for good: modes stay as they were.
      } finally {
        controlling = false
      }
    })()
  }
  const controlHub: ControlHub = {
    now: () => controlEvents,
    join: (id, since, set) => {
      const members = joined.get(id) ?? new Set()
      members.add(set)
      joined.set(id, members)
      // News that came while the attachment was being granted.
      const known = latest.get(id)
      if (known && known.at > since) set(known.mode, known.holder)
      return () => {
        members.delete(set)
        if (members.size === 0 && joined.get(id) === members) joined.delete(id)
      }
    },
  }
  // Control-aware from the start, so a client that makes a terminal before attaching anything is
  // handed control when another lets go.
  if (supportsControls()) followControls()
  return {
    get status() {
      return connection.status.value
    },
    watch: () => connection.status.watch(),
    get identity() {
      current()
      return identity
    },
    supports: (path, input) =>
      serves(contract, path.split("."), current()) &&
      (input === undefined ||
        servesValue(contract, path.split("."), input.at, input.value, current())),
    projects: {
      list: () => call((client) => client.projects.list()),
      create: (input) => call((client) => client.projects.create(input)),
      rename: (input) => call((client) => client.projects.rename(input)),
      remove: (input) => call((client) => client.projects.remove(input)),
      watch: () =>
        followSession(connection, (client, signal) => client.projects.watch(undefined, { signal })),
      arrange: (input) =>
        call((client) =>
          client.projects.arrange({ order: [...input.order], pinned: [...input.pinned] }),
        ),
      folder: (input) => call((client) => client.projects.folder(input)),
      checkout: (input) => call((client) => client.projects.checkout(input)),
      updateCheckout: (input) => call((client) => client.projects.updateCheckout(input)),
      sync: (input) => call((client) => client.projects.sync(input)),
      syncSeen: (input) => call((client) => client.projects.syncSeen(input)),
    },
    sessions: {
      list: (input) => call((client) => client.sessions.list(input)),
      create: (input) => call((client) => client.sessions.create(input)),
      rename: (input) => call((client) => client.sessions.rename(input)),
      arrange: (input) =>
        call((client) =>
          client.sessions.arrange({ projectId: input.projectId, order: [...input.order] }),
        ),
      remove: (input) => call((client) => client.sessions.remove(input)),
      save: (input) => call((client) => client.sessions.save(input)),
      change: (input) =>
        call((client) =>
          client.sessions.change({
            sessionId: input.sessionId,
            writer: input.writer,
            base: input.base,
            patch: { set: [...input.patch.set], unset: [...input.patch.unset] },
            ...(input.visitedAt !== undefined && { visitedAt: input.visitedAt }),
          }),
        ),
      watch: () =>
        followSession(connection, (client, signal) => client.sessions.watch(undefined, { signal })),
    },
    terminals: {
      list: (input) => call((client) => client.terminals.list(input)),
      create: (input) => call((client) => client.terminals.create(input)),
      requests: () =>
        followSession(connection, (client, signal) =>
          client.terminals.requests(undefined, { signal }),
        ),
      answerRequest: (answer) => call((client) => client.terminals.answerRequest(answer)),
      approvals: () =>
        followSession(connection, (client, signal) =>
          client.terminals.approvals(undefined, { signal }),
        ),
      answerApproval: (answer) => call((client) => client.terminals.answerApproval(answer)),
      wakes: () =>
        followSession(connection, (client, signal) =>
          client.terminals.wakes(undefined, { signal }),
        ),
      answerWakes: (answer) => call((client) => client.terminals.answerWakes(answer)),
      release: (terminalId) => call((client) => client.terminals.release({ terminalId })),
      move: (input) => call((client) => client.terminals.move(input)),
      watch: () =>
        followAll(connection, (client, signal) => client.terminals.watch(undefined, { signal })),
      close: (terminalId) => call((client) => client.terminals.close({ terminalId })),
      rename: (terminalId, title) =>
        call((client) => client.terminals.rename({ terminalId, title })),
      resetTitle: (terminalId) => call((client) => client.terminals.resetTitle({ terminalId })),
      active: (terminalId) => call((client) => client.terminals.active({ terminalId })),
      showing: (projectId) => call((client) => client.terminals.showing({ projectId })),
      seen: (terminalIds) =>
        call((client) => client.terminals.seen({ terminalIds: [...terminalIds] })),
      busy: (only) => call((client) => client.terminals.busy(only)),
      async upload(terminalId, { name, data }) {
        if (data.length > maxUploadBytes) throw new WireError<RunnerErrorCode>("UPLOAD_TOO_LARGE")
        const [first, ...rest] = base64Parts(data, maxUploadPartLength)
        const started = await call((client) =>
          client.terminals.upload({ terminalId, name, data: first?.data ?? "" }),
        )
        const { path } = started
        // Each later part adds to the file the first one started: several at once where the
        // runner places each by its `at`, else one at a time, in order.
        if (current() < uploadPartsAtSince) {
          for (const part of rest)
            // eslint-disable-next-line no-await-in-loop -- Parts arrive in order.
            await call((client) => client.terminals.upload({ terminalId, path, data: part.data }))
          return path
        }
        let next = 0
        let failed = false
        // Each lane sends the next part once its last one is in. The first refusal sends no more:
        // the upload fails, though parts already on their way still land in its abandoned file.
        const lane = async (): Promise<void> => {
          while (!failed && next < rest.length) {
            const part = rest[next]!
            next += 1
            try {
              // eslint-disable-next-line no-await-in-loop -- A lane has one part on its way.
              await call((client) =>
                client.terminals.upload({ terminalId, path, data: part.data, at: part.offset }),
              )
            } catch (error) {
              failed = true
              throw error
            }
          }
        }
        await Promise.all(Array.from({ length: Math.min(uploadPartsAtOnce, rest.length) }, lane))
        return path
      },
      restart: (terminalId, { cols, rows, resume }) =>
        call((client) =>
          client.terminals.restart({ terminalId, cols, rows, ...(resume && { resume }) }),
        ),
      attach: (terminalId, { mode = "control" } = {}) => {
        if (supportsControls()) followControls()
        return attachTerminal(connection, terminalId, mode, controlHub)
      },
    },
    agents: {
      list: (look) => call((client) => client.agents.list(look)),
      watch: () =>
        followSession(connection, (client, signal) => client.agents.watch(undefined, { signal })),
      limits: () =>
        followSession(connection, (client, signal) => client.agents.limits(undefined, { signal })),
      detail: (terminalId) =>
        followRestarting(connection, (client, signal) =>
          client.agents.detail({ terminalId }, { signal }),
        ),
      slice: (terminalId, screen) =>
        followRestarting(connection, (client, signal) =>
          client.agents.slice({ terminalId, ...(screen && { screen }) }, { signal }),
        ),
      transcript: (terminalId, actor) =>
        followRestarting<TranscriptChange>(
          connection,
          (client, signal) => client.agents.transcript({ terminalId, actor }, { signal }),
          { type: "reset" },
        ),
      transcriptImage: (terminalId, { sessionId, offset, index }) =>
        call((client) => client.agents.transcriptImage({ terminalId, sessionId, offset, index })),
      prompt: (terminalId, text, { automatic, along, ref, images, at, setAside } = {}) =>
        call((client) =>
          client.agents.prompt({
            terminalId,
            text,
            ...(automatic && { automatic }),
            ...(along && { along }),
            ...(setAside && setAside.length > 0 && { setAside: [...setAside] }),
            ...(ref !== undefined && { ref }),
            ...(images && images.length > 0 && { images: [...images] }),
            // Images that all lead need no places: a runner from before them takes the call as ever.
            ...(images && images.length > 0 && at?.some((offset) => offset > 0) && { at: [...at] }),
          }),
        ),
      answer: (terminalId, request, answer) =>
        call((client) => client.agents.answer({ terminalId, request, answer })),
      saveDialog: (terminalId, request) =>
        call((client) => client.agents.saveDialog({ terminalId, request })),
      takeBack: (terminalId, permit) =>
        call((client) => client.agents.takeBack({ terminalId, permit })),
      interrupt: (terminalId, { setAside } = {}) =>
        call((client) =>
          client.agents.interrupt({
            terminalId,
            ...(setAside && setAside.length > 0 && { setAside: [...setAside] }),
          }),
        ),
      keys: (terminalId, keys) => call((client) => client.agents.keys({ terminalId, keys })),
      takeBox: (terminalId) => call((client) => client.agents.takeBox({ terminalId })),
      putBox: (terminalId, text) => call((client) => client.agents.putBox({ terminalId, text })),
      clearBox: (terminalId, seen) =>
        call((client) => client.agents.clearBox({ terminalId, seen })),
      set: (agent, connected) => call((client) => client.agents.set({ agent, connected })),
    },
    forges: {
      list: (look) => call((client) => client.forges.list(look)),
      set: (forge, enabled) => call((client) => client.forges.set({ forge, enabled })),
    },
    history: {
      list: (input) => call((client) => client.history.list(input)),
      watch: () =>
        followAll(connection, (client, signal) => client.history.watch(undefined, { signal })),
    },
    works: {
      watch: () =>
        followAll(connection, (client, signal) => client.works.watch(undefined, { signal })),
      made: () =>
        followSession(connection, (client, signal) => client.works.made(undefined, { signal })),
      look: (root) => call((client) => client.works.look({ root })),
      show: (root, terminalId) =>
        call((client) =>
          client.works.show({ root, ...(terminalId !== undefined && { terminalId }) }),
        ),
      close: (root, force) =>
        call((client) => client.works.close({ root, ...(force && { force }) })),
      preview: (projectId, path) => call((client) => client.works.preview({ projectId, path })),
      fetch: (projectId) => call((client) => client.works.fetch({ projectId })),
      origins: (projectId) => call((client) => client.works.origins({ projectId })),
      leaving: (terminalIds) =>
        call((client) => client.works.leaving({ terminalIds: [...terminalIds] })),
      answerLeaving: (answers) =>
        call((client) => client.works.answerLeaving({ answers: [...answers] })),
    },
    companions: {
      list: (input) => call((client) => client.companions.list(input)),
      watch: () =>
        followAll(connection, (client, signal) => client.companions.watch(undefined, { signal })),
      content: (itemId, { reveal, within } = {}) =>
        followRestarting(connection, (client, signal) =>
          client.companions.content(
            {
              itemId,
              ...(reveal !== undefined && { reveal }),
              ...(within !== undefined && { within }),
            },
            { signal },
          ),
        ),
      changeFile: (input) =>
        call((client) => client.companions.changeFile({ ...input, layers: [...input.layers] })),
      changeRange: (input) =>
        call((client) => client.companions.changeRange({ ...input, layers: [...input.layers] })),
      changeRead: (input) => call((client) => client.companions.changeRead(input)),
      save: (input) => call((client) => client.companions.save(input)),
      attach: (input) => call((client) => client.companions.attach(input)),
      folders: (input) => call((client) => client.companions.folders(input)),
      wroteTo: (input) => call((client) => client.companions.wroteTo(input)),
      repoint: (input) => call((client) => client.companions.repoint(input)),
      openInProject: (input) => call((client) => client.companions.openInProject(input)),
      move: (itemId, terminalId) =>
        call((client) => client.companions.move({ itemId, terminalId })),
      undock: (itemId, windowId) =>
        call((client) => client.companions.undock({ itemId, windowId })),
      close: (itemId) => call((client) => client.companions.close({ itemId })),
      renameWindow: (windowId, title) =>
        call((client) => client.companions.renameWindow({ windowId, title })),
      resetWindowTitle: (windowId) =>
        call((client) => client.companions.resetWindowTitle({ windowId })),
      part: (input) => call((client) => client.companions.part(input)),
      pageTrouble: (input) => call((client) => client.companions.pageTrouble(input)),
      looks: () =>
        followSession(connection, (client, signal) =>
          client.companions.looks(undefined, { signal }),
        ),
      answerLook: (answer) => call((client) => client.companions.answerLook(answer)),
    },
    inbox: {
      list: () => call((client) => client.inbox.list()),
      watch: () =>
        followSession(connection, (client, signal) => client.inbox.watch(undefined, { signal })),
      answer: (id, answer) => call((client) => client.inbox.answer({ id, answer })),
      answerQuestions: (id, answers) =>
        call((client) => client.inbox.answerQuestions({ id, answers })),
      read: (ids) => call((client) => client.inbox.read({ ids: [...ids] })),
      dismiss: (id) => call((client) => client.inbox.dismiss({ id })),
    },
    feedback: {
      watch: () =>
        followSession(connection, (client, signal) => client.feedback.watch(undefined, { signal })),
      settle: (id, outcome) => call((client) => client.feedback.settle({ id, outcome })),
      ask: (terminalId, hint) => call((client) => client.feedback.ask({ terminalId, hint })),
    },
    messages: {
      list: (terminalId) => call((client) => client.messages.list({ terminalId })),
      rings: (terminalId, since) => call((client) => client.messages.rings({ terminalId, since })),
      watch: (terminalId) =>
        followRestarting(connection, (client, signal) =>
          client.messages.watch({ terminalId }, { signal }),
        ),
      pause: (paused) => call((client) => client.messages.pause({ paused })),
      release: (thread) => call((client) => client.messages.release({ thread })),
      stop: (thread) => call((client) => client.messages.stop({ thread })),
    },
    voice: {
      watch: () =>
        followSession(connection, (client, signal) => client.voice.watch(undefined, { signal })),
      install: () => call((client) => client.voice.install()),
      cancel: () => call((client) => client.voice.cancel()),
      uninstall: () => call((client) => client.voice.uninstall()),
      set: (settings) => call((client) => client.voice.set(settings)),
      async record(clipId, offset, audio) {
        for (const part of base64Parts(audio, maxVoicePartLength))
          // eslint-disable-next-line no-await-in-loop -- Parts arrive in order.
          await call((client) =>
            client.voice.record({ clipId, offset: offset + part.offset, data: part.data }),
          )
      },
      transcribe: (clipId, { terminalId } = {}) =>
        call((client) => client.voice.transcribe({ clipId, ...(terminalId && { terminalId }) })),
      discard: (clipId) => call((client) => client.voice.discard({ clipId })),
    },
    murmur: {
      watch: () =>
        followSession(connection, (client, signal) => client.murmur.watch(undefined, { signal })),
      install: () => call((client) => client.murmur.install()),
      cancel: () => call((client) => client.murmur.cancel()),
      uninstall: () => call((client) => client.murmur.uninstall()),
      set: (settings) => call((client) => client.murmur.set(settings)),
      noteOffered: () => call((client) => client.murmur.noteOffered()),
    },
    settings: {
      get: () => call((client) => client.settings.get()),
      set: (settings) => call((client) => client.settings.set(settings)),
      watch: () =>
        followSession(connection, (client, signal) => client.settings.watch(undefined, { signal })),
    },
    preferences: {
      get: () => call((client) => client.preferences.get()),
      set: async (key, value, writer, stamp) =>
        (await call((client) => client.preferences.set({ key, value, writer, ...stamp }))).revision,
      watch: () =>
        followSession(connection, (client, signal) =>
          client.preferences.watch(undefined, { signal }),
        ),
    },
    devices: {
      mint: (name) => call((client) => client.devices.mint({ name })),
      list: () => call((client) => client.devices.list()),
      revoke: (id) => call((client) => client.devices.revoke({ id })),
      invite: () => call((client) => client.devices.invite()),
      rename: (id, name) => call((client) => client.devices.rename({ id, name })),
      me: () => call((client) => client.devices.me()),
      door: () => call((client) => client.devices.door()),
      signIns: () =>
        followSession(connection, (client, signal) =>
          client.devices.signIns(undefined, { signal }),
        ),
      readSignIns: (ids) => call((client) => client.devices.readSignIns({ ids: [...ids] })),
    },
    listener: {
      get: () => call((client) => client.listener.get()),
      set: (settings) => call((client) => client.listener.set({ settings })),
    },
    tunnel: {
      pairing: (active) => call((client) => client.tunnel.pairing({ active })),
      get: () => call((client) => client.tunnel.get()),
      set: (change) => call((client) => client.tunnel.set(change)),
      invite: () => call((client) => client.tunnel.invite()),
      forget: () => call((client) => client.tunnel.forget()),
      forgetPlan: (exclude) =>
        call((client) => client.tunnel.forgetPlan({ exclude: [...exclude] })),
      forgetPool: (tx) => call((client) => client.tunnel.forgetPool({ tx })),
      status: () => call((client) => client.tunnel.status()),
      watch: () =>
        followSession(connection, (client, signal) => client.tunnel.watch(undefined, { signal })),
    },
    server: {
      state: () => call((client) => client.server.state()),
      watch: () =>
        followSession(connection, (client, signal) => client.server.watch(undefined, { signal })),
      check: () => call((client) => client.server.check()),
      update: () => call((client) => client.server.update()),
    },
    machines: {
      pool: () =>
        call((client) => {
          const error = poolSupportError("pool")
          if (error) throw error
          return client.machines.pool()
        }),
      watchPool: () => {
        let refusal: unknown
        const stopped: AsyncIterableIterator<PoolView> = {
          next: () => Promise.resolve({ done: true, value: undefined }),
          [Symbol.asyncIterator]() {
            return this
          },
        }
        const failed = (error: unknown): IteratorResult<PoolView> => {
          const normalized = coded(error)
          if (!hasCode(normalized, "UNSUPPORTED", "FORBIDDEN", "UNAUTHORIZED")) throw error
          refusal = normalized
          void events.return()
          // Resolve the inner read: stopping before follow attaches its rejection handler
          // could otherwise leave a rejected opening promise unobserved.
          return { done: true, value: undefined }
        }
        const events = followSession<PoolView>(connection, async (client, signal) => {
          try {
            const error = poolSupportError("watchPool")
            if (error) throw error
            const source = await client.machines.watchPool(undefined, { signal })
            const items = source[Symbol.asyncIterator]()
            // Authorization may end an already-open stream as well as refuse its opening.
            const guarded: AsyncIterableIterator<PoolView> = {
              next: () => items.next().catch(failed),
              return: () => items.return?.() ?? Promise.resolve({ done: true, value: undefined }),
              [Symbol.asyncIterator]() {
                return this
              },
            }
            return guarded
          } catch (error) {
            failed(error)
            return stopped
          }
        })
        return {
          async next() {
            const result = await events.next()
            if (refusal !== undefined) {
              const error = refusal
              refusal = undefined
              throw error
            }
            return result
          },
          // Cancel directly: an async generator's return would wait for its pending next.
          return: () => events.return(),
          [Symbol.asyncIterator]() {
            return this
          },
        }
      },
      list: () => call((client) => client.machines.list()),
      watch: () =>
        followSession(connection, (client, signal) => client.machines.watch(undefined, { signal })),
      invite: () => call((client) => client.machines.invite()),
      join: (url, invite) => call((client) => client.machines.join({ url, invite })),
      remove: (id) => call((client) => client.machines.remove({ id })),
      removePlan: (id) => call((client) => client.machines.removePlan({ id })),
      removePool: (id, tx) => call((client) => client.machines.removePool({ id, tx })),
      linkPlan: (id) => call((client) => client.machines.linkPlan({ id })),
      confirmLink: (tx, digest) => call((client) => client.machines.confirmLink({ tx, digest })),
      joinPlan: (id) => call((client) => client.machines.joinPlan({ id })),
      joinPool: (tx) => call((client) => client.machines.joinPool({ tx })),
      admissions: () => call((client) => client.machines.admissions()),
      approve: (tx, digest, allow) =>
        call((client) => client.machines.approve({ tx, digest, allow })),
      rename: (id, word) => call((client) => client.machines.rename({ id, word })),
      credential: (id, asked) =>
        call((client) => client.machines.credential({ id, ...(asked === true && { asked }) })),
    },
    computer: {
      watch: () =>
        followSession(connection, (client, signal) => client.computer.watch(undefined, { signal })),
      stop: () => call((client) => client.computer.stop()),
    },
    host: {
      // Never restart a stream which grants a desktop capability.
      computer: (signal) => call((client) => client.host.computer(undefined, { signal })),
      computerReply: (reply) => call((client) => client.host.computerReply(reply)),
      transcriptKey: (key) => call((client) => client.host.transcriptKey({ key })),
      close: () => call((client) => client.host.close()),
      working: () =>
        followSession(connection, (client, signal) => client.host.working(undefined, { signal })),
      launch: () =>
        followSession(connection, (client, signal) => client.host.launch(undefined, { signal })),
    },
    tour: {
      prepare: () => call((client) => client.tour.prepare({})),
      fetch: () => call((client) => client.tour.fetch()),
      available: () => call((client) => client.tour.available()),
      brief: (terminalId) => call((client) => client.tour.brief({ terminalId })),
      nudge: (terminalId) => call((client) => client.tour.nudge({ terminalId })),
      artist: (terminalId) => call((client) => client.tour.artist({ terminalId })),
      keep: () => call((client) => client.tour.keep()),
    },
    close: () => Promise.resolve(connection.close()),
  }
}
