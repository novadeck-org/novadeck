import { execFile } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

import { chat } from "../model/chat.js"
import type { AgentSetup } from "./agent.js"

export const e2eModelId = "fake-composer"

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
  welcome: {
    shows: /Thanks for trying Grok Build/i,
    dismiss: "\x17",
    dialog: /Enter create/i,
    gone: /\[Dashboard\]|Enter:send/i,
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
allow = ["Bash(echo *)"]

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
  approval: {
    request: () => ({
      calls: [
        {
          name: "Shell",
          input: { command: 'printf x >> "$HOME/.grok/config.toml"' },
        },
      ],
    }),
    shows: /Allow Execute\?/,
    yes: /^Yes, proceed$/,
    no: /^No, reject/,
    deny: "3",
    denied: /Rejected|rejected the|permission rejected|was rejected/i,
  },
  absent: {
    background: "subagent and background behaviour not probed in Grok Build e2e yet",
    "background.command": "same",
    idleCommand: "/session-info not classified for scenarios yet",
    "trust.hooks":
      "no separate hooks review: project hooks wait on folder trust, and an enabled trusted plugin runs unasked (probed 2026-12-16, 2.0.21, docs/user-guide/10-hooks.md)",
    shell: "hook shape is run_terminal_command (probed); nested shell scenarios are not run yet",
    rewind: "rewind not probed yet",
    popup: "paywall popup not probed yet",
    questions: "question UI not probed yet",
    multiSelect: "question UI not probed yet",
    plan: "plan mode not probed for e2e yet",
    mode: "mode switching not probed yet",
    forms: "forms not probed yet",
    "fork.picker": "fork picker not probed yet",
    "fork.inPlace": "fork in place not probed yet",
    image: "image attach not probed yet",
    pluginCopy:
      "Novadeck's plugin is installed by connect, not copied into ~/.grok; probes still TODO",
  },
}
