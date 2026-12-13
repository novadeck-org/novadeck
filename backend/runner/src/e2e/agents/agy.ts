import { readdirSync, statSync } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"

import { atLeast } from "../install.js"
import { gemini } from "../model/gemini.js"
import { asked } from "../model/script.js"
import { nestedRuns, own } from "../scenarios.js"
import type { AgentSetup } from "./agent.js"

// A nested run of its own print mode, asked `prompt`.
const nested = (prompt: string): string => `agy -p '${prompt}'`

// What a subagent's system prompt holds and its root's doesn't (probed 2026-10-02, 1.2.14).
const subagent = "<subagent_reminder>"

/**
 * Antigravity against the fake model: its own folder in the sandbox's `~/.gemini`, seeded
 * past onboarding and its colour-scheme picker and trusting the project, and set to the
 * Gemini API with a key, as it runs without signing in. Signed in with Google it speaks
 * Code Assist instead, but takes its models only from an account's plan, which a fake
 * login can't name, so it never gets as far as a model call. Its updater is off.
 * Seeded with `folderTrusted: false`, it trusts no folder, and asks first. Its hooks need
 * no trust, so `hooksTrusted` changes nothing.
 */
export const agy: AgentSetup = {
  agent: "agy",
  name: "Antigravity",
  dialect: gemini,
  banner: "Antigravity CLI",
  bindsAtReady: false,
  // From 1.5.18 the step its prompt hook injected stays in the conversation (probed
  // 2026-11-27, a ring's delivery in a later ring's call).
  keepsHookText: (version) => atLeast(version, [1, 5, 18]),
  // Its own status screen (probed 2026-10-04, 1.2.14).
  idleCommand: "/help",
  // Its feature flags and its telemetry, and from 1.5.1 its plugin marketplaces' catalogs
  // (www.gstatic.com/antigravity/plugins/marketplace.json and plugins-partners'), which it
  // fetches at start, as its plugin manager refreshes the plugins installed; they are its
  // built-in `agy-plugin-marketplaces` flag's, and no setting was found that turns the
  // fetch off (seen 2026-11-05 in every e2e run of 1.5.1 and read in its binary; 1.4.12 and
  // the nightly's 1.5.0 tried none).
  refused: ["antigravity-unleash.goog", "play.googleapis.com", "www.gstatic.com"],
  watch: {
    searched: [".gemini/antigravity-cli/settings.json"],
    // Its MCP servers' folder, which it rewrites each time it starts.
    listed: [".gemini/antigravity-cli/mcp"],
    // Where Novadeck installs its plugin, and its own plugin data and programs.
    stamped: [
      ".gemini/config/plugins",
      ".gemini/antigravity-cli/plugin_data",
      ".gemini/antigravity-cli/bin",
    ],
  },
  // Its login on Windows, through go-keyring's Credential Manager store, as
  // `gemini:antigravity` (seen 2026-10-09, 1.2.14 and 1.3.2).
  credentials: [/^gemini:antigravity$/i],
  // The same item in the macOS Keychain, which go-keyring asks for through
  // `/usr/bin/security` by service and account, whatever HOME says (1.2.14).
  keychain: [{ service: "gemini", account: "antigravity" }],
  hosts: [
    "generativelanguage.googleapis.com",
    "cloudcode-pa.googleapis.com",
    "daily-cloudcode-pa.googleapis.com",
    "oauth2.googleapis.com",
    "accounts.google.com",
    "www.googleapis.com",
  ],
  // `run_command` asks before it runs anything no setting allows, as "Run this command?",
  // its first choice, running it, selected; its fourth, "No, cancel", is picked by its
  // number alone. A denial ends the turn.
  approval: {
    request: () => ({
      calls: [
        {
          name: "run_command",
          input: {
            CommandLine: "echo approved",
            WaitMsBeforeAsync: 5000,
            toolSummary: "Echo",
          },
        },
      ],
    }),
    shows: /> 1\. Yes, run command/,
    deny: "4",
    denied: /User declined the tool call/,
  },
  // ask_question, which takes several options where it says so.
  asking: {
    multiSelect: true,
    questions: (_call, questions) => ({
      calls: [
        {
          name: "ask_question",
          input: {
            questions: questions.map((question) => ({
              question: question.question,
              options: question.options.map(({ label }) => label),
              is_multi_select: question.multiSelect,
            })),
          },
        },
      ],
    }),
  },
  // A plan is an artifact written for review (RequestFeedback), in the folder of the
  // conversation, the newest one under its `brain` (probed 2026-10-06, 1.2.14).
  // Shift+Tab takes it to accept-edits, then plan mode, each with a hint in its empty box
  // (fixtures/mode-hint.probe.json), which a 40-column window cuts.
  mode: {
    enter: async (terminal) => {
      terminal.press("\x1b[Z")
      await terminal.until(/Accept-edits mode/)
      terminal.press("\x1b[Z")
      await terminal.until(/Plan mode: research/)
    },
    shows: /Plan mode: research/,
  },
  planning: {
    rules: (sandbox, prompt) => [
      own((call) => {
        if (!asked(call, prompt)) return undefined
        const brain = join(sandbox.home, ".gemini", "antigravity-cli", "brain")
        const newest = readdirSync(brain)
          .map((name) => ({ name, at: statSync(join(brain, name)).mtimeMs }))
          .toSorted((a, b) => b.at - a.at)[0]
        if (!newest) throw new Error("Antigravity has no artifact folder yet")
        return {
          calls: [
            {
              name: "write_file",
              input: {
                Path: join(brain, newest.name, "implementation_plan.md"),
                Overwrite: true,
                Content: "# Plan\n\n1. Do the thing\n2. Test the thing\n",
                ArtifactMetadata: {
                  Summary: "A plan to do and test the thing",
                  UserFacing: true,
                  RequestFeedback: true,
                },
              },
            },
          ],
        }
      }),
      own((call) => (call.turns.at(-1)?.role === "tool" ? { text: "Planned." } : undefined)),
    ],
    approved: /\[Approved\] implementation_plan\.md/,
  },
  // `run_command` running its own print mode, which its settings allow (`command(agy -p)`).
  // It waits at most 10 s for the command, its range's top (500 to 10000 ms; 30000 waited
  // 10 s too, probed 2026-10-03, 1.2.14), then backgrounds it; a nested run takes under a
  // second.
  shell: {
    run: (_call, command) => ({
      calls: [
        {
          name: "run_command",
          input: {
            CommandLine: command,
            WaitMsBeforeAsync: 10_000,
            toolSummary: "Run a command",
          },
        },
      ],
    }),
    nested,
  },
  // `/fork` forks in place, its status line naming the fork, saying "Forked conversation"
  // and how to go back (probed 2026-10-03, 1.2.14).
  fork: { inPlace: "/fork" },
  // Escape mid-turn says so (probed 2026-10-02, 1.2.14).
  interrupted: () => /⎿ {2}Interrupted · What should Antigravity CLI do instead\?/,
  // A subagent of its own type `self` runs in a conversation of its own, its model calls
  // told by its system prompt. The root's turn ends while it runs, its Stop saying it isn't
  // fully idle, and the subagent's end wakes it with a message saying it went idle.
  background: {
    start: () => ({
      calls: [
        {
          name: "invoke_subagent",
          input: {
            TypeName: "self",
            Role: "Background helper",
            Prompt: "Work in the background.",
          },
        },
      ],
    }),
    owns: (call) => call.system.includes(subagent),
    // `run_command` waiting its least, 500 ms, then backgrounding the command: its Stop
    // says it isn't fully idle, its status line lists no subagent, and the command's end
    // wakes it with a message (probed 2026-10-04, 1.2.14).
    command: (_call, command) => ({
      calls: [
        {
          name: "run_command",
          input: {
            CommandLine: command,
            WaitMsBeforeAsync: 500,
            toolSummary: "Run a command",
          },
        },
      ],
    }),
  },
  // "Do you trust the contents of this project?", its status line initializing meanwhile,
  // with trusting it selected.
  trust: {
    folder: {
      shows: /> Yes, I trust this folder/,
      select: "",
      trusts: /> Yes, I trust this folder/,
    },
  },
  // Prompts queued while a turn runs go to its model as one USER_INPUT step, joined by a
  // line break; its own history.jsonl keeps them apart, but the conversation holds one
  // message (probed 2026-10-26, 1.4.3).
  merges: true,
  // A pasted image file's path is attached to the prompt, its box showing `▸ 📎 1 media
  // attached (file, 70 B, image/png)` above it; its transcript keeps the image in the
  // step's `media`, apart from the text, and the prompt tells the model "The user has
  // uploaded 1 image(s)" (probed 2026-10-31, 1.4.12; 1.4.3 kept the path as text).
  image: { shows: "1 media attached", inline: false, alone: false },
  absent: {
    forms:
      "it shows no MCP elicitation form to answer: it cancels each at once (probed 2026-11-20, 1.5.12)",
    "fork.picker":
      "no command line forks a conversation: its flags only resume one (`--conversation`, `--continue`), and its fork is the in-place /fork (probed 2026-10-03, 1.2.14)",
    popup:
      "nothing shows after a turn on its Gemini API route, the screen still for 15 s, and its program holds no dialog for after one; its quota screens belong to the Code Assist route (probed 2026-10-02, 1.2.14)",
    rewind:
      "Esc-Esc opens nothing; its rewind is the typed /rewind command, which Untouched covers (probed 2026-10-02, 1.2.14)",
    "trust.hooks":
      "it runs a plugin's hooks with no review: every scenario's session binds unasked (1.2.14)",
  },
  prepare: async (sandbox, model, _installed, seed) => {
    const home = join(sandbox.home, ".gemini", "antigravity-cli")
    await mkdir(home, { recursive: true, mode: 0o700 })
    await writeFile(
      join(home, "settings.json"),
      JSON.stringify({
        onboardingComplete: true,
        trustedWorkspaces:
          seed?.folderTrusted === false
            ? []
            : [
                sandbox.project,
                ...(seed?.trustedInside ?? []).map((name) => join(sandbox.project, name)),
                ...(seed?.trustedInHome ?? []).map((name) => join(sandbox.home, name)),
              ],
        modelProvider: "gemini",
        // Nothing of Novadeck's: its shim passes these rules with Novadeck's MCP tools
        // added, as for anyone's session, so a `send` asks nothing only through it.
        // Its own print mode, so `shell` runs a nested Antigravity unasked. On Windows
        // a command rule allows only the command it names whole, not those it begins
        // (probed 2026-10-10, 1.2.14), so there each nested run is named.
        permissions: {
          allow:
            process.platform === "win32"
              ? [...Object.values(nestedRuns).map(nested), ...(seed?.commands ?? [])].map(
                  (command) => `command(${command})`,
                )
              : ["command(agy -p)"],
        },
      }),
    )
    if (seed?.promptHook !== undefined) {
      await mkdir(join(sandbox.project, ".agents"), { recursive: true })
      await writeFile(
        join(sandbox.project, ".agents", "hooks.json"),
        JSON.stringify({
          seeded: {
            // Its hooks run in the folder of their hooks.json.
            PreInvocation: [
              { type: "command", command: `node ../${seed.promptHook}`, timeout: 30 },
            ],
          },
        }),
      )
    }
    return {
      GEMINI_API_KEY: model.credential,
      GOOGLE_GEMINI_BASE_URL: model.url,
      AGY_CLI_DISABLE_AUTO_UPDATE: "true",
    }
  },
}
