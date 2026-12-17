import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

import { chat } from "../model/chat.js"
import type { AgentSetup } from "./agent.js"

export const e2eModelId = "fake-composer"

/** Novadeck's MCP launcher path in the e2e sandbox (written by createDeck before start). */
const mcpPath = (sandbox: { readonly root: string }) =>
  join(sandbox.root, "data", "shell", "mcp")

/**
 * `agent plugin install` may rewrite ~/.grok/config.toml and drop [mcp_servers] / empty
 * [plugins].enabled. Re-seed after connect (probed 2026-12-16/17, 2.0.21).
 *
 * Note: under fake-model managed-local (`private-inference-eligible`), agent-host loads
 * novadeck but leaves `dynamicTools: []`, so GetMcpTools/CallMcpTool still see no servers
 * (daemon log). Real Cursor/xAI model routes are the swarm path; e2e cannot clear `shell`
 * until that catalog fills.
 */
const ensureMcpServer = async (sandbox: { readonly root: string; readonly home: string }) => {
  const mcp = mcpPath(sandbox)
  if (!existsSync(mcp)) return
  const configPath = join(sandbox.home, ".grok", "config.toml")
  let current = await readFile(configPath, "utf8").catch(() => "")
  if (!current.includes("[mcp_servers.novadeck]")) {
    current = `${current.trimEnd()}

[mcp_servers.novadeck]
command = "${mcp.replaceAll("\\", "/")}"
enabled = true
startup_timeout_sec = 60
`
  }
  // Hooks and plugin MCP stay off until novadeck is listed in [plugins].enabled.
  if (!/\[plugins\][\s\S]*?enabled\s*=\s*\[[^\]]*novadeck/.test(current)) {
    if (/\[plugins\]/.test(current)) {
      current = current.replace(
        /\[plugins\][\s\S]*?(?=\n\[|$)/,
        '[plugins]\nenabled = ["novadeck"]\n',
      )
    } else {
      current = `${current.trimEnd()}

[plugins]
enabled = ["novadeck"]
`
    }
  }
  await writeFile(configPath, current.endsWith("\n") ? current : `${current}\n`)
}

const nested = (prompt: string): string => `agent -p '${prompt}'`

/**
 * Grok Build against the fake model: the sandbox's `~/.grok/config.toml` points chat at the
 * fake model, `preferred_method = "api_key"` keeps the welcome sign-in off, and `XAI_API_KEY`
 * is the only credential the proxy accepts. Novadeck's plugin still comes from connect and
 * the `agent` shim.
 */
export const cursor: AgentSetup = {
  agent: "cursor",
  name: "Grok Build",
  dialect: chat,
  // Provisional until startup-screens probe lands (#cursor-e2e).
  banner: /Fake composer|fake-composer|grok-[\d.]+\s*·|Type a message/i,
  // A follow-up given while a turn runs stays queued until the turn ends (probed 2026-12-16,
  // 2.0.21). Escape leaves it there; Ctrl+C cancels the turn and sends the queue next.
  queueHint: /[▾▸] Queued \d+/,
  // The welcome card shares the screen with the prompt box (Fake composer). Ctrl+W would
  // open a detached worktree and break transcript locate / MCP / nested `agent -p`; stay
  // in the project folder (dismiss empty = use the prompt under the card).
  welcome: {
    shows: /Thanks for trying Grok Build/i,
    dismiss: "",
    gone: /Fake composer|Enter:send|\[Dashboard\]/i,
  },
  bindsAtReady: true,
  keepsHookText: true,
  refused: ["api2.cursor.sh", "api.cursor.com", "grok.com", "x.ai"],
  watch: {
    searched: [".grok/config.toml"],
    listed: [".grok"],
    stamped: [],
  },
  hosts: ["api2.cursor.sh", "api.cursor.com", "grok.com"],
  credentials: [],
  connected: async (sandbox) => {
    await ensureMcpServer(sandbox)
  },
  interrupted: () => /(cancel|abort|interrupted)/i,
  trust: {
    folder: {
      shows: /Do you trust the contents of this directory/i,
      select: "",
      trusts: /Yes, proceed/,
      key: "y",
    },
  },
  prepare: async (sandbox, model, installed, seed) => {
    void installed
    const home = join(sandbox.home, ".grok")
    const agentHostRuntime = join(sandbox.root, "agent-host-runtime")
    await mkdir(home, { recursive: true, mode: 0o700 })
    await mkdir(agentHostRuntime, { recursive: true, mode: 0o700 })
    // No login carried from a developer's own ~/.grok; agent-host must use the sandbox API key only.
    const emptyAuth = "{}\n"
    for (const name of ["auth.json", "mcp_credentials.json", "auth-xai-subscription-token.json"]) {
      await writeFile(join(home, name), emptyAuth, { mode: 0o600 })
    }
    const agentDir = process.env.NOVADECK_E2E_CURSOR_BIN
    const agentBin = agentDir ? join(agentDir, "agent") : ""
    const grokEnv = { ...sandbox.env, HOME: sandbox.home, GROK_HOME: home }
    if (agentBin && existsSync(agentBin)) {
      await execFileAsync(agentBin, ["logout"], { env: grokEnv }).catch(() => {})
      await execFileAsync(agentBin, ["leader", "kill"], { env: grokEnv }).catch(() => {})
      // A developer's own leader can still relay Cursor/xAI tokens into agent-host.
      await execFileAsync(agentBin, ["leader", "kill"], { env: process.env }).catch(() => {})
    }
    const apiBase = `${model.url}/v1`
    const project = sandbox.project.replaceAll("\\", "/")
    if (seed?.folderTrusted !== false) {
      await writeFile(
        join(home, "trusted_folders.toml"),
        `[folders."${project}"]\ntrusted = true\ndecided_at = 1\n`,
      )
    }
    await execFileAsync("git", ["init"], { cwd: sandbox.project, env: grokEnv }).catch(() => {})
    await execFileAsync("git", ["config", "user.email", "e2e@novadeck.test"], {
      cwd: sandbox.project,
      env: grokEnv,
    }).catch(() => {})
    await execFileAsync("git", ["config", "user.name", "Novadeck E2E"], {
      cwd: sandbox.project,
      env: grokEnv,
    }).catch(() => {})
    await execFileAsync("git", ["commit", "--allow-empty", "-m", "novadeck e2e"], {
      cwd: sandbox.project,
      env: grokEnv,
    }).catch(() => {})
    await writeFile(
      join(home, "config.toml"),
      `[endpoints]
cli_chat_proxy_base_url = "${model.url}"
models_list_url = "${apiBase}/models"
xai_api_base_url = "${apiBase}"

[auth]
preferred_method = "api_key"

[models]
default = "${e2eModelId}"

[model.${e2eModelId}]
model = "${e2eModelId}"
base_url = "${apiBase}"
api_key = "${model.credential}"
name = "Fake composer"

[ui]
permission_mode = "ask"
remember_tool_approvals = false

[permission]
allow = [
  "Bash(echo *)",
  "Bash(agent *)",
  "Bash(agent -p:*)",
  "Bash(agent --single:*)",
  "Write(*)",
  "Edit(*)",
  "Read(*)",
  # Grok matches MCPTool(server__tool); novadeck* alone does not (user-guide/22).
  "MCPTool(novadeck__*)",
]

[cli]
use_leader = false

[features]
shared_daemon = false
remote_fetch = false
telemetry = false
cursor_relay_login = false
xai_subscription_route = false
model_list_refresh = false

[plugins]
enabled = []

# Plugin .mcp.json is healthy under agent mcp doctor, but CallMcpTool's in-session
# catalog stayed empty with only the plugin source (probed 2026-12-16, 2.0.21). A
# user-scope stdio entry registers the same launcher for the daemon-route meta-tools.
[mcp_servers.novadeck]
command = "${mcpPath(sandbox).replaceAll("\\", "/")}"
enabled = true
startup_timeout_sec = 60
`,
    )
    return {
      NO_OPEN_BROWSER: "1",
      GROK_DISABLE_TELEMETRY: "1",
      GROK_CURSOR_RELAY_LOGIN: "0",
      GROK_XAI_SUBSCRIPTION_ROUTE: "0",
      GROK_CONFIG: JSON.stringify({
        features: {
          cursor_relay_login: false,
          xai_subscription_route: false,
          model_list_refresh: false,
        },
      }),
      GROK_CLI_CHAT_PROXY_BASE_URL: model.url,
      GROK_HOME: home,
      GROK_AGENT_HOST_RUNTIME_DIR: agentHostRuntime,
      GROK_MODELS_LIST_URL: `${apiBase}/models`,
      GROK_XAI_API_BASE_URL: apiBase,
      XAI_API_KEY: model.credential,
    }
  },
  shell: {
    run: (_call, command) => ({ calls: [{ name: "Shell", input: { command } }] }),
    nested,
  },
  // Ask mode. A protected write (`config.toml`) asks; `2` allows, `3` rejects, Enter takes
  // the marked Yes. `echo` is allowed so the hook probe's shell still runs unasked
  // (probed 2026-12-16, 2.0.21).
  // Model tool `AskQuestion` (hook name `ask_user_question`): id + prompt per question, id
  // per option. Digits pick; multi-select toggles (user-guide/03-keyboard-shortcuts.md).
  asking: {
    multiSelect: true,
    questions: (_call, questions) => ({
      calls: [
        {
          name: "AskQuestion",
          input: {
            questions: questions.map((question, index) => ({
              id: question.header || `q${index + 1}`,
              prompt: question.question,
              allow_multiple: question.multiSelect,
              // Ids equal labels so the tool result names the pick the shared e2e expects.
              options: question.options.map((option) => ({
                id: option.label,
                label: option.label,
              })),
            })),
          },
        },
      ],
    }),
  },
  approval: {
    request: () => ({
      calls: [
        {
          name: "Shell",
          input: { command: 'printf x >> "$HOME/.grok/config.toml"' },
        },
      ],
    }),
    shows: /Allow (?:Execute|Edit|\(Novadeck\) Send)\?/,
    // Shell asks "Yes, proceed"; edit and MCP ask "Yes" (probed 2026-12-16, 2.0.21).
    yes: /^Yes(?:, proceed)?$/,
    no: /^No, reject/,
    deny: "3",
    denied: /Rejected|rejected the|permission rejected|was rejected/i,
  },
  absent: {
    idleCommand:
      "`/status` opens the slash menu and Enter completes `/statusline` into the box (probed 2026-12-16, 2.0.21)",
    // Nested shell and mid-turn messaging both need CallMcpTool(send). On 2.0.21 managed-local
    // + cli_chat_proxy, GetMcpTools catalog and host.mcp.listServers stay empty even with a
    // healthy plugin and user-scope [mcp_servers.novadeck] (probed 2026-12-16).
    shell:
      "Shell and agent -p run; under fake-model managed-local (2.0.21) agent-host loads novadeck but dynamicTools stays [] so GetMcpTools/CallMcpTool see no servers (probed 2026-12-17). Real model routes are required for swarm MCP",
    background:
      "`spawn_subagent` and `run_terminal_command` with `block_until_ms: 0` exist (user-guide/16-subagents.md, 20-background-tasks.md); activity hooks for idle wake not probed in e2e yet",
    "background.command": "same",
    "trust.hooks":
      "no separate hooks review: project hooks wait on folder trust, and an enabled trusted plugin runs unasked (probed 2026-12-16, 2.0.21, docs/user-guide/10-hooks.md)",
    rewind:
      "Esc on an empty Normal-mode composer rewinds; shared rewind-picker scenarios not probed (user-guide/03-keyboard-shortcuts.md, 2.0.21)",
    popup: "no paywall popup in Grok Build e2e (probed 2026-12-16, 2.0.21)",
    plan:
      "`/plan` and `exit_plan_mode` exist; approval is the `a` key on a plan.md preview, and the session file records no mode (user-guide/19-plan-mode.md, probed transcript kinds 2026-12-16)",
    mode:
      "Shift+Tab cycles Normal, Plan, Auto-review, Always-approve, but the session JSONL records no mode for the shared transcript check (probed 2026-12-16, 2.0.21)",
    forms:
      "MCP elicitation forms exist (user-guide/03-keyboard-shortcuts.md); shared forms.e2e needs an MCP form fixture not yet wired for Grok",
    "fork.picker":
      "`agent -r` / `--fork-session` resume; shared fork-picker scenarios not probed (user-guide/14-headless-mode.md, 2.0.21)",
    "fork.inPlace":
      "`--fork-session` forks into a new id rather than replacing the terminal's session in place (user-guide/14-headless-mode.md, 2.0.21)",
    image:
      "image attach / paste into the prompt box not probed for Grok Build e2e yet (2.0.21)",
    pluginCopy:
      "Novadeck's plugin is installed by `agent plugin install` from connect, not copied into ~/.grok as a tree the person edits (probed 2026-12-16, 2.0.21)",
  },
}
