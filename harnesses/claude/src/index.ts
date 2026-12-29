import { join } from "node:path"

import { hookTranscript, withLaunch } from "@novadeck/harness-core/decode"
import type { Harness, LaunchProfile, MessagingProfile } from "@novadeck/harness-core/harness"
import {
  chosenFlags,
  forgottenUnits,
  keptFlags,
  resumeFlags,
  type KeptFlags,
} from "@novadeck/harness-core/kept-flags"
import { severs, useField, type OwnedFlags } from "@novadeck/harness-core/launch-args"
import { beside, flavourOf, homeAbove } from "@novadeck/harness-core/paths"
import type { Report } from "@novadeck/harness-core/report"

import { claudeBackground } from "./background.js"
import { box, slice } from "./box.js"
import { conversation, conversations } from "./conversation.js"
import { claudeApart } from "./daemon.js"
import { decode } from "./decode.js"
import { dialogs } from "./dialogs.js"
import { claudeHome } from "./home.js"
import { fallbacks, installer } from "./install.js"
import { models, unlistedEfforts } from "./models.js"
import { connect, connected, disconnect, files, hook, hookDialect } from "./plugin.js"
import { conversational, shapes } from "./shapes.js"
import { allowNovadeck, cmdShim, commands, many, posixShim, valued } from "./shim.js"
import { heldScreen, hooksTrusted, signedOut } from "./startup.js"
import { followSubagent, followTranscript, transcriptPlans } from "./transcript-watch.js"
import { transcripts } from "./transcripts.js"
import { accountReading, limitsReading } from "./usage.js"

// What a hook prints to hand the model `delivery` as context.
const context = (event: string, delivery: string): string =>
  `${JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: delivery } })}\n`

// What continues a Stop's turn with a delivery the model reads once, by version (probed
// with a fake model, 2026-10-31, #589): a `decision: "block"` reason reaches it once up to
// at least 2.1.233, but twice by 2.1.287, as "Stop hook feedback" and again as a "Stop hook
// blocking error"; a Stop's context continues the turn, read once as a system reminder
// ("Stop hook additional context: …"), only from 2.1.163. Its Stop reports `prompt_id`
// from a version between 2.1.177 and 2.1.233 on, so that says the context works, and
// without it a block reads once.
const stop = (delivery: string, payload?: Report["payload"]): string =>
  payload?.prompt_id !== undefined
    ? context("Stop", delivery)
    : `${JSON.stringify({ decision: "block", reason: delivery })}\n`

// A prompt's context is an attachment beside the prompt, never the prompt itself; a tool
// call's context (PostToolUse, or PostToolUseFailure) is a system reminder next to the
// tool's result, which the model reads on its next request.
const messaging: MessagingProfile = {
  exitCommands: ["/exit", "/quit"],
  asks: {
    Stop: "stop",
    UserPromptSubmit: "prompt",
    PostToolUse: "tool",
    PostToolUseFailure: "tool",
  },
  silent: { "*": "" },
  stop,
  prompt: (delivery) => context("UserPromptSubmit", delivery),
  call: (delivery, event) => context(event, delivery),
  reinjectPerCall: false,
  // Up takes a queued prompt back with what its hook printed, unseen (probed 2026-11-06,
  // 2.1.316, `e2e/probes/queued-doorbell.e2e.ts`).
  promptHookOnQueueing: true,
  // What a Stop, a prompt and a tool call print is all kept in its transcript,
  // which it sends again on every later call, and a resumed session's too; its
  // `SessionStart` says `compact` once it compacted them away.
  lasting: ["stop", "prompt", "tool"],
  root: "binding",
  silentOnFailure: false,
  // Escape sets its questions aside and ends the turn with "[Request interrupted by user
  // for tool use]" (probed 2026-11-09, 2.1.316, e2e/probes/question-dismiss.e2e.ts).
  questionEscape: "interrupts",
  // A background agent and shell running, it took a typed prompt (fixture
  // `background-prompt.probe.json`, probed 2026-10-19, 2.1.287).
  promptsInBackground: true,
  // A request made while Novadeck's server still connects names it so, and its tool
  // search waits for it (seen 2026-11-05, 2.1.316, with that server 3 s slow to start).
  toolsAtTurnStart: false,
}

// What a resume carries over: the permission mode, however it was asked for, the model and
// the effort, which `--resume` doesn't bring back with the session (see `LaunchProfile.kept`).
const kept: KeptFlags = {
  valued: {
    "--model": "--model",
    "--effort": "--effort",
    "--permission-mode": "--permission-mode",
  },
  bare: {
    "--dangerously-skip-permissions": "--dangerously-skip-permissions",
    "--allow-dangerously-skip-permissions": "--allow-dangerously-skip-permissions",
  },
  // An agent's own flags (`open_agent`'s `args`) that a bare `--resume` forgets, probed
  // 2026-12-14 (2.1.346, e2e/probes/launch-args.e2e.ts): the plugin and the MCP servers they
  // load don't start again, though the session still lists the tools it had, and its tool
  // rules are gone. It remembers `--append-system-prompt`, `--agent` and `-n`, so those
  // aren't carried. Nor is `--add-dir`, which it forgets too: given again, its "Adding a new
  // directory" dialog holds every start until the person answers, a wake-up nobody watches
  // included, so a resumed agent asks for that folder as for any other outside its own.
  texts: {
    "--plugin-dir": "--plugin-dir",
    "--mcp-config": "--mcp-config",
    "--tools": "--tools",
    "--allowed-tools": "--allowed-tools",
    "--allowedTools": "--allowed-tools",
    "--disallowed-tools": "--disallowed-tools",
    "--disallowedTools": "--disallowed-tools",
  },
  shimmed: [allowNovadeck],
  // Probed 2026-11-07 (2.1.316, launch-flags.e2e.ts): a bare `--resume` brings back the model
  // and the permission mode (`plan`, `acceptEdits`) but not the effort, nor bypass, however
  // asked for (`--dangerously-skip-permissions` or `--permission-mode bypassPermissions`: the
  // footer reads "manual mode", with the Bypass Permissions warning accepted in its settings,
  // `skipDangerousModePermissionPrompt`). Those are given back. `--allow-dangerously-skip-permissions` only offers bypass
  // in the Shift+Tab cycle and is unprobed: a flag that raises permissions is given back only
  // where a probe showed it forgotten, as a stall shows in the Inbox and a raise does not.
  forgets: [
    "--effort",
    "--dangerously-skip-permissions",
    "--permission-mode=bypassPermissions",
    "--plugin-dir",
    "--mcp-config",
    "--tools",
    "--allowed-tools",
    "--disallowed-tools",
  ],
  takesValue: valued,
  takesMany: many,
  print: ["-p", "--print"],
  sets: (flag) => (flag === "--model" ? "model" : flag === "--effort" ? "effort" : undefined),
}

// What an agent's `open_agent` may not pass it in `args` (`LaunchProfile.owned`), as 2.1.346's
// `--help` lists its flags.
const elsewhere =
  "It runs the session somewhere other than this terminal, where Novadeck can't follow it."
const owned: OwnedFlags["flags"] = {
  "--model": useField("model"),
  "--effort": useField("effort"),
  ...Object.fromEntries(
    [
      "-r",
      "--resume",
      "-c",
      "--continue",
      "--session-id",
      "--fork-session",
      "--from-pr",
      "--teleport",
    ].map((flag) => [flag, useField("resume")]),
  ),
  ...Object.fromEntries(
    ["--bg", "--background", "--cloud", "--desktop", "--environment", "--tmux"].map((flag) => [
      flag,
      elsewhere,
    ]),
  ),
  // Probed 2026-12-14 (2.1.346, e2e/probes/launch-args.e2e.ts): `--strict-mcp-config` drops
  // Novadeck's tools; the other three its plugin and hooks too, so no session binds.
  ...Object.fromEntries(
    ["--bare", "--safe-mode", "--restricted"].map((flag) => [
      flag,
      severs("it loads no plugin and runs no hook, Novadeck's among them"),
    ]),
  ),
  "--strict-mcp-config": severs(
    "it loads no MCP server but those of --mcp-config, so not Novadeck's",
  ),
  "--no-session-persistence": severs("Novadeck reads and resumes the session it saves"),
  // A second --settings replaces the shim's (same probe): the status line Novadeck reads the
  // session's limits from, and the worktrees folder it may write in, are gone.
  "--settings":
    "Novadeck passes Claude Code its own --settings, which a second one replaces: put those " +
    "settings in the project's .claude/settings.json or the user's own instead.",
}

const launch: LaunchProfile = {
  start: ["claude"],
  // It holds a command-line prompt behind its trust and startup screens.
  initialPrompt: (line) => Promise.resolve(["claude", line]),
  resumed: (claim, { sessionId }) =>
    sessionId === null ? "waiting" : sessionId === claim ? "worked" : "failed",
  resume: (session, choice = {}, carried = [], _transcript, args = []) => [
    "claude",
    ...launch.choose(choice),
    ...resumeFlags(carried, choice, kept, args),
    ...args,
    "--resume",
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
  owned: { flags: owned },
}

// Its commands that start work for an agent though they open no session here.
const sessionCommands = new Set(["attach", "ultrareview"])

// The folders of its home it writes for itself.
const bookkeepingNames = [
  "plans",
  "projects",
  "todos",
  "shell-snapshots",
  "file-history",
  "session-env",
  // Subagents' memory of the user scope, which they write with Write and Edit.
  "agent-memory",
]

export const claude = {
  id: "claude",
  plugin: "claude",
  installer,
  fallbacks,
  conversation,
  conversations,
  home: claudeHome,
  planFolders: (install) => [join(claudeHome(install), "plans")],
  // What it keeps for itself: plans, and the transcripts and auto memory under `projects`.
  bookkeeping: (install) => bookkeepingNames.map((name) => join(claudeHome(install), name)),
  bookkeepingOf: (transcript) => {
    const home = homeAbove(transcript, "projects", 1, 1)
    return home === undefined
      ? []
      : bookkeepingNames.map((name) => flavourOf(home).join(home, name))
  },
  // Its transcripts are `<home>/projects/<project>/<session>.jsonl`.
  planFoldersOf: (transcript) => beside(transcript, "projects", "plans"),
  connected,
  connect,
  disconnect,
  limitsReading,
  accountReading,
  hookDialect,
  hook,
  files,
  // Novadeck's shim, through which its shells run Claude Code with its status line.
  shims: (platform, machine = {}) =>
    platform === "win32"
      ? [{ path: "claude.cmd", content: cmdShim(machine.worktreesRoot) }]
      : [{ path: "claude", content: posixShim(machine.worktreesRoot), mode: 0o700 }],
  // Its commands other than a session: all of them but `attach`, which opens a background
  // session in the terminal, and `ultrareview`, which submits a cloud review. Its print mode
  // runs it on the caller's text, so that is a session's use. The options that take a
  // value, whose next word is no command.
  nonSession: {
    commands: commands.filter((command) => !sessionCommands.has(command)),
    flags: ["-h", "--help", "-v", "--version"],
    print: ["-p", "--print"],
    takesValue: valued,
    takesMany: many,
  },
  transcripts: { ...transcripts, shapes, conversational },
  plans: transcriptPlans,
  // Its hooks, transcript and status line; see dev-docs/harness-coverage.md.
  // A background subagent's or command's end starts a turn with a task notification.
  wakes: true,
  records: true,
  coverage: {
    session: "partial",
    activity: "partial",
    attention: "partial",
    actors: "partial",
    transcripts: "partial",
    planning: "partial",
    usage: "unsupported",
    limits: "partial",
    context: "partial",
  },
  // Its hooks run with its own process's id in their environment.
  pidVariable: "CLAUDE_PID",
  decode: (report) => withLaunch(decode(report), report, launch.kept),
  transcriptOf: hookTranscript,
  dialogs,
  commandFields: ["command"],
  heldScreen,
  signedOut,
  hooksTrusted,
  launch,
  messaging,
  box,
  slice,
  watch: followTranscript,
  // A subagent's request its person denied, or whose prompt timed out, fires no hook: its own
  // transcript records the call's result.
  watchActor: followSubagent,
  // Its background service, shared by the person's sessions, which a close leaves (daemon.ts).
  apart: claudeApart,
  // The sessions that service runs, which any terminal's agents view may show (background.ts).
  background: claudeBackground,
} satisfies Harness
