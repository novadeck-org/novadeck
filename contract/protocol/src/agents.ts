import { z } from "zod"

import { requestDialogRead } from "./dialogs.js"
import { directory, id } from "./fields.js"
import { agentNames } from "./harnesses.js"
import { inputEnum, openEnum } from "./open.js"
import { singleLine } from "./text.js"

// Agents whose sessions Novadeck identifies and can resume once connected: Claude Code,
// Codex and Antigravity. An agent session id is what the agent itself names its
// session: a UUID today, kept to a plain token so a shell can run it as it is.
//
// A harness a later release added is marked with the revision it came in (`since`), so a UI asks
// for it only of a runner that has it, and the window of runners it works with stays open.
export const agentName = inputEnum(agentNames, { since: { pi: 15 } })
// An agent as a runner tells of it, which a UI reads tolerantly: one of a harness a newer
// runner integrates and this UI doesn't is `newer`, a plain agent with no harness of its
// own here. Inputs, and whatever the runner parses, keep `agentName`.
export const agentNameRead = openEnum(agentNames, { since: 3, unknown: "placeholder" })
export const agentSessionId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/)

// How long the start of an agent's last reply runs at most, in UTF-16 code units: enough
// for one line of a desktop notice or an Inbox entry, and never the whole reply.
export const replyPreviewLength = 120

// How long a failed turn's error runs at most, and how many files a turn names, each a path
// of at most `maxTurnFilePath`, in UTF-16 code units. Producers cut to these.
export const maxTurnError = 2048
export const maxTurnFiles = 16
export const maxTurnFilePath = 1024

// How much an agent's activity and detail carry at most: its subagents running, the jobs it
// waits on, the background shells it started, its actors (the root and its subagents) and the requests waiting on the person,
// a request's choices; and, in UTF-16 code units, a name (an id, a kind, a tool, a choice),
// a description (a job's, a wake's reason), a request's subject and a waited job's or shell's command, and a shell's output path;
// and the prompts given through `agents.prompt` whose receipts it keeps.
export const agentLimits = {
  subagents: 32,
  jobs: 16,
  shells: 16,
  actors: 33,
  requests: 32,
  choices: 16,
  prompts: 8,
  name: 256,
  description: 512,
  subject: 1024,
  command: 4096,
  path: 4096,
  permits: 16,
  quote: 300,
} as const

// Fields of an agent's last turn, shared by its summary and by a stored turn entry.
export const turnReply = z.string().min(1).max(replyPreviewLength)
export const turnError = z.string().min(1).max(maxTurnError)
export const turnFiles = z.array(z.string().min(1).max(maxTurnFilePath)).max(maxTurnFiles)

// How many rate-limit windows an agent's telemetry carries, and how long its model's and
// effort's names and a window's scope run, in UTF-16 code units.
export const telemetryLimits = { windows: 8, model: 128, effort: 32, scope: 64 } as const

// The models a rate-limit window covers, in its harness's words, as Claude Code's weekly
// "Fable" window or Antigravity's "Gemini" quota: a window without one covers all of the
// account's models.
export const limitScope = z.string().min(1).max(telemetryLimits.scope)

// What the agent holding a terminal's foreground is doing, as its own hooks report it:
// working on a turn, or with its turn over while subagents it started run on, which will
// wake the agent (`background`); idle otherwise; or unknown when they have not said. `attention`
// counts the requests waiting on the person, and names the kind of the oldest one.
export const agentActivity = z.strictObject({
  state: openEnum(["working", "idle", "unknown"], { since: 3, unknown: { fallback: "unknown" } }),
  // What its ended turn left running that wakes it once done: subagents, which keep it
  // working, and other tasks such as commands, which don't, as one may run for ever,
  // counted; both zero where its harness says only that something runs. While its turn
  // runs, only the subagents its harness counts running then, as Antigravity's do; null
  // otherwise, and once nothing it started runs.
  background: z
    .strictObject({
      agents: z.number().int().nonnegative(),
      tasks: z.number().int().nonnegative(),
    })
    .nullable(),
  // What its ended turn waits on, which wakes it with no word from anyone: jobs it left
  // running and picks up once they finish (a command run in the background, a Monitor),
  // and a wake-up it set itself. Work that may run for ever, as a dev server, isn't
  // waited on. Each job is described in the agent's own words where it gave them, with
  // when it started and, where its harness gives up on it (a Monitor's timeout), when
  // that is, in epoch milliseconds. Null while a turn runs, where its harness doesn't
  // tell, and once it waits on nothing.
  waiting: z
    .strictObject({
      jobs: z
        .array(
          z.strictObject({
            id: z.string().min(1).max(agentLimits.name),
            description: z.string().min(1).max(agentLimits.description).nullable(),
            command: z.string().max(agentLimits.command),
            since: z.number(),
            until: z.number().nullable(),
          }),
        )
        .max(agentLimits.jobs),
      wake: z
        .strictObject({
          at: z.number(),
          reason: z.string().min(1).max(agentLimits.description).nullable(),
        })
        .nullable(),
    })
    .nullable(),
  // The background shells the agent started that run on beyond the call that started them,
  // with those that ended last, oldest first: the same for every harness, and kept across
  // turns until the harness says each ended. Each has the id its harness names it by, its
  // command, when it started (epoch milliseconds), and `exit`: null while it runs, else when
  // it ended and its exit code, null where its harness gives none (a shell the agent or the
  // person stopped), and `output` where known: the absolute path of the file its output is
  // written to as it runs (Claude Code's and Antigravity's own, Codex's as Novadeck captures
  // it), on the runner's machine. Absent while there is none.
  shells: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(agentLimits.name),
        command: z.string().max(agentLimits.command),
        since: z.number(),
        exit: z.strictObject({ at: z.number(), code: z.number().int().nullable() }).nullable(),
        output: z.string().min(1).max(agentLimits.path).optional(),
      }),
    )
    .max(agentLimits.shells)
    .optional(),
  attention: z.strictObject({
    pending: z.number().int().nonnegative(),
    kind: z.enum(["permission", "question", "plan"]).nullable(),
    // How many of them ask without waiting, as Codex's async questions and the shipping gate's
    // open cards: the agent works on, or has ended its turn, and takes prompts and messages;
    // absent where none does.
    detached: z.number().int().positive().optional(),
  }),
  // Whether it plans rather than acts, as its hooks last said.
  planning: z.boolean(),
  // Its subagents running now, oldest first, each with its kind in the harness's words.
  subagents: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(agentLimits.name),
        type: z.string().max(agentLimits.name).nullable(),
      }),
    )
    .max(agentLimits.subagents),
  // The absolute path its write/edit tools (root or a subagent) wrote last in the turn that
  // runs now, updated by each write, one already written again included. Absent while no
  // turn runs, and until the turn writes something.
  wrote: z.string().min(1).max(maxTurnFilePath).optional(),
  // When the root agent last wrote words in the turn that runs now (epoch milliseconds, as its
  // transcript or rollout dates the text): an assistant text, not its thinking or a tool call.
  // Absent while no turn runs, and until the turn writes some, and where nothing tells it.
  // Every harness tells it from its own records, as no hook fires for a text.
  wordsAt: z.number().optional(),
  // How its latest turn ended: `completed` as its harness said, `failed` on an error,
  // `interrupted` by the person (Escape, or a request they refused, as its hooks or records
  // tell), or `unknown` when it only went idle, as an Escape or a refusal shows in
  // Antigravity. `reply` is the start of what the agent said last in that turn, one line of
  // plain text, where its harness tells it. `at` tells one end from another: when it was
  // reported, in epoch milliseconds, kept as a later report only fills in the same end's
  // reply. Null while a turn runs and before the first ends.
  lastTurn: z
    .strictObject({
      outcome: openEnum(["completed", "failed", "interrupted", "unknown"], {
        since: 3,
        unknown: { fallback: "unknown" },
      }),
      reply: turnReply.nullable(),
      at: z.number(),
      // A failed turn's error as its harness said it; null otherwise or where it gave none.
      error: turnError.nullable(),
      // The usage-limit window this end ran into: its harness said the turn failed on a
      // limit; its records, within a minute of the end, only tell when it resets.
      // Kept for this end once set. Null where none, or no reset time is known.
      limit: z
        .strictObject({
          minutes: z.number().int().positive().nullable(),
          resetsAt: z.number(),
          // The models the window covers, as in the telemetry's `limits`.
          scope: limitScope.optional(),
        })
        .nullable(),
      // Absolute paths its write/edit tools wrote in the turn (root and subagents), first
      // written first, each once.
      files: turnFiles,
      // True only where this end ran into a usage limit, whether or not its window is known
      // (`limit`), so a client shows a limited end without a window as the state it is.
      limited: z.literal(true).optional(),
    })
    .nullable(),
})

// What an agent's own records say of its tokens and quotas: how many tokens its context
// holds, of how many where known, and how much of each rate-limit window it has used, as
// a fraction, with the instant the window resets in epoch milliseconds where known, and
// `scope`, the models it covers where it doesn't cover all of the account's. Every
// harness reports limits this way; none reports the limit itself.
export const agentTelemetry = z.strictObject({
  context: z
    .strictObject({
      occupied: z.number().int().nonnegative(),
      capacity: z.number().int().positive().nullable(),
    })
    .nullable(),
  limits: z
    .array(
      z.strictObject({
        minutes: z.number().int().positive().nullable(),
        used: z.number().min(0).max(1),
        resetsAt: z.number().nullable(),
        scope: limitScope.optional(),
      }),
    )
    .max(telemetryLimits.windows),
  // The model it runs, in its harness's words (a display name where it gives one), and
  // the reasoning effort it was set to; null where its harness doesn't say.
  model: z.string().min(1).max(telemetryLimits.model).nullable(),
  effort: z.string().min(1).max(telemetryLimits.effort).nullable(),
})

// An agent's account, as its own program answers when the runner asks it, whichever
// terminals run: its rate-limit windows, as a terminal's telemetry holds them, and when
// they were read, in epoch milliseconds. The account is the one the person's own shells
// sign in to. Revision 65.
export const accountLimits = z.strictObject({
  agent: agentNameRead,
  limits: agentTelemetry.shape.limits,
  at: z.number(),
})

// A runner-issued reference to an agent's actor or request: clients compare it, and
// never see a harness's own ids.
export const agentRef = z.string().regex(/^[A-Za-z0-9_-]{16}$/)

/**
 * The requests a chat's own Send or Stop sets aside (`agents.prompt`'s and
 * `agents.interrupt`'s `setAside`): the refs of the questions the person saw waiting, as
 * `agents.detail` lists them. Only those are set aside; any other request waiting refuses.
 */
export const setAsideRefs = z.array(agentRef).min(1).max(8)

// How much of a feature Novadeck can tell of an agent: all of it, some, or nothing.
const coverageLevel = z.enum(["unsupported", "partial", "complete"])
const agentCoverage = z.strictObject({
  session: coverageLevel,
  activity: coverageLevel,
  attention: coverageLevel,
  actors: coverageLevel,
  transcripts: coverageLevel,
  planning: coverageLevel,
  usage: coverageLevel,
  limits: coverageLevel,
  context: coverageLevel,
})

// A prompt given through `agents.prompt`, and whether the agent's own record (its transcript)
// has it, as the runner reads that record with the harness's decoder, the one the chat's
// transcript comes from (see dev-docs/backend-api.md, "Prompt receipts"):
// - `pending`: sent, and not in the record yet;
// - `settled`: there, as the person's words of the user item at `item` of the root's
//   transcript (`agents.transcript`'s index), which a client may show the prompt as until
//   it has that item;
// - `unrecorded`: the agent's turns went by, and the record never got it;
// - `in-box`: not in the record, and back in the agent's own input box, as an Escape in the
//   terminal puts queued words back;
// - `withdrawn`: a Stop through `agents.interrupt` handed the words back.
// `text` is the prompt as given while a client may still show it, null once settled or
// withdrawn. `sentAt` is when its Enter was pressed, on the runner's clock, in epoch
// milliseconds. A prompt a late record settles moves from `unrecorded` or `in-box` to
// `settled`.
export const promptReceipt = z.strictObject({
  ref: agentRef,
  text: z.string().max(16_384).nullable(),
  sentAt: z.number(),
  state: z.enum(["pending", "settled", "unrecorded", "in-box", "withdrawn"]),
  item: z.number().int().nonnegative().nullable(),
})
export type PromptReceipt = z.infer<typeof promptReceipt>

// What an agent's own input box holds on its screen, so a client can show what a prompt would
// go out with: `text` as the box shows it (a placeholder for a long paste shows as that), in its
// prompt or shell `mode`; `tail` where the box may hold more than it shows, as tall as it gets
// or saying so; `known` where all it shows is words Novadeck typed there (a prompt that came
// back), which the next prompt takes out and hands back, unless it's a `tail`. A line a ring left
// is the doorbell's to finish: it doesn't show.
export const agentBox = z.strictObject({
  text: z.string().max(16_384),
  mode: z.enum(["prompt", "shell"]),
  tail: z.boolean(),
  known: z.boolean(),
})
export type AgentBox = z.infer<typeof agentBox>

// `agents.detail` snapshots: the agent a terminal runs, its root and subagents (root
// first; a subagent's parent is null where the harness does not say), each request
// waiting on the person with what it asks about and the answers it offers, and how much
// of each feature this harness tells, and the receipts of the prompts given it through
// `agents.prompt` in this session, oldest first. Without an agent bound, only `terminalId`,
// and the receipts of prompts given an agent at its own prompt before its session binds.
// Its plans are companion items (`companionItem`).
// A permit of the shipping gate (Experimental) that stands for the terminal's agent: what the
// person allowed, by their own words typed there (`quote`, as they wrote them) or by Allow on
// the gate's card (`quote` null), drawn from what Novadeck resolved, never from an agent's
// text. It stands until `until`, and once used (`usedAt`) only for a retry; the person takes
// it back with `agents.takeBack`.
export const standingPermit = z.strictObject({
  id: z.string().min(1).max(64),
  title: z.string().min(1).max(agentLimits.subject),
  quote: z.string().max(agentLimits.quote).nullable(),
  givenAt: z.number(),
  until: z.number(),
  usedAt: z.number().nullable(),
})

export const agentDetail = z.strictObject({
  terminalId: id,
  agent: agentNameRead.nullable(),
  sessionId: agentSessionId.nullable(),
  activity: agentActivity.nullable(),
  telemetry: agentTelemetry.nullable(),
  actors: z
    .array(
      z.strictObject({
        ref: agentRef,
        role: z.enum(["root", "subagent"]),
        parent: agentRef.nullable(),
        type: z.string().max(agentLimits.name).nullable(),
      }),
    )
    .max(agentLimits.actors),
  requests: z
    .array(
      z.strictObject({
        ref: agentRef,
        actor: agentRef,
        kind: z.enum(["permission", "question", "plan"]),
        tool: z.string().max(agentLimits.name),
        subject: z.string().max(agentLimits.subject).nullable(),
        choices: z.array(z.string().max(agentLimits.name)).max(agentLimits.choices),
        dialog: requestDialogRead.nullable(),
        // Whether Novadeck answered it, through `agents.answer`, and the agent has yet to
        // report it settled: nothing more is to be answered there meanwhile.
        answered: z.boolean(),
        // When the request's hook started, on the runner's clock, in epoch milliseconds.
        askedAt: z.number(),
        // A request that asks without holding the agent (Codex's async questions): its
        // prompt stays free, and it is listed after those that hold it. Absent otherwise.
        detached: z.literal(true).optional(),
      }),
    )
    .max(agentLimits.requests),
  coverage: agentCoverage.nullable(),
  // Optional, as a runner from before prompt receipts sends none; this one always does.
  prompts: z.array(promptReceipt).max(agentLimits.prompts).optional(),
  // Optional, as a runner from before it sends none; null while the box holds nothing to show.
  box: agentBox.nullable().optional(),
  // The shipping gate's permits that stand for it, oldest first. Optional, as a runner from
  // before standing permits sends none; this one sends them while the gate is on.
  permits: z.array(standingPermit).max(agentLimits.permits).optional(),
})

// An agent Novadeck can connect: whether it is installed here, and whether Novadeck's
// plugin, which reports its sessions so they can resume, is installed into it.
export const agentIntegration = z.strictObject({
  agent: agentNameRead,
  available: z.boolean(),
  connected: z.boolean(),
  // What keeps a connected agent's messaging from working whole, where something does:
  // `own-status-line`, Antigravity on Windows running the person's own status line, which
  // keeps Novadeck's out, so it is never seen Ready at its first prompt; `outdated`, an agent
  // older than the release Novadeck's plugin works with (opencode's), which loads nothing of
  // Novadeck's until it is updated; `unsupported`, a release newer than Novadeck knows
  // (opencode 2), which loads nothing of Novadeck's either. Read tolerantly from revision 11: a
  // reason a UI doesn't know is `newer`, never the agent's entry dropped from the list.
  limited: openEnum(["own-status-line", "outdated", "unsupported"], {
    since: 11,
    unknown: "placeholder",
  }).optional(),
  // The command that installs the agent here, as a terminal runs it at its first prompt, for
  // an agent that is not `available`: what the person sees before choosing to run it. Absent
  // from a runner from before it, and once the agent is installed.
  installer: z
    .string()
    .min(1)
    .max(4096)
    .regex(singleLine, "A command must be one line, without control characters.")
    .optional(),
  // The agent was connected, and Novadeck's plugin went from it outside Novadeck (another
  // program, or the agent's own plugin commands, removed it), or it isn't connected while
  // agents of it sleep, which only a connected agent wakes: what a person is told, so they
  // reconnect it. Absent while connected, and once the person sets it in Preferences.
  // Revision 14; absent from a runner from before it.
  lost: z.literal(true).optional(),
})

/**
 * Why a `CONFLICT` about typing into an agent's terminal is one, as its data, so a client
 * can tell what clears by itself from what the person settles in the terminal:
 * - `pending`: a request waits on the person, whose dialog would take the text;
 * - `ringing`: another agent's message is reaching the agent (its doorbell rings);
 * - `draft`: the agent's input box holds text already;
 * - `no-agent`: no agent is running in the terminal;
 * - `no-box`: no input box is found on the agent's screen;
 * - `too-tall`: the text has no room in the box on this screen;
 * - `shell`: the box is in its shell mode;
 * - `no-paste`: the screen takes no bracketed paste yet;
 * - `question-words-only`: a prompt with images would set aside a question that takes the
 *   words as its answer (`setAside` over Antigravity's ask_question, whose Write-in takes
 *   words only): nothing was pressed, and the question still waits.
 * Other conflicts carry no data; a client must take a reason it doesn't know as none.
 */
export const conflictReason = z.strictObject({
  reason: z.enum([
    "pending",
    "ringing",
    "draft",
    "no-agent",
    "no-box",
    "too-tall",
    "shell",
    "no-paste",
    "command",
    "question-words-only",
  ]),
  // The words a prompt took out of the agent's box before it failed (see `promptFailure`).
  returned: z.string().optional(),
})

/**
 * What a prompt that failed after it took words out of the agent's box says of them, as
 * `agents.prompt` would have given them (`promptResult`), for a client to put back in the
 * person's draft: they are in the box no longer.
 */
export const promptFailure = z.object({
  returned: z.string().optional(),
  /**
   * Why, as a CONFLICT says (`conflictReason`) of a send that took words out first, or
   * `image-not-shown`: the agent never showed an image of the prompt, which was taken back out.
   */
  reason: z.string().optional(),
})

/**
 * Where each of a message's images stands in its text: `at[i]` is the offset in the text (in
 * UTF-16 code units, as a JavaScript string counts) at which image `i` goes, so the text and
 * images read in order, as the person wrote them ("See this: [image] and fix it"). The
 * offsets run in the images' order, never back, and none past the text's end; several at one
 * offset go in their order. Absent, every image leads the text (all at 0), as before images
 * had places.
 */
export const imagePlaces = z.array(z.number().int().nonnegative()).min(1)

/** Whether `at` gives each of `images` a place in `text`, in order (see `imagePlaces`). */
export const placesFit = (
  text: string,
  images: readonly unknown[] | undefined,
  at: readonly number[] | undefined,
): boolean =>
  at === undefined ||
  (images !== undefined &&
    at.length === images.length &&
    at.every((offset, index) => offset <= text.length && (index === 0 || offset >= at[index - 1]!)))

/**
 * What `agents.interrupt` gives back: the words the person had queued behind the turn that
 * the agent's input box took back as the turn was stopped (Claude Code and Antigravity
 * hand queued messages back for editing), now cleared out of the box, which the chat puts
 * back in the person's draft; null when there were none, and always for Codex, whose
 * queued message goes to the agent as a steer. `images` are the files, of those given to
 * `agents.prompt`, that were in the box with them (Claude Code and Codex put a queued message's
 * images back as `[Image #N]` placeholders, which `returned` leaves out, `at` saying where
 * they stood); absent where none.
 * `returned` may be null with `images` given, for a message of images alone.
 */
export const interruptResult = z.strictObject({
  returned: z.string().nullable(),
  images: z.array(directory).optional(),
  // Where each of `images` stood among the words (see `imagePlaces`): in `returned` (or
  // empty text, where it is null). Absent where none, or where they all led.
  at: imagePlaces.optional(),
})

/**
 * What `agents.prompt` gives: the prompt's receipt's `ref`, whether one follows, and the words
 * it took out of the agent's input box to go: a prompt of Novadeck's that came back there, or a
 * command the box's shell mode held (with its `!`), which a client puts back in the person's
 * draft. Null where it took none; absent from a runner from before it.
 */
export const promptResult = z.strictObject({
  ref: agentRef,
  tracked: z.boolean(),
  returned: z.string().nullable().optional(),
})
export type PromptResult = z.infer<typeof promptResult>
export type InterruptResult = z.infer<typeof interruptResult>

export type { AgentName } from "./harnesses.js"
export type AgentActivity = z.infer<typeof agentActivity>
export type AgentTelemetry = z.infer<typeof agentTelemetry>
export type AccountLimits = z.infer<typeof accountLimits>
export type AgentCoverage = z.infer<typeof agentCoverage>
export type AgentDetail = z.infer<typeof agentDetail>
export type StandingPermit = z.infer<typeof standingPermit>
export type AgentIntegration = z.infer<typeof agentIntegration>
