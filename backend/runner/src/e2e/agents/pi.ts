import { copyFile, mkdir, writeFile } from "node:fs/promises"
import { basename, join } from "node:path"

import { chat } from "../model/chat.js"
import type { AgentSetup } from "./agent.js"

// A nested run of its own non-interactive mode, asked `prompt`.
const nested = (prompt: string): string => `pi -p '${prompt}'`

/** Its agent folder in the sandbox's home, where `~/.pi/agent` is for the person (never theirs). */
const agentFolder = (home: string): string => join(home, ".pi", "agent")

/**
 * pi against the fake model: the sandbox's `~/.pi/agent/models.json` names a provider on its
 * `openai-completions` API, which the fake model's chat completions dialect speaks, and its
 * `settings.json` picks that model, so it opens at its prompt with no sign-in, trust or update
 * screen (probed 2026-11-24, 1.6.0). `PI_OFFLINE` keeps its model catalogue, its update check
 * and its first-run download of `fd` from the network. Novadeck's own extension comes in through
 * the shim's `-e`, as for a person; nothing here writes it.
 *
 * Provisional until a first run on the fake model: the traits below are from the phase 1 probes.
 */
export const pi: AgentSetup = {
  agent: "pi",
  name: "pi",
  dialect: chat,
  // Its footer shows the model and thinking level (`fake-sonnet • medium`) from the first draw,
  // and something stands over its box: its header, `… ! bash …`, which a fresh start draws some
  // 40 ms after that footer, or a resumed conversation. A screen read between those draws, the
  // rows over the box blank, is no first screen whole: chat.e2e's "refuses "!"" counted the header's
  // `!` drawn after it as one typed (probed 2026-11-24, 1.6.0; #1251, pi 1/4).
  banner: /[^\s─][\s\S]*?\n─{8,}[\s\S]*fake-sonnet/,
  // Its extension's session start comes as it starts, before any prompt (to confirm).
  bindsAtReady: true,
  // What a delivery leaves in the session stays in its later model calls: a `custom_message`
  // entry of its transcript.
  keepsHookText: true,
  refused: [],
  watch: {
    searched: [".pi/agent/settings.json", ".pi/agent/models.json"],
    listed: [".pi/agent/sessions"],
    stamped: [],
  },
  // Where it would otherwise go: the providers it knows by name, and its own site.
  hosts: ["api.openai.com", "api.anthropic.com", "openrouter.ai", "pi.dev"],
  credentials: [],
  // The one Escape that aborts a turn prints `Operation aborted` in its transcript.
  interrupted: () => /Operation aborted/,
  // While a turn runs, its top rule holds a spinner and `Working`.
  running: /Working/,
  // A prompt given mid-turn shows dim above the box as `Steering: <prompt>`, until the turn's
  // tool calls end (probed 2026-11-24, 1.6.0, busy.probe.json `steerQueued`); an image's path,
  // which goes in its box as text, leads it, and a row too long for the screen ends cut, `...`
  // (Windows CI's long upload path, 2026-11-24), where the prompt's words can't be seen.
  queued: (prompt) =>
    new RegExp(
      `Steering: (?:(?:\\S+ )?${prompt.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}|\\S+\\.\\.\\.(?:\\n|$))`,
    ),
  // Under what is queued: `↳ Alt+Up to edit all queued messages` (`Alt+Q` on Windows, Windows CI
  // 2026-11-24; `Option+Up` on macOS, macOS CI 2026-11-25).
  queueHint: /↳ (?:Alt|Option)\+(?:Up|Q) to edit all queued messages/,
  // A prompt entered mid-turn goes through every extension's `input` handler (Novadeck's tells the
  // runner) before pi queues it, so a turn whose reply comes in that time (the test's held reply,
  // let go as the prompt is entered) can end first: the Stop's message, then the prompt.
  stopsFirst: "its queued prompt's input handler may run after the turn's end",
  // Escape puts queued messages back in its box a blank line apart (busy.probe.json `altUp`).
  queuedJoin: "\n\n",
  // Seeded with `folderTrusted: false`, the project holds `.pi/settings.json`, which it asks to
  // trust before its TUI starts; `Trust` stands first, selected (dialogs.probe.json `trust`).
  trust: {
    folder: {
      shows: /Trust project folder\?/,
      select: "",
      trusts: /→ Trust\s*$/m,
    },
  },
  // It has no `/clear`: `/new` starts a new session, as `session_start{reason:"new"}` says.
  clear: "/new",
  // Its `/quit` leaves it; it has no `/exit`.
  exit: "/quit",
  // Its `/session` prints the session's file, id and usage in the transcript, with no model call.
  idleCommand: "/session",
  // Its `/settings` opens a menu over the box, which the live-slice test closes with Escape.
  view: "/settings",
  shell: {
    run: (_call, command) => ({ calls: [{ name: "bash", input: { command } }] }),
    nested,
  },
  prepare: async (sandbox, model, installed, seed) => {
    // What a project brings in its `.pi` (here its settings) is what pi asks to trust.
    if (seed?.folderTrusted === false) {
      await mkdir(join(sandbox.project, ".pi"), { recursive: true })
      await writeFile(join(sandbox.project, ".pi", "settings.json"), "{}\n")
    }
    const folder = agentFolder(sandbox.home)
    await mkdir(folder, { recursive: true, mode: 0o700 })
    // Its `@` menu lists files with `fd`, which it downloads into its agent folder's `bin` at
    // its first start online; offline here, it gets the copy installed beside it (`tools`).
    const fd = installed.tools?.fd
    if (fd) {
      await mkdir(join(folder, "bin"), { recursive: true })
      await copyFile(fd, join(folder, "bin", basename(fd)))
    }
    // A person's own prompt or tool hook: pi runs no hook commands, so an extension of theirs,
    // in their agent folder's `extensions` (which pi loads beside Novadeck's), runs the script
    // and waits for it, as pi waits for each extension's handler before going on. Its `input`
    // comes as a prompt is sent, a queued one's too, as Claude Code's prompt hook does. A `.js`
    // file: pi finds `.ts` and `.js` there, not `.mjs` (probed 2026-11-24, 1.6.0).
    const hooks = [
      ["input", seed?.promptHook],
      ["tool_result", seed?.toolHook],
    ].filter((each): each is [string, string] => each[1] !== undefined)
    if (hooks.length > 0) {
      await mkdir(join(folder, "extensions"), { recursive: true })
      const run = (script: string) =>
        `async () => { await new Promise((done) => spawn("node", [${JSON.stringify(join(sandbox.project, script))}], { stdio: "ignore" }).on("close", done).on("error", done)) }`
      await writeFile(
        join(folder, "extensions", "own-hooks.js"),
        `import { spawn } from "node:child_process"
export default function (pi) {
${hooks.map(([event, script]) => `  pi.on(${JSON.stringify(event)}, ${run(script)})`).join("\n")}
}
`,
      )
    }
    await writeFile(
      join(folder, "models.json"),
      JSON.stringify({
        providers: {
          fake: {
            name: "Fake",
            baseUrl: `${model.url}/v1`,
            api: "openai-completions",
            apiKey: model.credential,
            models: [
              {
                id: "fake-sonnet",
                name: "Fake Sonnet",
                reasoning: true,
                input: ["text", "image"],
                contextWindow: 200_000,
                maxTokens: 8192,
                cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
              },
            ],
          },
        },
      }),
    )
    await writeFile(
      join(folder, "settings.json"),
      JSON.stringify({
        defaultProvider: "fake",
        defaultModel: "fake-sonnet",
        // No changelog banner for the version run.
        lastChangelogVersion: installed.version,
        // Its /compact refuses a session this small ("Nothing to compact (session too small)",
        // probed 2026-11-24, 1.6.0): a cut of one token's worth changes nothing else.
        compaction: { keepRecentTokens: 1 },
      }),
    )
    return {
      PI_OFFLINE: "1",
      PI_SKIP_VERSION_CHECK: "1",
      PI_TELEMETRY: "0",
    }
  },
  // Its steering gives queued prompts one at a time, each answered before the next (its
  // default `steeringMode`, probed 2026-11-24, 1.6.0).
  oneByOne: true,
  absent: {
    approval:
      "it asks nothing before a tool runs: its docs say it does not ask for approval before every tool call, and an extension's dialog is the person's own (docs/security.md, 1.6.0)",
    questions: "it has no question tool of its own: an extension may draw a select (1.6.0)",
    multiSelect: "it has no question tool of its own (1.6.0)",
    plan: "it has no plan mode: its README says it skips sub-agents and plan mode (1.6.0)",
    mode: "it has no modes to switch between: its README says it skips plan mode (1.6.0)",
    forms: "it has no form dialogs of its own: its MCP client takes none (to confirm)",
    background: "it has no background subagents: it skips sub-agents (README, 1.6.0)",
    "background.command":
      "its bash tool takes `command` and `timeout` alone: it waits for the command (docs, 1.6.0)",
    // Where the platform tells a process's arguments (Linux), a pi started past the shim reads as held
    // by its hooks (`hooksTrusted`); elsewhere Novadeck can't tell such a launch from any other.
    ...(process.platform !== "linux" && {
      "hooks.off":
        "a pi started past Novadeck's shim has no extension, which only the process's arguments tell, and only Linux gives them (macOS and Windows: not read yet)",
    }),
    "trust.hooks":
      "it loads Novadeck's extension, passed with `-e`, with no review: every scenario's session binds unasked (1.6.0)",
    pluginCopy:
      "it keeps no copy of Novadeck's extension in its home: the shim passes the runner's own file for each launch",
    image:
      "it attaches no image in its editor: a pasted image path stays text in the prompt (probed 2026-11-24, 1.6.0, image.probe.json)",
    popup: "nothing shows after a turn but its footer (probed 2026-11-24, 1.6.0)",
    rewind:
      "Escape at an idle prompt does nothing; its `/tree` and `/fork` are typed commands (docs, 1.6.0)",
    "fork.picker":
      "`--fork` takes a session id or path: there is no picker of sessions to choose from at start (docs/cli.md, 1.6.0)",
    "fork.inPlace":
      "its /fork and /clone open a picker of earlier messages that a second Enter confirms, which a scenario's one-line command can't give (docs/sessions.md, 1.6.0)",
  },
}
