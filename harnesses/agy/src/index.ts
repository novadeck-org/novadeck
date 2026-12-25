import { join } from "node:path"

import { versionName, withLaunch } from "@novadeck/harness-core/decode"
import type { Harness, LaunchProfile, MessagingProfile } from "@novadeck/harness-core/harness"
import {
  chosenFlags,
  forgottenUnits,
  keptFlags,
  resumeFlags,
  type KeptFlags,
} from "@novadeck/harness-core/kept-flags"
import { useField } from "@novadeck/harness-core/launch-args"
import { beside, flavourOf, homeAbove } from "@novadeck/harness-core/paths"

import { box, slice } from "./box.js"
import { conversation, conversations } from "./conversation.js"
import { decode } from "./decode.js"
import { dialogs } from "./dialogs.js"
import { antigravityHome } from "./home.js"
import { fallbacks, installer } from "./install.js"
import { followHolds } from "./listing.js"
import { models, unlistedEfforts } from "./models.js"
import {
  connect,
  connected,
  disconnect,
  files,
  hook,
  hookDialect,
  installed,
  pluginId,
} from "./plugin.js"
import { statusLineLimit, statusLineSettings } from "./settings.js"
import { conversational, shapes } from "./shapes.js"
import { followShells, followWords } from "./shells.js"
import { commands, makeCmdShim, posixShim, valued } from "./shim.js"
import { heldScreen, hooksTrusted } from "./startup.js"
import { shown, startupScreen } from "./status-line.js"
import { transcripts, typedEntry } from "./transcripts.js"
import { accountReading } from "./usage.js"

// A Stop continued with a reason gets it as a lasting system step. A message injected at
// a model call lasts only for that call, so a turn's delivery is injected again on each
// of its later calls (before 1.5.18, `lastingFrom`). Every other answer is an empty object.
const messaging: MessagingProfile = {
  // `/exit` as dev-docs/harness-coverage.md has it leave, and `/quit`, the alias its binary
  // names; a wrong one costs only the grace.
  exitCommands: ["/exit", "/quit"],
  asks: { Stop: "stop", PreInvocation: "prompt" },
  // PreToolUse's is nothing, from the relay for every tool but a shell command, which it asks about.
  silent: { PreToolUse: "", "*": "{}\n" },
  stop: (delivery) => `${JSON.stringify({ decision: "continue", reason: delivery })}\n`,
  prompt: (delivery) => `${JSON.stringify({ injectSteps: [{ ephemeralMessage: delivery }] })}\n`,
  reinjectPerCall: true,
  // Its injected messages last one model call, and no hook tells of a compaction, so
  // every delivery carries its note in full.
  lasting: [],
  root: "status-line",
  silentOnFailure: false,
  // Escape skips the question on screen ("A1: User Skipped"; with several, one per press),
  // and the model's turn goes on; in a command's confirmation it interrupts the turn
  // (probed 2026-11-09, 1.5.2 and 1.5.3, e2e/probes/question-dismiss.e2e.ts and
  // agy-several-questions.e2e.ts).
  questionEscape: "skips",
  // A subagent running, it took a typed prompt (fixture
  // `background-prompt.probe.json`, probed 2026-10-19, 1.2.14).
  promptsInBackground: true,
  // A turn's tools are those its MCP servers had listed as it started: with Novadeck's
  // server 3 s slow to start, `agy -i`'s first request went 0.3 s in, and none of that
  // turn's five over 6 s offered Novadeck's tools; its next turn's did, and holding the
  // turn's first PreInvocation 4 s changed nothing (probed 2026-11-05, 1.4.12 and 1.5.1).
  toolsAtTurnStart: true,
  // Its hooks name no prompt, but its transcript tells what was typed (a USER_EXPLICIT
  // USER_INPUT step) from what woke it: a subagent's message, a Stop hook's continuation
  // or a notice are SYSTEM_MESSAGE steps, and injected messages EPHEMERAL_MESSAGE ones (from
  // 1.5.18, SYSTEM_SDK SYSTEM_MESSAGE ones).
  typedEntry,
}

// From 1.5.18 a message injected at a model call stays in the conversation, a system step of
// the session's (`step:SYSTEM_SDK/SYSTEM_MESSAGE`): a later call of the turn, a later turn and
// a resumed session all hold it, so giving it again on each call gave the model every copy
// (probed 2026-11-27, 1.5.18 against 1.5.16 on the e2e rig, a ring's delivery in a later
// ring's call). Its hook still asks before every call, so a lead's message still reaches it
// at the next one. No hook tells of a compaction, so each delivery still carries its note.
const lastingFrom = [1, 5, 18]
const lastingMessaging: MessagingProfile = {
  ...messaging,
  reinjectPerCall: false,
  asksEveryCall: true,
}

/** Whether a release's version is `least` or later, by its numbers in turn. */
const atLeast = (version: string, least: readonly number[]): boolean => {
  const parts = version.split(/[.+-]/).map((part) => Number.parseInt(part, 10) || 0)
  for (const [at, want] of least.entries()) {
    const have = parts[at] ?? 0
    if (have !== want) return have > want
  }
  return true
}

/** How a release takes part in agents' messaging: its injections last from 1.5.18. */
export const messagingAt = (version: string): MessagingProfile =>
  atLeast(version, lastingFrom) ? lastingMessaging : messaging

/** How long a prompt with no id yet may wait for one before the resume counts as failed. */
const resumeGraceMs = 3_000
const nonSession = {
  commands,
  flags: ["-h", "--help", "--version"],
  print: ["-p", "--print", "--prompt"],
  takesValue: valued,
  takesMany: [],
}

// What a resume carries over: the execution mode, the permission bypass, the sandbox, the
// model and the effort, which `--conversation` doesn't bring back with the conversation (see
// `LaunchProfile.kept`). Go's `flag` reads `-mode x` as `--mode x`.
const kept: KeptFlags = {
  oneDash: true,
  valued: { "--model": "--model", "--effort": "--effort", "--mode": "--mode" },
  bare: {
    "--dangerously-skip-permissions": "--dangerously-skip-permissions",
    "--sandbox": "--sandbox",
  },
  // Probed 2026-11-07 (1.5.2, launch-flags.e2e.ts): a bare `--conversation` brings back none of
  // its mode, model or effort (the footer shows the defaults again), so those are given back,
  // though a `/model` changed since is undone by the launch's. `--sandbox` shows nowhere to
  // probe; it only restricts, so it is given back. `--dangerously-skip-permissions` is
  // remembered (a command that asks without it did not ask on a bare resume of a session
  // launched with it), so it is not given back: it raises permissions.
  forgets: ["--mode", "--model", "--effort", "--sandbox"],
  takesValue: nonSession.takesValue,
  takesMany: nonSession.takesMany,
  print: nonSession.print,
  sets: (flag) => (flag === "--model" ? "model" : flag === "--effort" ? "effort" : undefined),
}

const launch: LaunchProfile = {
  start: ["agy"],
  // Never with its task: `-i` submits its prompt within a second of its start, before
  // Novadeck's MCP server may have listed its tools, which that turn then never has
  // (`toolsAtTurnStart`), and even while its "Do you trust this folder?" dialog is up. It
  // starts plain, and the doorbell rings its task once its prompt shows and that server
  // has listed its tools.
  initialPrompt: () => Promise.resolve(undefined),
  // Its status line gives the id, and an id it never had starts a new conversation
  // without a word: a different id is a failed resume at once, and none once its prompt has
  // shown for a grace is too (a good resume reports its id 0.5 to 0.8 s after its banner, a
  // missing conversation reaches its prompt in about the same time, so the order can race).
  resumed: (claim, { sessionId, ready, readyMs }) =>
    sessionId === claim
      ? "worked"
      : sessionId !== null || (ready && readyMs >= resumeGraceMs)
        ? "failed"
        : "waiting",
  resume: (session, choice = {}, carried = [], _transcript, args = []) => [
    "agy",
    ...launch.choose(choice),
    ...resumeFlags(carried, choice, kept, args),
    ...args,
    "--conversation",
    session,
  ],
  kept: (argv) => keptFlags(argv, kept),
  forgets: (words) => forgottenUnits(words, kept),
  chosen: (words) => chosenFlags(words, kept),
  models: () => Promise.resolve(models),
  unlistedEfforts,
  choose: ({ model, effort }) => [
    ...(model !== undefined ? ["--model", model] : []),
    ...(effort !== undefined ? ["--effort", effort] : []),
  ],
  owned: {
    oneDash: true,
    // As 1.5.30's `--help` lists its flags.
    flags: {
      "--model": useField("model"),
      "--effort": useField("effort"),
      ...Object.fromEntries(
        ["-r", "--conversation", "--resume", "-c", "--continue"].map((flag) => [
          flag,
          useField("resume"),
        ]),
      ),
      "-i": useField("message"),
      "--prompt-interactive": useField("message"),
      "--remote-agent":
        "It runs the session's conversations elsewhere, where Novadeck can't follow them.",
      // Of two --settings, the last holds (`shim.ts`): the person's would drop Novadeck's.
      "--settings":
        "Antigravity takes one --settings, and Novadeck's holds the rule that lets the agent " +
        "use Novadeck's tools unasked: put those settings in the project's or the user's " +
        "Antigravity settings instead.",
    },
  },
}

export const agy = {
  id: "agy",
  // Antigravity installs a plugin folder, which its name must match.
  plugin: join("agy", pluginId),
  installer,
  fallbacks,
  conversation,
  conversations,
  home: antigravityHome,
  // The folders of its conversations, where it writes the plans it asks to be reviewed.
  planFolders: (install) => [join(antigravityHome(install), "brain")],
  planFoldersOf: (transcript) => beside(transcript, "brain", "brain"),
  // The folders of its conversations, where it keeps their artifacts.
  bookkeeping: (install) => [join(antigravityHome(install), "brain")],
  // A conversation's files are `<home>/brain/<conversation>/…`, a few folders deep.
  bookkeepingOf: (transcript) => {
    const home = homeAbove(transcript, "brain", 1, 4)
    return home === undefined ? [] : [flavourOf(home).join(home, "brain")]
  },
  // Its Stop hook runs before its process marks the conversation idle in its summaries
  // (jetbox_summaries_proto.pb), 0.2 to 0.9 s after it (1.5.17, Linux, under load). A process
  // ended meanwhile by a kill, or by Windows' console close, leaves the conversation looking
  // interrupted, and the next process, as it starts, resumes it and runs it: half of the
  // SIGKILLs within 0.9 s of a turn's end did, none 3 s on, and a SIGHUP, as Linux and macOS
  // send, none. Twice the longest lag seen.
  saveMs: 2_000,
  resumesInterrupted: true,
  connected,
  installed,
  connect,
  disconnect,
  hookDialect,
  hook,
  files,
  // A shim which passes --add-dir for the folder of agents' worktrees, and Novadeck's own
  // tools allowed beside the person's rules (`allowNovadeck`), which every session needs. On
  // Windows a batch file stands in for `agy.exe` there (Ctrl+C may ask to end it, cmd reads
  // `& | < > ^` in what it gets); where cmd's AutoRun prints and Novadeck's cmd.exe
  // pass-through is installed (`machine.cmdShimDir`), it also puts that first on PATH.
  shims: (platform, machine = {}) =>
    platform !== "win32"
      ? [
          {
            path: "agy",
            content: posixShim(machine.worktreesRoot, machine.shippingGate === true),
            mode: 0o700,
          },
        ]
      : [
          {
            path: "agy.cmd",
            content: makeCmdShim({
              cmdShimDir: machine.cmdShimDir,
              hooksFolder: machine.cmdShimDir === undefined ? undefined : machine.hooksFolder,
              root: machine.worktreesRoot,
              // Where cmd prints, PreToolUse comes only with the hooks folder, so no rule is
              // written without it either.
              gate:
                machine.shippingGate === true &&
                (machine.cmdPrints !== true ||
                  (machine.cmdShimDir !== undefined && machine.hooksFolder !== undefined)),
            }),
          },
        ],
  // Its status line tells what no hook does: working or idle, a confirmation waiting on
  // the person, and its context and quotas.
  settings: statusLineSettings,
  limited: statusLineLimit,
  accountReading,
  // Its subcommands (`agy --help`, 1.4.8), with help and version (`-v` is no version flag
  // there: it takes an argument, as `agy -v` says). Its print mode, `--print`, `-p` and
  // `--prompt`, runs it on the caller's text, so it is a session's use.
  nonSession,
  transcripts: { ...transcripts, shapes, conversational },
  // Its hooks name no subagents; its status line counts them; see dev-docs/harness-coverage.md.
  // A background subagent's end wakes it with a message saying it went idle.
  wakes: true,
  records: false,
  coverage: {
    session: "partial",
    activity: "partial",
    attention: "partial",
    actors: "unsupported",
    transcripts: "partial",
    planning: "partial",
    usage: "unsupported",
    limits: "partial",
    context: "partial",
  },
  decode: (report) => withLaunch(decode(report), report, launch.kept),
  // The holds that run out, and the background shells and the words its transcript tells of.
  watch: async (run, signal, emit) => {
    await Promise.all([
      followHolds(run, signal, emit),
      followShells(run, signal, emit),
      followWords(run, signal, emit),
    ])
  },
  dialogs,
  commandFields: ["CommandLine"],
  shown,
  startupScreen,
  heldScreen,
  hooksTrusted,
  launch,
  messaging,
  messagingAt,
  // Its status line names its release in every snapshot, before a conversation starts too,
  // where it names no session (`statusLine`): a session's first turn asks before then.
  processVersion: ({ event, payload }) =>
    event === "StatusLine" ? versionName(payload.version) : undefined,
  box,
  slice,
} satisfies Harness
