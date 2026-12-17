import { join } from "node:path"

import { hookTranscript, withLaunch } from "@novadeck/harness-core/decode"
import type { Harness, LaunchProfile, MessagingProfile } from "@novadeck/harness-core/harness"
import {
  chosenFlags,
  forgottenUnits,
  keptFlags,
  resumeUnits,
  type KeptFlags,
} from "@novadeck/harness-core/kept-flags"
import { printRun, useField, type OwnedFlags } from "@novadeck/harness-core/launch-args"
import { flavourOf, homeAbove } from "@novadeck/harness-core/paths"

import { bannerMarker, bannerVersion } from "./banner.js"
import { box, slice } from "./box.js"
import { conversation, conversations } from "./conversation.js"
import { decode } from "./decode.js"
import { dialogs } from "./dialogs.js"
import { codexHome } from "./home.js"
import { fallbacks, installer } from "./install.js"
import { readModels, unlistedEfforts } from "./models.js"
import { connect, connected, disconnect, files, hook, hookDialect, installed } from "./plugin.js"
import { followRollout, followSubagent, rolloutPlans } from "./rollout.js"
import { conversational, shapes } from "./shapes.js"
import { cmdShim, posixShim, resumeMark } from "./shim.js"
import { aside } from "./side.js"
import { heldScreen } from "./startup.js"
import { startedSession, title, titleWorking } from "./title.js"
import { transcripts } from "./transcripts.js"
import { hooksTrusted } from "./trust.js"

// What a hook prints to hand the model `delivery` as context.
const context = (event: string, delivery: string): string =>
  `${JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: delivery } })}\n`

// A Stop's reason continues the turn as a user-role hook prompt, which the delivery's
// wrapper still attributes to its sender; a prompt's context is a developer message, and
// so is a PostToolUse's, which the model reads on its next request.
const messaging: MessagingProfile = {
  exitCommands: ["/exit", "/quit"],
  asks: { Stop: "stop", UserPromptSubmit: "prompt", PostToolUse: "tool" },
  silent: { "*": "" },
  stop: (delivery) => `${JSON.stringify({ decision: "block", reason: delivery })}\n`,
  prompt: (delivery) => context("UserPromptSubmit", delivery),
  call: (delivery, event) => context(event, delivery),
  reinjectPerCall: false,
  // A Stop's reason and a hook's context are items of its rollout, which it sends again on
  // every later call, and a resumed session's too; its `SessionStart` says `compact` once
  // it compacted them away.
  lasting: ["stop", "prompt", "tool"],
  root: "binding",
  queueKey: "\t",
  silentOnFailure: true,
  // Escape abandons request_user_input and aborts the turn (`turn_aborted`, probed
  // 2026-11-09, 0.167.0, e2e/probes/question-dismiss.e2e.ts).
  questionEscape: "interrupts",
  // A spawned agent running, the root idle, it took a typed prompt (fixture
  // `background-prompt.probe.json`, probed 2026-10-19, 0.163.0).
  promptsInBackground: true,
  // A turn started before Novadeck's server listed its tools gets them at its next
  // request once it has (probed 2026-11-05, 0.166.0, with that server 3 s slow to start).
  toolsAtTurnStart: false,
}

const nonSession = {
  commands: [
    "agents",
    "login",
    "logout",
    "mcp",
    "plugin",
    "app-server",
    "remote-control",
    "completion",
    "update",
    "doctor",
    "sandbox",
    "debug",
    "apply",
    "a",
    "archive",
    "delete",
    "migrate-rollouts",
    "migrate-nfs-db",
    "unarchive",
    "exec-server",
    "features",
    "help",
  ],
  flags: ["-h", "--help", "-V", "--version"],
  // Its `exec` runs it on a prompt, but that is a command; its `-p` is `--profile`.
  print: [],
  takesValue: [
    "-c",
    "--config",
    "--enable",
    "--disable",
    "--remote",
    "--remote-auth-token-env",
    "-i",
    "--image",
    "-m",
    "--model",
    "--local-provider",
    "-p",
    "--profile",
    "-s",
    "--sandbox",
    "-C",
    "--cd",
    "--add-dir",
    "-a",
    "--ask-for-approval",
  ],
  takesMany: ["-i", "--image"],
}

// What an agent's `open_agent` may not pass it in `args` (`LaunchProfile.owned`), as 0.177.4's
// `--help` lists its flags, and the config keys its shim sets (`shim.ts`).
const elsewhere =
  "It runs the session somewhere other than this terminal, where Novadeck can't follow it."
const owned: OwnedFlags = {
  flags: {
    "-m": useField("model"),
    "--model": useField("model"),
    "-C": useField("cwd"),
    "--cd": useField("cwd"),
    "--remote": elsewhere,
    "--remote-auth-token-env": elsewhere,
    "--cloud": elsewhere,
    "--env": elsewhere,
  },
  config: {
    options: ["-c", "--config"],
    keys: {
      model: useField("model"),
      model_reasoning_effort: useField("effort"),
      "sandbox_workspace_write.writable_roots":
        "Novadeck sets it so the agent may write in its worktrees: give more folders with --add-dir.",
      "tui.terminal_title": "Novadeck reads the agent's state from the title it sets.",
      "tui.resume_cwd": useField("resume"),
      "plugins.novadeck@novadeck.": "Novadeck sets its own plugin's settings itself.",
      "shell_environment_policy.set.NOVADECK_":
        "Novadeck sets its own variables in the agent's commands itself.",
    },
  },
  // Its shim runs Codex without Novadeck at `agents` anywhere, a folder's or profile's name too.
  words: {
    agents:
      "Novadeck's shim reads it anywhere as Codex's agents command, which runs without " +
      "Novadeck: name the folder by its path, or the profile otherwise.",
  },
  // Its subcommands that run a session of their own: on a prompt, or one to resume.
  commands: {
    exec: printRun,
    e: printRun,
    review: printRun,
    resume: useField("resume"),
    fork: useField("resume"),
    cloud: elsewhere,
  },
}

// What a resume carries over: the approval policy and sandbox, however they were asked for
// (a flag, its bypass or a config override of the same key), the model and the effort, which
// `codex resume` doesn't bring back with the session (see `LaunchProfile.kept`).
const configKeys = ["model", "model_reasoning_effort", "approval_policy", "sandbox_mode"]
const kept: KeptFlags = {
  valued: {
    "-m": "--model",
    "--model": "--model",
    "-s": "--sandbox",
    "--sandbox": "--sandbox",
    "-a": "--ask-for-approval",
    "--ask-for-approval": "--ask-for-approval",
  },
  bare: {
    "--dangerously-bypass-approvals-and-sandbox": "--dangerously-bypass-approvals-and-sandbox",
    "--dangerously-bypass-hook-trust": "--dangerously-bypass-hook-trust",
    "--approve-for-me": "--approve-for-me",
    "--full-auto": "--full-auto",
  },
  config: { options: ["-c", "--config"], keys: configKeys },
  // An agent's own flags (`open_agent`'s `args`) that a bare `codex resume` forgets (probed
  // 2026-12-14, 0.177.4, e2e/probes/launch-args.e2e.ts): its folders, which its writable roots
  // lose, its profile, and its config overrides but those its listed keys and its shim set,
  // given back as `--config` so `forgets` tells them from the listed keys' `-c`. From 0.178.0 the
  // thread keeps its folders, and its shim leaves them out of the resume (`threadKeeps`).
  texts: { "--add-dir": "--add-dir", "-p": "--profile", "--profile": "--profile" },
  // Nor the commands' environment, which its POSIX shim sets for capture (`posixCapture`) and
  // sets again on every launch where the person's own config doesn't.
  configTexts: {
    give: "--config",
    except: [...Object.keys(owned.config!.keys), "shell_environment_policy."],
  },
  // Probed 2026-11-07 (0.167.0, launch-flags.e2e.ts): a bare `codex resume` brings back the
  // model, the effort, the sandbox, the approval policy and the full bypass (`/status` matched
  // the launch's), so those were given back none; all are still read and saved with the
  // session. Hook trust is not the session's: launched with `--dangerously-bypass-hook-trust`
  // and untrusted hooks, its hooks ran, and a bare `codex resume` of that session showed
  // "Hooks need review" and ran none (same probe, `codex.hook-trust.probe.json`).
  // The sandbox it brings back no longer holds once the shim gives a session the folder of
  // agents' worktrees to write (`rootsSetting`, there in every home since worktrees are on for
  // everyone): with `-c sandbox_workspace_write.writable_roots=[…]` a bare resume of a session
  // launched `--sandbox read-only` ran workspace-write, its approval policy kept; with no roots
  // given it stayed read-only (probed 2026-11-27, 0.172.0, launch-flags.e2e.ts reading the
  // rollout's `turn_context`). So the sandbox, however it was asked for, is given back; but
  // not `--full-auto`, which Codex refuses from 0.171.0 (a session saved with it would fail its
  // resume), and whose workspace-write the roots give anyway. All this to 0.177.x: from 0.178.0
  // a thread keeps its permissions and folders itself, a resume's own replace them or are
  // refused, and its shim leaves out those `threadKeeps` names (probed 2026-12-17, 0.178.0 and
  // 0.177.3, e2e/probes/codex-resume-keeps.e2e.ts).
  forgets: [
    "--add-dir",
    "--profile",
    "--config",
    "--dangerously-bypass-hook-trust",
    "--sandbox",
    "--dangerously-bypass-approvals-and-sandbox",
    ...["read-only", "workspace-write", "danger-full-access"].map(
      (mode) => `-c=sandbox_mode=${mode}`,
    ),
  ],
  takesValue: nonSession.takesValue,
  takesMany: nonSession.takesMany,
  print: nonSession.print,
  sets: (flag, value) =>
    flag === "--model" || value?.startsWith("model=")
      ? "model"
      : value?.startsWith("model_reasoning_effort=")
        ? "effort"
        : undefined,
}

// The config keys that choose a session's permissions, as Codex 0.178.0 reads a resume's own
// (`ResumePermissions::from_overrides`, codex-rs/tui/src/resume_permissions.rs): a key or a
// table of them.
const permissionKeys = [
  "sandbox_mode",
  "sandbox_workspace_write",
  "default_permissions",
  "permissions",
  "network",
  "approval_policy",
  "approvals_reviewer",
]

/**
 * Whether a flag given back (`kept.forgets`) is one a thread keeps itself from Codex 0.178.0: its
 * folders and its permissions ("Switching, resuming, or forking chats preserves each chat's
 * permissions and workspace folders", its release notes). There a resume's own replace the
 * thread's, and a resume that gives `--add-dir` with any of them, or with the shim's roots, is
 * refused: "Cannot confirm --add-dir in the current workspace before resuming." (probed
 * 2026-12-17, 0.178.0, e2e/probes/codex-fork-roots.e2e.ts). Its shim leaves them out for such a
 * Codex, and the resume writes where its launch did, read-only and the full bypass kept, one saved
 * by 0.177.3 too; an older one forgets them, and is given them as before (probed 2026-12-17,
 * 0.178.0 and 0.177.3, e2e/probes/codex-resume-keeps.e2e.ts).
 */
export const threadKeeps = ([flag, value]: readonly string[]): boolean =>
  flag === "--add-dir" ||
  flag === "--sandbox" ||
  flag === "--dangerously-bypass-approvals-and-sandbox" ||
  ((flag === "-c" || flag === "--config") &&
    permissionKeys.some((key) => {
      const named = value?.split("=", 1)[0] ?? ""
      return named === key || named.startsWith(`${key}.`)
    }))

const launch: LaunchProfile = {
  start: ["codex"],
  // It holds a command-line prompt behind its trust and startup screens.
  initialPrompt: (line) => Promise.resolve(["codex", line]),
  // It has no id before its first prompt: reaching ready with the resume running is its
  // sign (an id it never had exits with the shell prompt back instead), and binding clears
  // ready, so an id that is the claim counts as well.
  resumed: (claim, { sessionId, ready }) => (sessionId === claim || ready ? "worked" : "waiting"),
  // `tui.resume_cwd=session` (`resumeMark`) keeps the working-directory question from blocking
  // the resume when the shell's folder is not the session's, as after a `cd` (probed 2026-11-07,
  // 0.167.0, on Linux, macOS and Windows; `-C <dir>` does the same). It is one plain word, as
  // `choose`'s `-c` values are, so every shell and the shims' `%*` and `"$@"` pass it whole. The
  // session's folder, if deleted, still blocks: its availability check says so first.
  // The flags given back that a thread of 0.178.0 or later keeps itself (`threadKeeps`) come
  // last, after that word, where its shim leaves them out for such a Codex (`shim.ts`).
  resume: (session, choice = {}, carried = [], _transcript, args = []) => {
    const given = resumeUnits(carried, choice, kept, args)
    return [
      "codex",
      "resume",
      ...launch.choose(choice),
      ...given.filter((unit) => !threadKeeps(unit)).flat(),
      ...args,
      "-c",
      resumeMark,
      ...given.filter(threadKeeps).flat(),
      session,
    ]
  },
  kept: (argv) => keptFlags(argv, kept),
  forgets: (words) => forgottenUnits(words, kept),
  chosen: (words) => chosenFlags(words, kept),
  // Its cache of the models it lists, in its home; the effort is a config override, left
  // bare (codex reads a value that isn't TOML as a string), so it has no quotes of its own.
  models: (install) => readModels(codexHome(install)),
  unlistedEfforts,
  choose: ({ model, effort }) => [
    ...(model !== undefined ? ["--model", model] : []),
    ...(effort !== undefined ? ["-c", `model_reasoning_effort=${effort}`] : []),
  ],
  owned,
}

// The folders of its home it writes for itself.
const bookkeepingNames = ["sessions", "archived_sessions", "memories", "log"]

export const codex = {
  id: "codex",
  plugin: "codex",
  installer,
  fallbacks,
  conversation,
  conversations,
  home: codexHome,
  // Its sessions' rollouts, its memories and its logs.
  bookkeeping: (install) => bookkeepingNames.map((name) => join(codexHome(install), name)),
  // Its rollouts are `<home>/sessions/<year>/<month>/<day>/rollout-<…>.jsonl`.
  bookkeepingOf: (transcript) => {
    const home = homeAbove(transcript, "sessions", 3, 3)
    return home === undefined
      ? []
      : bookkeepingNames.map((name) => flavourOf(home).join(home, name))
  },
  connected,
  connect,
  disconnect,
  hookDialect,
  hook,
  files,
  installed,
  // Interactive Codex runs its sessions, and their hooks, in a shared background server
  // that knows nothing of the terminal it was started from; see `./shim.ts`.
  shims: (platform, machine = {}) =>
    platform === "win32"
      ? [{ path: "codex.cmd", content: cmdShim(machine.worktreesRoot, machine.pwshShimDir) }]
      : [
          {
            path: "codex",
            content: posixShim(machine.worktreesRoot, machine.capture),
            mode: 0o700,
          },
        ],
  // Its subcommands other than a session (`codex --help`, 0.164.0), with help and version.
  // Its `exec` and `review` run it on the caller's text, as `queue` (a message into a
  // session) and `cloud` (`cloud exec` submits a task) do, so they are a session's use.
  nonSession,
  transcripts: { ...transcripts, shapes, conversational },
  plans: rolloutPlans,
  // Its hooks and rollout; see dev-docs/harness-coverage.md.
  // Nothing it starts wakes it once its turn has ended (probed 2026-10-02, 0.159.3): a
  // subagent or a command left running finishes with the root idle.
  wakes: false,
  records: true,
  coverage: {
    session: "partial",
    activity: "partial",
    attention: "partial",
    actors: "partial",
    transcripts: "partial",
    planning: "partial",
    usage: "unsupported",
    limits: "complete",
    context: "partial",
  },
  decode: (report) => withLaunch(decode(report), report, launch.kept),
  transcriptOf: hookTranscript,
  dialogs,
  commandFields: ["command"],
  title,
  titleWorking,
  screenVersion: bannerVersion,
  screenMarker: bannerMarker,
  startedSession,
  aside,
  heldScreen,
  hooksTrusted,
  // Where it keeps its threads' locks and its configuration, and how it is found.
  environment: ["PATH", "HOME", "CODEX_HOME"],
  launch,
  messaging,
  box,
  slice,
  // The rollout records the session's tokens and the account's rate-limit windows, each
  // turn's mode and the plans it proposes.
  watch: followRollout,
  // A subagent's rollout records Esc on its request, which no hook reports.
  watchActor: followSubagent,
  watchesRunning: true,
} satisfies Harness
