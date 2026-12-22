import { columns, exit, rows, terminalEvents } from "@novadeck/terminal"
import { z } from "zod"

import { agentActivity, agentNameRead, agentTelemetry } from "./agents.js"
import { directory, id } from "./fields.js"
import { openEnum, openUnion } from "./open.js"
import { asLine, singleLine } from "./text.js"

/** The largest file a client may paste into a terminal, in bytes. */
export const maxUploadBytes = 32 * 1024 * 1024
/**
 * The longest part of an upload, in base64 characters: 144 KiB of the file, so a whole
 * `terminals.upload` call fits in `maxWebSocketMessageBytes`.
 */
export const maxUploadPartLength = 196_608
/**
 * The revision from which a runner writes a later upload part where its `at` says, so a client
 * may send several parts of a file at once; to an older runner it sends one at a time.
 */
export const uploadPartsAtSince = 45
/** The most images one `agents.prompt` carries. */
export const maxPromptImages = 8
/**
 * The image types an `agents.prompt` takes, which all three harnesses read from a file: the
 * runner checks a file's first bytes against these before it pastes its path.
 */
export const promptImageTypes = ["image/png", "image/jpeg", "image/gif", "image/webp"] as const

// `name` is the process's own name. `argv` is the foreground process group leader's
// command line, which tells a script apart from its interpreter; null where the
// platform cannot tell and before the runner first looks. The runner truncates both
// to fit.
export const foregroundProcess = z.strictObject({
  name: z.string().max(256),
  argv: z.array(z.string().max(4096)).max(64).nullable(),
})

// A command line a new shell runs at its first prompt, as if typed there: one line of at most
// `maxStartupCommand` characters (`singleLine`: without what one line may not hold).
export const maxStartupCommand = 4096
export const startupCommand = z
  .string()
  .min(1)
  .max(maxStartupCommand)
  .regex(singleLine, "A command must be one line, without control characters.")

/** The most characters a terminal's or window's title holds: an emoji counts once. */
export const maxTerminalTitle = 200

// The title the person gives a terminal: one line, without what one line may not hold
// (`singleLine`). The runner owns it, keeps it with the terminal, and every client shows it.
export const terminalTitle = z
  .string()
  .trim()
  .min(1)
  // In characters, never half of one.
  .refine(
    (title) => [...title].length <= maxTerminalTitle,
    `A title holds at most ${maxTerminalTitle} characters.`,
  )
  .regex(singleLine, "A title must be one line, without control characters.")

/**
 * `text` as a `terminalTitle`: one line (`asLine`), cut to `maxTerminalTitle` characters,
 * never inside one; undefined where nothing is left. For a title made from text no title
 * rule checked, such as an item's name, or one kept before the rule took in more.
 */
export const titleFrom = (text: string): string | undefined => {
  const title = [...asLine(text)].slice(0, maxTerminalTitle).join("").trim()
  return title === "" ? undefined : title
}

// A terminal's handle: a word its Novadeck project gives it as it is created, such as
// `moth`. No other terminal of the project has it while this one is there (terminals made
// before that rule may share one until they close); after the terminal closes it rests an
// hour, then a new terminal of the project may be given it, the one freed longest ago
// first. Once every word is held or resting, the words come again with a letter, as `mothz`
// (an older session's with a number, as `moth2`). It stays as the terminal is renamed,
// agents address each other by it, and people read it as `@moth`. It changes only when the
// person moves the terminal to a session where a terminal made before the rule has it
// already (`terminals.move`).
export const handle = z.string().regex(/^[a-z]{2,12}(?:[2-9]|[1-9][0-9]{1,8})?$/)

// Who a terminal's title is from: the person; murmur, the local model that describes
// terminals; an agent, by its terminal's handle (the one that opened it with a title, or the
// terminal's own, for the title its agent gave it); or
// its session's `default`.
export const titleSource = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("person") }),
  z.strictObject({ kind: z.literal("agent"), by: handle }),
  z.strictObject({ kind: z.literal("murmur") }),
  z.strictObject({ kind: z.literal("default") }),
])

// The runner owns every terminal's identity and facts: which terminals a session has, their
// titles, directories, what they run and ran. Clients keep only how they show them.
// What holds an agent for the person before Novadeck can reach it: `startup`, one of its own
// screens (folder trust, onboarding, an update, a picker); `sign-in`, its sign-in screen, or
// its prompt saying it isn't signed in (Claude Code's, with a session bound); `hooks`,
// Novadeck's hooks aren't on for it there (Codex's hooks review or its hooks untrusted, or
// the person's settings turning them or Novadeck's plugin off), so nothing Novadeck sends
// reaches it, at its screen or at its own prompt.
export const startupScreen = z.enum(["startup", "sign-in", "hooks"])
export type StartupScreen = z.infer<typeof startupScreen>

export const terminalSummary = z.strictObject({
  id,
  sessionId: id,
  // The title the person gave the terminal; else the one the agent that opened it gave;
  // else murmur's latest, if it is on; else the runner's default: the program the terminal
  // was opened to run, as "claude", or "Terminal".
  title: terminalTitle,
  // Who the title is from.
  titleSource,
  // Its handle in its project; it changes only when the person moves the terminal to a
  // session where another terminal has it already (`terminals.move`).
  handle,
  // When it was given that handle, in epoch milliseconds; absent (or 0) where that was long
  // ago or is not known. A project gives a handle again an hour after its terminal closes,
  // so `@moth` written before this time named an earlier terminal, and clients draw it as
  // plain text rather than a link to this one.
  handleGivenAt: z.number().nonnegative().optional(),
  // Whether the runner started a shell for it in this lifetime. A terminal it keeps only
  // as saved, as after the runner restarted, has none until a client restores it, with
  // `create` and `restore`.
  started: z.boolean(),
  // The id of the terminal whose agent opened this one with a brief, its lead; null when
  // none. It changes only when the lead is set or ended, as when the agent here exits, not
  // while the lead's terminal runs or stops. It is an id, not the lead's handle: look the
  // lead's handle up in the roster, as it can change when the lead moves.
  ledBy: id.nullable(),
  // The id of the terminal whose agent opened this one, for an agent, a command or a plain
  // shell, which may have closed since; null when the person opened it. It never changes.
  openedBy: id.nullable(),
  // Whether an agent has reported a session in it since it opened, running now or since
  // exited. It stays true, so what names the terminal by its handle keeps a terminal to
  // find, until the person disconnects that agent's harness.
  agentRan: z.boolean(),
  // Whether the runner can bring it back as it is if it is closed: an agent with a
  // session to resume, or a terminal that is not running one. False for an agent running
  // without a session, and until the runner knows.
  restorable: z.boolean(),
  // Whether a program runs in its shell besides the prompt, known on every OS, as an
  // agent does. False at the prompt.
  busy: z.boolean(),
  // The command it was opened to run at its first prompt; null for a plain shell.
  command: startupCommand.nullable(),
  // The program in its foreground when its shell was last seen, which a fresh shell
  // resumes where it is an agent the runner knows the session of; null when unknown.
  lastProgram: z.string().max(256).nullable(),
  // The shell's current directory as its shell integration last reported it, or where
  // it started; a restart starts there.
  cwd: directory,
  cols: columns,
  rows,
  // Counts the shells this terminal has run: 1 at creation, +1 per restart, 0 while it
  // has none in this runner's lifetime. A report about an older run is stale.
  run: z.number().int().nonnegative(),
  // How the shell ended; null while it runs.
  exit: exit.nullable(),
  // The terminal's foreground process, such as the shell or a program it runs. Null
  // once exited or when the platform cannot tell.
  process: foregroundProcess.nullable(),
  // The agent that reported a session in this shell since its last prompt, so a client
  // can name the program where the process alone cannot, as on Windows. Null otherwise.
  agent: agentNameRead.nullable(),
  // True when that agent (or, for a sleeper, `restingAgent`) is Nova: still
  // `pi` as an agent, but a client shows it as Nova. Absent otherwise, and from a runner before 22.
  nova: z.boolean().optional(),
  // The agent whose own empty prompt shows there, with Novadeck's hooks running for it,
  // before it reported a session, as Codex and Antigravity do only with their first
  // prompt. Null otherwise, and once a session is reported.
  ready: agentNameRead.nullable(),
  // The agent the terminal was opened or woken to run, still starting: its own prompt hasn't
  // shown and it reported no session yet. Null otherwise, once the startup command ended with
  // none, and absent from a runner that never sets it (read as null). It stays set while one of
  // the agent's own screens holds it (`startup`).
  expecting: agentNameRead.nullable().optional(),
  // The agent expected there, held at one of its own screens that wait for the person, a
  // folder-trust, update, sign-in or onboarding screen, before it reported a session, or at
  // its own prompt with Novadeck's hooks off (`hooks`). Null otherwise, and once its prompt
  // shows with its hooks on or a session is reported, but for a session bound at a prompt that
  // says it isn't signed in (`sign-in`), until the prompt no longer says so.
  startup: z.strictObject({ agent: agentNameRead, screen: startupScreen }).nullable(),
  // What that agent is doing; null without one.
  activity: agentActivity.nullable(),
  // A command the person runs in the agent's own shell mode (`!sleep 15`), which no hook
  // tells: `command` as its box held it when Enter ran it, `since` that Enter, in epoch
  // milliseconds. Set while a process it started under the terminal's shell runs, bound or not;
  // null otherwise, and absent from a runner that never sets it (read as null). It is no
  // turn of the agent's: its activity is unchanged by it.
  shellCommand: z
    .strictObject({ command: z.string().max(4096), since: z.number() })
    .nullable()
    .optional(),
  // Its tokens and quotas, once its records named any; null otherwise.
  telemetry: agentTelemetry.nullable(),
  // The agent's latest `done` that still stands, read or not: nothing the person prompted
  // or a message delivered to it came after. The terminal's done mark follows it, not
  // the person looking; null without one.
  reported: z.strictObject({ subject: z.string().max(256), at: z.number() }).nullable(),
  // How many of the shipping gate's permits stand for its agent (Experimental), as
  // `agents.detail`'s `permits` lists them: absent where none does, and while the gate is off.
  permits: z.number().int().positive().optional(),
  // Whether the terminal is asleep: saved, with no shell, its agent's session to resume
  // when someone needs it. A client that sees it wanted creates the terminal as a restore
  // of that agent; one whose wake the runner already asked for is not asleep, as a `create`
  // is coming. False for any terminal with a shell.
  sleeping: z.boolean(),
  // The agent that sleeps there or is waking there, whose session a `create` resumes;
  // null for a terminal with a shell or nothing to resume.
  restingAgent: agentNameRead.nullable(),
  // When a sleeping terminal's agent last ended a turn, in epoch milliseconds, as its
  // standing `done` or its stored finished turns tell; null for any other terminal, or when
  // none is kept. A terminal with a shell says it by its agent's activity.
  lastTurnAt: z.number().nullable(),
  // Whether a sleeping terminal's agent rests on a turn that failed: its session's latest
  // finished turn, with nothing the person prompted or a message delivered to it since. Its
  // error stands as `reported` does, read or not. Absent from a runner that never sets it,
  // and for any other terminal (read as false): a terminal with a shell says it by its agent's
  // activity.
  lastTurnFailed: z.boolean().optional(),
})

// `terminals.requests` items: an agent in terminal `from` asked, through Novadeck's MCP
// server, for a new terminal beside it, in `cwd`, starting `command` at its first prompt;
// `focus` when the person asked to see it. A title the agent asked for is the runner's to
// give, as the agent's: the client creates the terminal with `requestId`.
export const terminalRequest = z.strictObject({
  requestId: id,
  from: id,
  sessionId: id,
  cwd: directory,
  command: startupCommand.optional(),
  focus: z.boolean(),
})

// The client's answer to a request: the terminal it opened, or why it didn't, in a
// sentence the agent can pass on.
export const terminalRequestAnswer = z.union([
  z.strictObject({ requestId: id, terminalId: id }),
  z.strictObject({ requestId: id, reason: z.string().trim().min(1).max(512) }),
])

// `terminals.move` input: the terminal the person moves and the session of the same project it
// goes to. `handles` and `lead` undo an earlier move: the handles each moved terminal had
// before, by id, taken back where nothing in the project holds them and they are not resting
// for another terminal, and the id of the lead the terminal left, which it rejoins while that
// lead is there. A terminal keeps its handle in the new session, since it is the project's,
// unless a terminal there has it already (only terminals made before handles were unique in
// a project can); it gets the project's next then.
export const terminalMove = z.strictObject({
  terminalId: id,
  to: z.strictObject({ sessionId: id }),
  handles: z.record(id, handle).optional(),
  lead: id.optional(),
})
export type TerminalMove = z.infer<typeof terminalMove>

// What a move did: the session the terminals are in now, and each one it moved, the
// terminal asked for first and then its team, with the handle it has there and the one it
// had, so the person is told of a change and an undo can take it back.
export const terminalMoved = z.strictObject({
  sessionId: id,
  moved: z.array(z.strictObject({ terminalId: id, handle, was: handle })).min(1),
  // The id of the lead the terminal left, as it went without it; null when it had none.
  left: id.nullable(),
})
export type TerminalMoved = z.infer<typeof terminalMoved>

// What an agent asks the person to approve, through Novadeck's MCP server: `close`, a
// terminal of its session that runs an agent it doesn't lead or a program other than its
// shell; `lead`, to lead the agent there from now on, with `brief` as the first message it
// sends it; or `run`, to open a terminal that starts `command` in `cwd`, the one-line command
// exactly as the shell would be given it. For `run`, the request's `terminalId` is the asking
// terminal's own, as no terminal exists yet. `take`, to take the git worktree at `path`, on
// `branch`, from the terminal that owns it, which is the request's `terminalId`. `join`, to join
// the team of the terminal that is the request's `terminalId`, with `message` as its
// introduction if it has one; `leave`, to leave the team of the lead that is the request's
// `terminalId`; `hand`, to hand its team to the terminal that is the request's `terminalId`, one
// it leads.
// An action a UI doesn't know is `newer`: the request stays, saying it needs a newer Novadeck
// to answer, and offers no answer of its own.
const approvalAction = openUnion(
  "type",
  [
    z.strictObject({ type: z.literal("close") }),
    z.strictObject({ type: z.literal("run"), command: startupCommand, cwd: directory }),
    z.strictObject({ type: z.literal("lead"), brief: z.string().min(1).max(4096) }),
    z.strictObject({
      type: z.literal("take"),
      path: z.string().min(1).max(4096),
      branch: z.string().min(1).max(512),
    }),
    z.strictObject({
      type: z.literal("join"),
      message: z.string().min(1).max(4096).optional(),
    }),
    z.strictObject({ type: z.literal("leave") }),
    z.strictObject({ type: z.literal("hand") }),
    // The asking terminal itself, always at confirm, for its current agent session.
    z.strictObject({ type: z.literal("computer") }),
  ],
  { since: 3, unknown: "placeholder" },
)

// Where an approval waits on the person (since revision 56): `ask`, an Inbox entry they answer
// when they choose, as the agent's first call makes it; `confirm`, a dialog that asks them at
// once, as the agent calling again for the same thing while it waits raises it to, once the
// person told it yes in its terminal. Missing, as from a runner before 56: `confirm`.
export const approvalStage = z.enum(["ask", "confirm"])

// `terminals.approvals` items: an agent in terminal `from` asked, through Novadeck's MCP
// server, to do `action` to `terminalId`, a terminal of its session that runs an agent, so
// the client asks the person first and answers with `answerApproval`. `why` is the agent's
// own reason, as it gave it; `at` when it asked, on the runner's clock (both since 56). The
// same `requestId` comes again with `stage` `confirm` once raised. `withdrawn` takes back a
// request the runner no longer waits for, as either terminal closed.
export const approval = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("request"),
    requestId: id,
    from: id,
    terminalId: id,
    sessionId: id,
    action: approvalAction,
    stage: approvalStage.optional(),
    why: z.string().min(1).max(1024).optional(),
    at: z.number().int().nonnegative().optional(),
  }),
  z.strictObject({ type: z.literal("withdrawn"), requestId: id }),
])

// The person's answer to an approval: `approved` when they let it happen, false when they
// kept things as they are.
export const approvalAnswer = z.strictObject({ requestId: id, approved: z.boolean() })

// `terminals.wakes` items: the sleeping agents Novadeck cut short as it stopped, which the person
// is asked about before any is woken (since revision 64). `why`: its turn was running, it waited on
// a background command or wake-up of its own (`waking`), or only messages from before wait for it.
// Asked only where Novadeck was gone briefly; agents cut short longer ago rest, unasked.
export const owedWakes = z.array(
  z.strictObject({
    terminalId: id,
    agent: agentNameRead,
    why: openEnum(["running", "waking", "messages"], { since: 64, unknown: "placeholder" }),
  }),
)
export type OwedWakes = z.infer<typeof owedWakes>

// The person's answer for the terminals it names: `wake` them to carry on, or leave them asleep.
export const wakesAnswer = z.strictObject({
  terminalIds: z.array(id).min(1).max(1000),
  wake: z.boolean(),
})
export type WakesAnswer = z.infer<typeof wakesAnswer>

// `terminals.watch` events: every terminal's summary, then each later change.
export const terminalChange = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("changed"), terminal: terminalSummary }),
  z.strictObject({ type: z.literal("removed"), terminalId: id, sessionId: id }),
  // Follows the initial `changed` events: terminals not reported by now do not exist.
  z.strictObject({ type: z.literal("synced") }),
])

// The terminal library's attach events, each in the envelope that names its terminal, its
// field first as it always was.
export const terminalEvent = z.discriminatedUnion("type", [
  z.strictObject({ terminalId: id, ...terminalEvents.snapshot.shape }),
  z.strictObject({ terminalId: id, ...terminalEvents.output.shape }),
  z.strictObject({ terminalId: id, ...terminalEvents.resized.shape }),
  z.strictObject({ terminalId: id, ...terminalEvents.exited.shape }),
])

/** Wire-only marker: the attachment is established and holds the reported mode. */
export const terminalAttached = z.strictObject({
  terminalId: id,
  type: z.literal("attached"),
  mode: z.enum(["control", "observe"]),
})

/**
 * Who controls a terminal this client is attached to, as `terminals.controls` tells it: this
 * client (`you`), another (`other`), or none (`none`), as each attachment starts and again as
 * it changes. A client that doesn't know a kind drops it.
 */
export const terminalControl = openUnion(
  "type",
  [
    z.strictObject({
      type: z.literal("control"),
      terminalId: id,
      holder: openEnum(["you", "other", "none"], { since: 8, unknown: "drop" }),
    }),
  ],
  { since: 8, unknown: "drop" },
)

export type TerminalExit = z.infer<typeof exit>
export type ForegroundProcess = z.infer<typeof foregroundProcess>
export type TerminalSummary = z.infer<typeof terminalSummary>
export type TitleSource = z.infer<typeof titleSource>
export type TerminalChange = z.infer<typeof terminalChange>
export type TerminalRequest = z.infer<typeof terminalRequest>
export type TerminalRequestAnswer = z.infer<typeof terminalRequestAnswer>
export type ApprovalAction = z.infer<typeof approvalAction>
export type Approval = z.infer<typeof approval>
export type ApprovalAnswer = z.infer<typeof approvalAnswer>
export type TerminalEvent = z.infer<typeof terminalEvent>
export type TerminalAttached = z.infer<typeof terminalAttached>
export type TerminalControl = z.infer<typeof terminalControl>

// What `terminals.busy` answers: the terminals whose shell holds work a restart would end, and
// those the runner could not read, which a client must not take for idle.
export const busyShells = z.strictObject({ busy: z.array(id), unknown: z.array(id) })
export type BusyShells = z.infer<typeof busyShells>
