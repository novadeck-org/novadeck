import type { AgentName, AgentTelemetry } from "@novadeck/protocol"

/**
 * What a hook report says of the session it names: a fresh start, a switch the harness
 * itself announced (resume, /clear…), or only that this conversation is running.
 */
export type Continuity = "startup" | "native-switch" | "conversation-observed"

/**
 * What every event of one report shares: the agent (narrowed to one harness where its
 * decoder builds events), its session and process, and when the report's hook started.
 */
export type EventBase<A extends AgentName = AgentName> = {
  readonly agent: A
  readonly sessionId: string
  readonly instance: string | null
  readonly startedAt: number
}

/** A fact a hook told, as every one but telemetry may be. */
type Fired = {
  /**
   * When the agent fired the hook that told it: when the hook's shell started, before that
   * shell's own start, where the relay could tell (see the runner's shell/hook.ts); only the
   * person's Enter is judged by it, as `startedAt` orders everything else.
   */
  readonly firedAt?: number
}

/**
 * A harness saw its root session running in a terminal. `evidence` says how that session
 * relates to the one the terminal had: a fresh start, a switch the harness announced
 * itself, or only that this conversation runs. `startedAt` is when the hook started, on
 * the runner's clock, so it compares with the shell's prompts. `instance` is the harness
 * process that reported it, where the platform tells.
 */
export type SessionObserved = EventBase &
  Fired & {
    readonly type: "session-observed"
    readonly evidence: Continuity
    /** The harness's own directory, when it is an absolute path here. */
    readonly cwd?: string
    /** The session's transcript, when the harness names it with an absolute path. */
    readonly transcript?: string
    /**
     * Whether the harness names this its root session, as Antigravity's status line does;
     * its hooks name subagents' conversations alike. For a fresh start, that the person
     * started it in the bound session's process (`Harness.freshRoot`).
     */
    readonly root?: boolean
    /**
     * Whether the harness reports that it compacted the session's context, as Claude Code's
     * and Codex's SessionStart with source `compact` do.
     */
    readonly compacted?: boolean
    /**
     * Whether the harness announced this new session as its own input prompt came up, past
     * any trust, onboarding or login screen: Claude Code's SessionStart at a `startup`,
     * `clear`, `resume` or `fork`, and Antigravity's status line saying idle in it. Only
     * such a session may be rung before its first turn (see dev-docs/agent-messaging.md,
     * "States").
     */
    readonly atPrompt?: boolean
    /**
     * The flags the agent process that told it was launched with, as its harness keeps
     * them for a resume (`launch.kept`); empty where it was launched with none, absent
     * where the relay couldn't read them.
     */
    readonly launch?: readonly string[]
  }

/**
 * The harness shows its own empty input prompt, past any trust, update, login, hooks
 * review or picker screen, before a session it names in full has bound there: Codex's
 * terminal title saying Ready, Antigravity's status line saying idle with no conversation
 * yet. Messages wait for the first session of that agent to bind there, and the doorbell
 * may ring it (see dev-docs/agent-messaging.md, "States"). `sessionPrefix` is the start of the
 * session's id, where the harness shows only that much of it, as Codex's title does.
 */
export type PromptShown = Fired & {
  readonly type: "prompt-shown"
  readonly agent: AgentName
  readonly instance: string | null
  readonly startedAt: number
  readonly sessionPrefix?: string
}

/**
 * What the agent in a session did, as its own hooks report it: a turn started or ended,
 * a request started or stopped waiting on the person, a subagent started, stopped or had
 * its turn aborted, the agent was seen planning or not, or an actor wrote or presented a
 * plan.
 *
 * A turn starts with a `prompt` submitted at the root (the person's, as far as anything
 * tells), one the harness started by itself (a background task's result), a later model
 * `call` of a turn already running, or Novadeck's `doorbell`: a prompt that is exactly its
 * line. It ends `completed` only when its harness says so (a root Stop, which may leave
 * work it started running in the `background`, or the session's own records of that Stop,
 * `recorded`, should its hook not have come); `turn-idle` says the agent shows idle
 * however its turn ended, which without such a Stop was an Esc or a denial.
 * `turn-working` says it shows working, which starts no turn: it only resumes one a
 * `turn-idle` older than it ended, never one a Stop did, and tells the subagents it runs.
 *
 * A request asked `midTurn` waits on the person only while a turn runs, so a stale one
 * after a Stop asks nothing. `file-touched` names a file an actor wrote or edited. A
 * request has no id of its own in any harness, so `requestId` is derived from the tool
 * call it asks about and the actor that asks: the root agent, or a subagent by its id. A
 * result marked `loose` resolves the actor's oldest request of that tool when its call
 * changed on the way, as an answered question's does.
 */
export type ActivityEvent = EventBase &
  Fired &
  (
    | {
        readonly type: "turn-started"
        readonly cause: "prompt" | "harness" | "call" | "doorbell"
        /** The person's prompt, where the hook names it, without any doorbell line in it. */
        readonly prompt?: string
        /** A doorbell prompt's nonce. */
        readonly nonce?: string
        /** A doorbell prompt that says the person's Inbox replies (`replyLine`). */
        readonly replies?: true
        /** The turn's id, where the harness names one, as Codex does. */
        readonly turn?: string
        /**
         * The questions a prompt of the person's answers by quoting them, as Codex's answer
         * to an async question once its turn ended does (`> question`, then the answer):
         * those parts of detached requests it settles, and those asked before the last it
         * answers, which Codex shows no more (see the runner's `afterPrompt`).
         */
        readonly answers?: readonly string[]
        /**
         * When the person pressed Enter on this prompt, for one they sent into the running
         * turn: the runner adds it, from their keys. Codex drops the async questions asked
         * before it as they press it, though its hook comes only once the prompt goes in, and
         * keeps those asked between the two.
         */
        readonly enteredAt?: number
      }
    | {
        readonly type: "turn-ended"
        readonly outcome: "completed" | "interrupted" | "failed"
        /**
         * What the turn left running that wakes the agent once done, where its harness says;
         * unsaid, its subagents still running count, where their end wakes it.
         */
        readonly background?: Background
        /**
         * Told by the session's own records, not a hook: Claude Code's transcript or Codex's
         * rollout, in case the hook's report never came. It ends only the turn still running,
         * its `turn` where both name one, and leaves the fence for that hook's Stop, which
         * may say more of what runs.
         */
        readonly recorded?: true
        /** The turn's id, where the records name one. */
        readonly turn?: string
        /**
         * The start of the agent's last reply in the turn, as `replyPreview` makes it, where
         * its hook, its records or its transcript tell it.
         */
        readonly reply?: string
        /** A failed turn's error as its harness said it, where it did. */
        readonly error?: string
        /** The turn failed on a usage limit, as its harness said. */
        readonly limited?: true
        /**
         * Interrupted, it leaves the subagents it started running, as Codex's and Claude Code's
         * do (probed 2026-11-20, 0.170.0 and 2.1.328); unsaid, they ended with it.
         */
        readonly keepsSubagents?: true
      }
    | {
        readonly type: "turn-idle"
        /** What the turn started that still runs, as its subagents. */
        readonly background: Background
      }
    | {
        readonly type: "turn-working"
        /**
         * How many subagents the harness counts running as it says so, where it counts them
         * while the turn runs, as Antigravity's status line does: they show in `background`
         * until the turn ends.
         */
        readonly running?: number
      }
    /**
     * Novadeck continued the root turn its Stop, started at `startedAt`, would have ended,
     * delivering messages with the hook's answer: the turn goes on until the continuation's
     * own Stop, as Claude Code and Codex fire no prompt hook for it.
     */
    | { readonly type: "turn-continued" }
    /**
     * The Stop Novadeck continued, started at the turn's latest `turnAt`, was never
     * continued after all: its hook never acknowledged its messages, which wait again.
     */
    | { readonly type: "turn-lapsed" }
    /**
     * The harness's input prompt left the root session the terminal had bound for a screen of
     * no session, none yet made: opencode's `/new` (and its `/clear`) goes home, and a session
     * exists only from its next prompt. Its binding ends, the prompt still shown; it names the
     * session left in `sessionId`, and a session bound since is not the one left.
     */
    | { readonly type: "session-left" }
    /**
     * The person pressed Escape while the root turn ran, as their keys tell delivery (see
     * dev-docs/agent-messaging.md, "States"): it may have cancelled the turn, which no hook
     * says, as Claude Code's Escape before its first reply. Started when the key came.
     */
    | { readonly type: "turn-escaped" }
    /**
     * The window the harness has to say how the turn the person's Escape ended, at
     * `startedAt`, ended has passed (`escapeVerdictMs`): a Stop it reported meanwhile is the
     * turn's end, else a `reply` its transcript recorded since the person's prompt, which
     * no Stop told, else the Escape stands.
     */
    | {
        readonly type: "turn-escape-lapsed"
        /**
         * The start of the reply the transcript of a harness without records holds since
         * the person's prompt, as `replyPreview` makes it: Antigravity on Windows fires no
         * Stop for a reply that came just as the key did, yet keeps it (probed 2026-10-10,
         * 1.2.14).
         */
        readonly reply?: string
      }
    | {
        readonly type: "tool-called"
        readonly actor: string | null
        readonly toolName: string
        readonly kind: ToolKind
        /** It started work that runs on in the background, as Claude Code's `run_in_background`. */
        readonly background?: true
        /**
         * The folder a shell command ran in, as an absolute path, where the call tells it
         * (see `commandFolder`): with the files it writes, what tells where the agent works
         * now. A harness whose hook can't tell it says it with `command-ran` instead.
         */
        readonly folder?: string
      }
    /**
     * A background task the agent started is known by an id a Stop's list of what runs
     * names it by, with `startedAt` the time it began, and the timeout where the harness
     * gives up on it, in `until`, epoch milliseconds, as Claude Code's Monitor has; a
     * `persistent` one runs until stopped, as a Monitor told to or a command run as a daemon.
     * It tells when and how long the task runs, not whether the agent waits on it: that is
     * the runner's to judge. Claude Code tells it by the call's result, with the task's own
     * id; Antigravity, whose hooks give a call no id of the task, tells it with the Stop that
     * finds the call still running, by an id of its own making and the time the call began.
     */
    | {
        readonly type: "task-started"
        readonly id: string
        readonly until: number | null
        readonly persistent?: true
      }
    /**
     * A background task is over, by the id its start gave: a job the agent waited on no longer
     * waits, and the wake-up of that id, if the agent set one, has gone off. A job the
     * current `background` lists is also dropped from it and from its `tasks`. The runner
     * applies it whatever its time, with no fence against a stale one, as `wake-scheduled` and
     * `turn-started` have. Told by what ends it where the harness has one: Antigravity's
     * PostToolUse for a command it backgrounded, or the task notification Claude Code starts
     * a turn with, which names every task it reports done.
     */
    | {
        readonly type: "task-ended"
        readonly id: string
      }
    /**
     * The root agent started a shell command that runs on beyond the call that started it
     * (a background command), at `startedAt`, by the id its harness names it by: Claude
     * Code's background task id, Antigravity's task id, Codex's unified-exec session id.
     * It is told whether or not the agent waits on it (see `task-started`), so a server
     * counts, and it stays known across turns until a `shell-ended` or a `shells-listed`
     * that leaves it out says it ended.
     */
    | {
        readonly type: "shell-started"
        readonly id: string
        readonly command: string
      }
    /**
     * A shell told by `shell-started` ended, at `startedAt`, with the exit code its harness
     * gives, or null where it gives none: a shell stopped by the agent or the person. Applied
     * whatever its time, as `task-ended` is; one of an id not known is turned away.
     */
    | {
        readonly type: "shell-ended"
        readonly id: string
        readonly code: number | null
      }
    /**
     * The file a shell told by `shell-started` writes its output to, as an absolute path,
     * live while it runs: Claude Code's `tasks/<id>.output`, Antigravity's `task-<step>.log`,
     * or, for Codex, which writes none, the log Novadeck's capture keeps of it. It may come
     * before or after its `shell-started` (a hook and the transcript race), so the activity
     * holds one for a shell it doesn't know yet; it is told of the shell once known.
     */
    | {
        readonly type: "shell-output"
        readonly id: string
        readonly path: string
      }
    /**
     * The harness listed the shells it has running at `startedAt`, as Claude Code's Stop
     * does: one started before then and not named here ended unseen, with no code. For a
     * shell that ended while a turn ran, whose notice came as no prompt.
     */
    | {
        readonly type: "shells-listed"
        readonly ids: readonly string[]
      }
    /**
     * The agent set a wake-up for itself, to run its next turn at `at`, epoch milliseconds,
     * for the `reason` it gave, as Claude Code's ScheduleWakeup does. Its `id` is the call's
     * own (Claude Code's `tool_use_id`, or `ScheduleWakeup:` and the time where its hook names
     * none); a `task-ended` of it says the wake-up has gone off, where the harness says so.
     */
    | {
        readonly type: "wake-scheduled"
        readonly id: string
        readonly at: number
        readonly reason: string | null
      }
    /**
     * A shell command the root agent ran, and the folder it ran in, told by the harness's
     * records where its hooks name only the turn's directory, as Codex's rollout names a
     * command's own (its `workdir`) while its hook doesn't. With the files it writes, what
     * tells where the agent works now; it counts as no tool call of its own.
     */
    | {
        readonly type: "command-ran"
        readonly folder: string
      }
    /**
     * The root agent wrote words in its turn: an assistant text its transcript or rollout
     * records, at `startedAt` (when the record says it was written), which is no thinking and no
     * tool call. A reply the turn ends on is one too. Told by the records alone, as no hook
     * fires for a text.
     */
    | { readonly type: "words-written" }
    | {
        readonly type: "file-touched"
        readonly actor: string | null
        readonly path: string
        /**
         * Told by the harness's records alone, with no hook to settle the request that asked
         * for the write (Codex's rollout for a patch its shell ran): it settles that request.
         */
        readonly settles?: true
      }
    | {
        readonly type: "attention-requested"
        readonly requestId: string
        readonly actor: string | null
        readonly toolName: string
        readonly kind: "permission" | "question" | "plan"
        /** What it asks about, and the answers it offers, where its call names them. */
        readonly subject: string | null
        readonly choices: readonly string[]
        /**
         * The tool's input as the hook gave it (questions, a command, a plan), for the
         * harness's dialog adapter to check its dialog against; absent where none came.
         */
        readonly input?: unknown
        /** The directory the agent's hook said it ran in, where it said one. */
        readonly cwd?: string
        /**
         * The files a permission asks to write, as absolute paths, where its harness can tell
         * them from the call, as Codex's patch names them: a write of one of them that lands
         * settles it where no hook does (see the runner's `harnesses/activity.ts`).
         */
        readonly writes?: readonly string[]
        /**
         * Whether the harness's own approval reviewer decides it in the person's place while
         * one is on (`reviewer-observed`), as Codex's reviewer does a `PermissionRequest`
         * under `approvals_reviewer = "auto_review"`: the request then waits on the reviewer,
         * not the person, until it settles or its dialog shows after all (`dialog-shown`).
         */
        readonly reviewable?: true
        /**
         * Whether only the screen told it (see `DialogAdapter.screenRequest`): the terminal
         * manager raises it, and it resumes no turn.
         */
        readonly screen?: true
        /**
         * Whether only a root turn running asks it, and only a snapshot that may lag behind
         * the turn's end tells it, as Antigravity's status line shows a confirmation: it
         * counts only while a turn runs, or one a `turn-working` resumed.
         */
        readonly midTurn?: boolean
        /**
         * Whether it asks without waiting, as Codex's `request_user_input_async` does: the
         * agent works on and its prompt stays free, so it blocks no prompt or message, and it
         * outlives the turn that asked it. Only its own result, or the person's prompt once
         * no turn runs, settles it.
         */
        readonly detached?: true
        /**
         * The questions a detached request asks where each is answered on its own, as
         * Codex's async questions are: its results then name the part they answer (`part`),
         * and it settles once every part has its answer.
         */
        readonly parts?: readonly string[]
      }
    | {
        readonly type: "attention-resolved"
        readonly requestId: string
        readonly actor: string | null
        readonly toolName: string
        readonly loose: boolean
        /**
         * Allowed, as its result's hook says, settled however it was, as its result in the
         * transcript says (a prompt that timed out and denied it fires no hook), or denied
         * before it ran, as Codex's result says when its approval reviewer rejected it.
         */
        readonly outcome: "allowed" | "settled" | "denied"
        /**
         * A loose result's floor: it resolves only a request asked from then on, as the
         * call it answers started then, so an older request of that tool still pending
         * isn't taken for its own.
         */
        readonly since?: number
        /**
         * Whether a loose result resolves every request it matches, not the oldest alone, as
         * the end of a script does, which leaves none of its calls waiting.
         */
        readonly every?: true
        /** Whether the call failed as an abort, as Claude Code's `is_interrupt` says. */
        readonly interrupted?: true
        /** The part of a request asked in parts this answers, by its index (see `parts`). */
        readonly part?: number
      }
    | {
        readonly type: "subagent-started"
        readonly actor: string
        /** What kind of subagent it is, in the harness's own words. */
        readonly actorType: string | null
      }
    /**
     * A subagent's turn is over: its stop hook, or what ends it that no hook reports, as
     * Claude Code's TaskStop of an agent, Codex's close_agent, or Codex's rollout recording
     * its turn aborted. What it asked by then waits on the person no longer. A later turn of
     * it starts it again (`subagent-started`).
     */
    | { readonly type: "subagent-stopped"; readonly actor: string }
    /**
     * The harness listed the subagents it has running at `startedAt`, by id with their kind in
     * its own words, as Claude Code's Stop does, its nested ones too: one started before then
     * and not named here ended unseen, as one stopped with its parent does, and one named here
     * that isn't known to run, nor known to have ended since, runs. Told only where the harness
     * gave a list; a hook that names none tells nothing.
     */
    | {
        readonly type: "subagents-listed"
        readonly subagents: readonly { readonly id: string; readonly type: string | null }[]
      }
    | { readonly type: "mode-observed"; readonly planning: boolean }
    /**
     * Who decides the agent's reviewable requests (`reviewable`) from `startedAt` on, as the
     * harness's records say: its own approval reviewer (`automatic`), as Codex's rollout names
     * `approvals_reviewer = "auto_review"` in each turn's `turn_context` and in the
     * `thread_settings_applied` a mid-session change writes, or the person.
     */
    | { readonly type: "reviewer-observed"; readonly automatic: boolean }
    /**
     * The dialog of a request the harness's reviewer was deciding shows on screen, as the
     * runner's dialog tracker read it: the harness asks the person after all, and the request
     * waits on them from then on. Told by the runner, never a harness.
     */
    | { readonly type: "dialog-shown"; readonly requestId: string }
    | { readonly type: "plan-observed"; readonly actor: string | null; readonly plan: PlanSource }
  )

/** Which windows a record's limits replace: see `TelemetryObserved.limitsCover`. */
export type LimitsCover = "all" | "account" | "scoped" | { readonly scope: string }

/**
 * What a session's own records said of its tokens, quotas and model, each part only when
 * they named it: how full its context is, its rate-limit windows, the model's name and its
 * reasoning effort; and the version of the harness that writes them, as a Claude Code
 * transcript line, a Codex rollout's `session_meta` or an Antigravity status line say. The
 * version binds to the session the event names (`Binding.version`) and, alone, changes no
 * telemetry.
 */
export type TelemetryObserved = EventBase & {
  readonly type: "telemetry-observed"
  readonly context?: AgentTelemetry["context"]
  readonly limits?: AgentTelemetry["limits"]
  /**
   * Which of the session's windows `limits` replaces, as a record may speak for only some:
   * `all` of them, as Antigravity's status line lists every quota, and so where it's left
   * out; the `account`'s, those with no scope, as Claude Code's status line tells only its
   * five-hour and weekly windows; every `scoped` one, as Claude Code's usage answer lists
   * all its model windows; or those of one `scope`, as each of Codex's rate-limit snapshots
   * is one limit's.
   */
  readonly limitsCover?: LimitsCover
  readonly model?: AgentTelemetry["model"]
  readonly effort?: AgentTelemetry["effort"]
  readonly version?: string
  /**
   * That the version is the release that created the session, as Codex's rollout names, and
   * may not be the one running it: a version read of the running process outranks it.
   */
  readonly created?: true
}

/**
 * Work an ended turn left running that wakes the agent once done, counted: subagents, and
 * other tasks, as commands run in the background; and whether `more` runs that it doesn't
 * count, as Antigravity's Stop says only that something does. None is both zero, with no
 * more.
 */
export type Background = {
  readonly agents: number
  readonly tasks: number
  readonly more?: true
  /**
   * The tasks' own account of each, where the harness lists them: `tasks` counts them, and
   * the other tasks a harness counts without listing.
   */
  readonly jobs?: readonly BackgroundJob[]
}

/** A command running in the background, as its harness lists it: its id, the agent's words for it, and the command. */
export type BackgroundJob = {
  readonly id: string
  readonly description: string | null
  readonly command: string
}

/** Where a plan is: a file the harness wrote it to, or its text when it named no file. */
export type PlanSource =
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "text"; readonly text: string; readonly truncated: boolean }

/**
 * What a call was, for messaging's loop hold (dev-docs/agent-messaging.md, Guards, "Loops"):
 * a tool of Novadeck's own MCP server, or a read of its descriptor files (`novadeck`); the
 * harness's bookkeeping, which only loads or tracks (`bookkeeping`); a call that only
 * waits, as a shell command of sleeps (`waiting`); else `work`. Each harness's decoder
 * tells it by its own tool names and input.
 */
export type ToolKind = "novadeck" | "bookkeeping" | "waiting" | "work"

/** A normalized fact a harness reported. */
export type HarnessEvent = SessionObserved | ActivityEvent | TelemetryObserved
