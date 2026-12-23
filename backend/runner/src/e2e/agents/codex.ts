import { execFile, spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdir, open, readdir, stat, writeFile } from "node:fs/promises"
import { join, relative } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { promisify } from "node:util"

import { trustedIn } from "@novadeck/harness-codex/trust"

import type { DeckTerminal } from "../deck.js"
import type { Sandbox } from "../keychain.js"
import { responses } from "../model/responses.js"
import { asked } from "../model/script.js"
import { runningProcesses } from "../processes.js"
import { own } from "../scenarios.js"
import type { AgentSetup } from "./agent.js"

// The variable Codex reads the fake credential from, as its model provider names it.
const key = "NOVADECK_E2E_CODEX_KEY"

// Plan mode, which offers request_user_input and ends a plan with its "Implement this plan?"
// prompt (probed 2026-10-06, 0.159.3). Its screen is settled before the next prompt.
const planMode = async (terminal: DeckTerminal): Promise<void> => {
  await terminal.submit("/plan")
  await terminal.until(/Plan mode/)
  await new Promise((resolve) => setTimeout(resolve, 1500))
}

const modelEntry = (slug: string, priority: number, tools: readonly string[]) => ({
  slug,
  display_name: slug,
  description: "Novadeck's fake model",
  default_reasoning_level: "medium",
  supported_reasoning_levels: [{ effort: "medium", description: "Medium" }],
  shell_type: "unified_exec",
  visibility: "list",
  supported_in_api: true,
  priority,
  context_window: 200_000,
  truncation_policy: { mode: "tokens", limit: 10_000 },
  support_verbosity: true,
  base_instructions: "You are Codex, here against Novadeck's fake model.",
  experimental_supported_tools: tools,
})

/**
 * The catalog entry of the fake model, as OpenAI's catalog has one for each of its models.
 * Codex offers a tool only to a model whose entry lists it in `experimental_supported_tools`
 * (request_user_input_async comes with `send_user_message_async`), and offers none to a
 * model without an entry; OpenAI's current entries list these two (seen in a
 * models_cache.json of 2026-10-29). The other fields are those 0.163.0 and 0.165.0 need to
 * accept the entry, found by trial.
 */
export const catalog = JSON.stringify({
  models: [
    modelEntry("fake-model", 1, ["send_user_message_async", "clock"]),
    // The cheaper model it offers once its rate limits run low ("Switch to ..."), which it
    // takes from its catalog: the bundled one has it, a catalog of ours must too (0.163.0:
    // gpt-6-luna; gpt-5.6-luna and gpt-5.1-codex-mini don't do).
    modelEntry("gpt-6-luna", 2, []),
  ],
})

// Codex 0.177.3 creates five databases before answering initialize. Switching
// each new file to WAL costs six extra syncs, enough to outlast even the retry
// on a slow CI disk. Seed only empty WAL files in this test's own home. Codex
// still creates every table and runs every migration with its own sync settings.
const seedDatabases = (home: string): void => {
  for (const name of ["state_5", "logs_2", "goals_1", "memories_1", "queue_1"]) {
    const path = join(home, name + ".sqlite")
    if (existsSync(path)) continue
    const db = new DatabaseSync(path)
    try {
      // synchronous is local to this connection, journal_mode persists on disk.
      db.exec("PRAGMA synchronous = OFF; PRAGMA journal_mode = WAL")
    } finally {
      db.close()
    }
  }
}

const config = (
  sandbox: Sandbox,
  url: string,
  trusted: boolean,
  catalogFile: string,
  // Folders trusted whatever `trusted` says: the tour's, a git repository Codex asks about.
  also: readonly string[] = [],
  // OpenAI's own provider, pointed at the fake model, for its rate-limit popup (`popupConfig`).
  openai = false,
): string =>
  `# Codex against Novadeck's fake model, for end-to-end tests.
model = "fake-model"
model_catalog_json = ${JSON.stringify(catalogFile)}
${
  openai
    ? `model_provider = "openai"
openai_base_url = ${JSON.stringify(`${url}/v1`)}`
    : `model_provider = "novadeck-e2e"`
}
# Its ChatGPT backend, which it asks for featured plugins on the way to its prompt.
chatgpt_base_url = ${JSON.stringify(`${url}/backend-api/`)}
check_for_update_on_startup = false
# Its login and MCP servers' credentials in files of its home, never the keyring, whatever
# a later Codex makes the default (MCP's is "auto" in 0.159.3, keyring first).
cli_auth_credentials_store = "file"
mcp_oauth_credentials_store = "file"

# Its usage analytics and the metrics it sends to Statsig.
[analytics]
enabled = false

[otel]
metrics_exporter = "none"

# Its remote feature switches, which it asks Statsig for from 0.180.0 once it runs OpenAI's own
# provider.
[features]
statsig_gates = false
${
  process.platform === "win32"
    ? `
# On Windows its sandbox for commands, which it otherwise asks about once a folder is
# trusted: the one that needs no administrator, as a CI runner's user isn't one.
[windows]
sandbox = "unelevated"
`
    : ""
}
[model_providers.novadeck-e2e]
name = "Novadeck e2e"
base_url = ${JSON.stringify(`${url}/v1`)}
env_key = "${key}"
wire_api = "responses"
${[...(trusted ? [sandbox.project] : []), ...also]
  .map((path) => `\n[projects.${JSON.stringify(path)}]\ntrust_level = "trusted"\n`)
  .join("")}`

/**
 * Codex against the fake model: its own home in the sandbox, with a model provider of
 * its own speaking the Responses API to the fake model, its update check off and the
 * project trusted. Without an OpenAI login it shows no sign-in screen for such a provider.
 * Seeded with `folderTrusted: false`, it trusts no folder and shows "Trust this folder?";
 * with `hooksTrusted: false`, Novadeck's hooks are left for its "Hooks need review" screen,
 * which comes a few seconds after its prompt drew (probed 2026-10-02, 0.159.3). Behind
 * either, Novadeck sees no prompt: its title says nothing, or its hooks don't run.
 */
export const codex: AgentSetup = {
  agent: "codex",
  name: "Codex",
  dialect: responses,
  banner: "OpenAI Codex",
  // Its composer is drawn under "Resuming session…" and drops what is typed there: seen on a
  // loaded Windows runner after a restart (CI run 45623992951).
  loading: /Resuming session/,
  bindsAtReady: false,
  keepsHookText: true,
  steers: true,
  queuedTaken: "it steers what is queued into the turn",
  idleCommand: "/status",
  // Its curated-plugin sync and its startup tips (see `prepare`).
  refused: ["github.com", "api.github.com", "raw.githubusercontent.com"],
  watch: {
    searched: [".codex/config.toml"],
    listed: [],
    // Its login, and Novadeck's copy among its installed plugins. Not the plugins' folder
    // itself: the developer's own Codex refreshes its bundled plugins there whenever it
    // likes, which would trip it with nothing leaked.
    stamped: [".codex/auth.json", ".codex/plugins/cache/novadeck"],
  },
  hosts: ["api.openai.com", "chatgpt.com", "auth.openai.com", "ab.chatgpt.com"],
  // Its approval policy, as the trusted project leaves it (`on-request`), runs commands in
  // its sandbox without asking; one the model asks to run outside it does ask, as "Would
  // you like to run the following command?", its first choice, running it, selected. It
  // has no plain "no": Esc, its third choice, cancels the command and interrupts the turn,
  // which then ends with its Interrupt hook, not a Stop.
  approval: {
    request: () => ({
      calls: [
        {
          name: "exec_command",
          input: {
            cmd: "echo approved",
            sandbox_permissions: "require_escalated",
            justification: "Echo outside the sandbox",
          },
        },
      ],
    }),
    shows: /› 1\. Yes, proceed \(y\)/,
    deny: "\x1b",
    denied: /✗ You canceled the request to run/,
  },
  // request_user_input, in Plan mode only, one option per question; from 0.177.3 in the
  // namespace `message_user`, where a model calls it.
  asking: {
    multiSelect: false,
    enter: planMode,
    questions: (_call, questions) => ({
      calls: [
        {
          name: "message_user.request_user_input",
          input: {
            questions: questions.map((question, index) => ({
              id: `q${index + 1}`,
              header: question.header,
              question: question.question,
              options: question.options,
            })),
          },
        },
      ],
    }),
  },
  // A plan in Plan mode ends with "Implement this plan?", which no hook reports.
  mode: { enter: planMode, shows: /Plan mode/ },
  planning: {
    enter: planMode,
    rules: (_sandbox, prompt) => [
      own((call) =>
        asked(call, prompt)
          ? { text: "<proposed_plan>\n# Plan\n\n- Do the thing\n- Test it\n</proposed_plan>" }
          : undefined,
      ),
      own((call) => (asked(call, "Implement the plan.") ? { text: "Implemented." } : undefined)),
    ],
    approved: /Implement the plan\./,
  },
  // While a turn runs it counts the seconds, saying Escape interrupts it; an Escape pressed
  // before that is drawn is an idle one, offering to edit the previous message (seen in CI,
  // 0.159.3). 0.178.0 draws it at 0s a moment before it reads the key so: an Escape there, 2 ms
  // after the turn's request, was an idle one, twice in one CI run (E2E run 50012313919). Its
  // first second counted, it interrupts.
  running: /Working \([1-9]\d*s • esc to interrupt\)/,
  // Escape mid-turn says so (probed 2026-10-02, 0.159.3).
  interrupted: () => /■ Conversation interrupted/,
  // Esc-Esc browses its transcript, its footer saying so ("↵ rewind · esc back"); a paste
  // leaves that mode and lands in its composer, rewinding nothing (probed 2026-10-02,
  // 0.159.3).
  rewind: { shows: /Browsing transcript · .*↵ rewind/, swallows: false },
  // With its rate limits reported nearly used up beside a turn's reply, it offers a
  // cheaper model once the turn completes, a menu with switching selected (probed
  // 2026-10-02, 0.159.3). From 0.174.0 only on OpenAI's own provider (`quota_provider_id`,
  // `tui/src/chatwidget/rate_limits.rs`), so a seed of `popup: true` points that provider at the
  // fake model, signed in with an API key (see `prepare`).
  popup: {
    reply: (text) => ({ text, limits: { usedPercent: 95 } }),
    shows: /Approaching rate limits[\s\S]*› 1\. Switch to /,
  },
  // Its `exec_command`, running `codex exec`, which a rule of its execution policy allows
  // (see `prepare`). It waits at most 30 s for the command, its cap (300000 waited 30 s,
  // probed 2026-10-03, 0.159.3), then answers that it still runs; a nested run takes
  // under a second.
  // A pasted image file's path becomes an image of the prompt (probed 2026-10-26, 0.163.0).
  image: { shows: "[Image #1]", inline: true, alone: true },
  shell: {
    run: (_call, command) => ({
      calls: [{ name: "exec_command", input: { cmd: command, yield_time_ms: 30_000 } }],
    }),
    nested: (prompt) => `codex exec --skip-git-repo-check '${prompt}'`,
  },
  // `codex fork` picks the session to fork in its "Fork a previous session" picker, each
  // session named by its first prompt; `/fork` forks in place, saying "Fork created"
  // (probed 2026-10-03, 0.159.3).
  fork: {
    picker: { command: "codex fork", picked: (prompt) => new RegExp(`› .*${prompt}`) },
    inPlace: "/fork",
  },
  // No `background`: nothing a Codex agent starts wakes it once its turn has ended (probed
  // 2026-10-02, 0.159.3). A subagent from `spawn_agent` (`multi_agent_v1`, the default,
  // and `collaboration` with `features.multi_agent_v2`) and a command `exec_command` left
  // running (a "background terminal") each finished with the root idle and no model call
  // for 20 s after. A v1 subagent's `<subagent_notification>` only goes with the person's
  // next prompt, and a v2 one's end with none. Novadeck rightly calls such a root Settled.
  absent: {
    forms:
      "its MCP elicitation form fires no hook: its screen raises the request, whose dialog stays raw, answered in the terminal (probed 2026-11-20, 0.170.0)",
    multiSelect: "request_user_input takes one option of a question (probed 2026-10-06, 0.159.3)",
    background: "nothing it starts wakes it once its turn has ended (probed 2026-10-02, 0.159.3)",
    "background.command":
      "nothing it starts wakes it once its turn has ended (probed 2026-10-02, 0.159.3)",
  },
  // Its folder-trust question, "Trust this folder?", has trusting it selected, and its
  // "Hooks need review" screen says "esc skip", which goes on without trusting them. It
  // draws the question before it reads keys, and drops the Enter pressed then (a third
  // to a half of those pressed at the instant it drew, none of those 10 ms or more later;
  // probed 2026-10-08, 0.159.3 and 0.161.0), so the selection is moved away and back
  // first (Down, Up). A review's Esc is pressed again while it shows.
  trust: {
    folder: {
      shows: /› 1\. Trust and continue/,
      select: "\x1b[A",
      trusts: /› 1\. Trust and continue/,
      probe: { away: "\x1b[B", moved: /› 2\. /u },
    },
    // `3` is "Continue without trusting (hooks won't run)". Not Escape: the review draws, then
    // discards pending input for up to a second (`discard_pending_terminal_input`, the same in
    // 0.170.0 and 0.171.0), and a lone ESC read then is an unfinished sequence it waits out,
    // failing the start with "timed out discarding buffered terminal input", which exits
    // Codex (seen at 0.171.0 on a busy macOS and Linux runner). A `3` then is only discarded,
    // and `leave` presses again while the review still shows.
    hooks: { shows: /Hooks need review/, skip: "3" },
  },
  // Its hooks can be trusted only once Novadeck's plugin is in.
  connected: (sandbox, _model, seed) =>
    trustHooks(sandbox, { hooks: seed?.hooksTrusted !== false }),
  prepare: async (sandbox, model, _installed, seed) => {
    const home = join(sandbox.home, ".codex")
    await mkdir(home, { recursive: true, mode: 0o700 })
    seedDatabases(home)
    const catalogFile = join(home, "models.json")
    await writeFile(catalogFile, catalog)
    await writeFile(
      join(home, "config.toml"),
      config(
        sandbox,
        model.url,
        seed?.folderTrusted !== false,
        catalogFile,
        (seed?.trustedInHome ?? []).map((one) => join(sandbox.home, one)),
        seed?.popup === true,
      ),
    )
    // Signed in with an API key, the fake model's credential, as OpenAI's provider needs a login.
    if (seed?.popup === true)
      await writeFile(
        join(home, "auth.json"),
        JSON.stringify({ auth_mode: "apikey", OPENAI_API_KEY: model.credential }),
        { mode: 0o600 },
      )
    if (seed?.promptHook !== undefined)
      await writeFile(
        join(home, "hooks.json"),
        JSON.stringify({
          hooks: {
            UserPromptSubmit: [
              { hooks: [{ type: "command", command: `node ${seed.promptHook}`, timeout: 30 }] },
            ],
          },
        }),
      )
    // It asks about a folder only if a git repository, since 0.160.1 (probed 2026-10-08):
    // 0.159.3 asked about any folder. Without the repository, a newer Codex shows its
    // prompt at once, and a test of the question waits for one that never comes.
    if (seed?.folderTrusted === false)
      await promisify(execFile)("git", ["init", "--quiet"], {
        cwd: sandbox.project,
        env: sandbox.env,
      })
    // Codex syncs OpenAI's curated plugins from GitHub at start, and only without a copy
    // of its own falls back to an archive from chatgpt.com; an empty copy keeps it off
    // that host. The GitHub attempts are refused by the fake model's proxy.
    const curated = join(home, ".tmp", "plugins", ".agents", "plugins")
    await mkdir(curated, { recursive: true })
    await writeFile(
      join(curated, "marketplace.json"),
      JSON.stringify({ name: "openai-curated", plugins: [] }),
    )
    await writeFile(join(home, ".tmp", "plugins.sha"), `${"0".repeat(40)}\n`)
    // `codex exec` runs unasked, as `shell` runs it.
    await mkdir(join(home, "rules"), { recursive: true })
    await writeFile(
      join(home, "rules", "default.rules"),
      'prefix_rule(pattern = ["codex", "exec"], decision = "allow")\n',
    )
    return { CODEX_HOME: home, [key]: model.credential }
  },
}

type Message = { readonly id?: unknown; readonly result?: unknown; readonly error?: unknown }

// The last `bytes` of a file, as text.
const tail = async (path: string, bytes: number): Promise<string> => {
  const file = await open(path, "r")
  try {
    const { size } = await file.stat()
    const length = Math.min(size, bytes)
    const { buffer } = await file.read(Buffer.alloc(length), 0, length, size - length)
    return buffer.toString("utf8")
  } finally {
    await file.close()
  }
}

// The program a command line runs, by its file's name: `node`, `codex.exe`.
const program = (command: string): string =>
  (/^"([^"]*)"/.exec(command)?.[1] ?? command.split(" ")[0] ?? "").split(/[\\/]/).at(-1)!

// Why a part of a scene couldn't be read: the error, and for a command, whether it was
// ended (as by its timeout) and what it printed to stderr.
const why = (error: unknown): string => {
  if (!(error instanceof Error)) return String(error)
  const { killed, signal, stderr } = error as Error & {
    killed?: boolean
    signal?: string | null
    stderr?: string
  }
  return [
    error.message.split("\n")[0]!.slice(0, 200),
    ...(killed ? [`ended${signal ? ` by ${signal}` : ""}`] : []),
    ...(stderr?.trim() ? [`stderr: ${stderr.trim().slice(-1000)}`] : []),
  ].join("; ")
}

// A part of a scene, named, or why it couldn't be read.
const part = (name: string, lines: Promise<string[]>): Promise<string> =>
  lines.then(
    (found) => `${name}:\n${found.join("\n")}`,
    (error: unknown) => `${name}: couldn't read (${why(error)})`,
  )

/**
 * What the machine held when the app-server didn't answer: each process with its parent and
 * command line, those of the sandbox, the app-server's tree and every Codex, node and relay
 * first; and Codex's files under its CODEX_HOME, each with its size and when it last changed
 * relative to the app-server's start, with the tail of each log (where Codex also keeps
 * what the MCP servers it started, as Novadeck's relay, printed). Bounded, and it never
 * fails: what it can't read, it says so.
 */
const scene = async (
  env: Readonly<Record<string, string>>,
  pid: number | undefined,
  began: number,
): Promise<string> => {
  const processes = async (): Promise<string[]> => {
    const rows = await runningProcesses()
    const tree = new Set(pid === undefined ? [] : [pid])
    for (let grew = true; grew;) {
      grew = false
      for (const row of rows)
        if (tree.has(row.parent) && !tree.has(row.pid)) {
          tree.add(row.pid)
          grew = true
        }
    }
    const roots = [env.HOME, env.CODEX_HOME].filter((root): root is string => Boolean(root))
    const rank = (row: (typeof rows)[number]) =>
      tree.has(row.pid)
        ? 0
        : roots.some((root) => row.command.includes(root))
          ? 1
          : /^(codex|node|novadeck-relay|cmd)(\.exe|\.cmd)?$/i.test(program(row.command))
            ? 2
            : 3
    const shown = rows
      .filter((row) => rank(row) < 3)
      .toSorted((one, other) => rank(one) - rank(other))
      .slice(0, 80)
    return [
      `${rows.length} processes; * the app-server's tree, then the sandbox's, then any codex, node, relay or cmd`,
      ...shown.map(
        (row) =>
          `${tree.has(row.pid) ? "* " : "  "}${row.pid} (parent ${row.parent}) ${row.command.slice(0, 400)}`,
      ),
    ]
  }
  const files = async (): Promise<string[]> => {
    const home = env.CODEX_HOME
    if (!home) return ["no CODEX_HOME"]
    const entries = (await readdir(home, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
    const listed = await Promise.all(
      entries.slice(0, 200).map(async (path) => {
        const info = await stat(path).catch(() => undefined)
        if (!info) return `${relative(home, path)} (gone)`
        const at = Math.round(info.mtimeMs - began)
        return `${relative(home, path)} ${info.size} B, changed ${at >= 0 ? "+" : ""}${at} ms`
      }),
    )
    const logs = entries
      .filter((path) => /(^|[\\/])log[\\/]|\.(log|jsonl|txt)$/.test(relative(home, path)))
      .filter((path) => !/[\\/]plugins[\\/]/.test(path))
      .slice(0, 6)
    const tails = await Promise.all(
      logs.map(async (path) =>
        [
          `tail of ${relative(home, path)}:`,
          await tail(path, 1500).catch((error: unknown) => `(unreadable: ${String(error)})`),
        ].join("\n"),
      ),
    )
    return [`${entries.length} files`, ...listed, ...tails]
  }
  return (await Promise.all([part("processes", processes()), part("CODEX_HOME", files())])).join(
    "\n",
  )
}

// How long the app-server may take to answer. Its first start in a new home is slow on a
// Windows runner: it answered `initialize` at +25.5 s and at +40.3 s in the two attempts of
// one CI job, having made its sqlite files from +5 s to +20 s, and was nowhere stuck.
const answerMs = process.platform === "win32" ? 60_000 : 20_000

/**
 * A session with Codex's app-server over stdio, as its TUI and Novadeck talk to it: each
 * request resolves to its result, or fails with its error, after `timeoutMs`, or as soon
 * as the app-server can't answer, as it failed to start or exited. A request that times out
 * is told with what `look` reads of the machine then (`scene`).
 */
export const appServer = (
  env: Readonly<Record<string, string>>,
  timeoutMs = answerMs,
  look: typeof scene = scene,
) => {
  const began = Date.now()
  const events: string[] = []
  const record = (text: string) => {
    events.push(`+${Date.now() - began} ms ${text}`)
    if (events.length > 20) events.shift()
  }
  let stderr = ""
  let buffered = ""
  const diagnostic = (message: string, seen?: string) =>
    new Error(
      `${message}\n${events.join("\n")}\nstderr: ${stderr || "(empty)"}\npartial stdout: ${buffered.slice(-2000) || "(empty)"}${seen ? `\n${seen}` : ""}`,
    )
  // On Windows through cmd, as npm installs it as codex.cmd, which only cmd runs.
  const child =
    process.platform === "win32"
      ? spawn(env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", '"codex app-server"'], {
          env,
          cwd: env.HOME,
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
          windowsVerbatimArguments: true,
        })
      : spawn("codex", ["app-server"], { env, cwd: env.HOME, stdio: ["pipe", "pipe", "pipe"] })
  const pending = new Map<number, (message: Message | Error) => void>()
  // Why the app-server can't answer any more, once it can't.
  let gone: Error | undefined
  const fail = (error: Error) => {
    gone ??= diagnostic(error.message)
    for (const settle of pending.values()) settle(gone)
  }
  child.on("error", (error) => fail(new Error(`Codex's app-server failed: ${error.message}`)))
  child.on("spawn", () => record(`spawned pid ${child.pid}`))
  // Once its output is all read, so an answer it gave before exiting still counts.
  child.on("close", (code, signal) =>
    fail(new Error(`Codex's app-server exited (${signal ?? `code ${code}`})`)),
  )
  let next = 1
  child.stderr.setEncoding("utf8")
  child.stderr.on("data", (chunk: string) => {
    stderr = (stderr + chunk).slice(-4000)
    record(`stderr ${chunk.length} chars`)
  })
  child.stdout.setEncoding("utf8")
  child.stdout.on("data", (chunk: string) => {
    record(`stdout ${chunk.length} chars`)
    buffered += chunk
    for (let end = buffered.indexOf("\n"); end >= 0; end = buffered.indexOf("\n")) {
      const line = buffered.slice(0, end)
      buffered = buffered.slice(end + 1)
      try {
        const message = JSON.parse(line) as Message
        if (typeof message.id === "number" && pending.has(message.id))
          pending.get(message.id)!(message)
        else record(`unmatched message id ${JSON.stringify(message.id)}`)
      } catch {
        record(`non-JSON stdout: ${line.slice(0, 300)}`)
      }
    }
  })
  child.stdin.on("error", (error) =>
    fail(new Error(`Codex's app-server stdin failed: ${error.message}`)),
  )
  const send = (message: object) => child.stdin.write(`${JSON.stringify(message)}\n`)
  const request = (method: string, params: object): Promise<unknown> =>
    new Promise((resolve, reject) => {
      if (gone) {
        reject(gone)
        return
      }
      const id = next++
      // Told with what the machine held then, read while the app-server still runs; an
      // answer that comes meanwhile shows among the events, as an unmatched id.
      const timer = setTimeout(() => {
        pending.delete(id)
        const message = `Codex's app-server didn't answer ${method} in ${timeoutMs} ms`
        void look(env, child.pid, began).then(
          (seen) => reject(diagnostic(message, seen)),
          () => reject(diagnostic(message)),
        )
      }, timeoutMs)
      pending.set(id, (message) => {
        clearTimeout(timer)
        pending.delete(id)
        if (message instanceof Error) reject(message)
        else if (message.error !== undefined)
          reject(new Error(`${method} failed: ${JSON.stringify(message.error)}`))
        else resolve(message.result)
      })
      record(`request ${id} ${method}`)
      send({ jsonrpc: "2.0", id, method, params })
    })
  return {
    start: async () => {
      await request("initialize", { clientInfo: { name: "novadeck-e2e", version: "1" } })
      send({ jsonrpc: "2.0", method: "initialized" })
    },
    request,
    // On Windows with the codex cmd started, which ending cmd alone leaves running.
    // Settles once the tree is killed, as a start again must not meet its sqlite files held.
    close: async (): Promise<void> => {
      if (process.platform === "win32" && child.pid !== undefined)
        await promisify(execFile)("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
          windowsHide: true,
        }).catch(() => undefined)
      else child.kill()
    },
  }
}

type Listed = {
  readonly data?: readonly {
    readonly hooks?: readonly {
      readonly key: string
      readonly pluginId?: string | null
      readonly currentHash: string
      readonly trustStatus: string
    }[]
  }[]
}

/**
 * Trusts its hooks in the project, Novadeck's and any a seed registered, as a person does in
 * Codex's "Hooks need review" screen, through the same app-server calls that screen makes:
 * `hooks/list` for each hook's current hash, then `config/batchWrite` recording it as
 * trusted. Codex runs a plugin's hooks only once trusted, and Novadeck counts its prompt only
 * then, asking the same `hooks/list`. Run once Novadeck's plugin is connected, as the hashes
 * are of the hooks it installed. With `hooks` false the hooks wait for review, as a person
 * who never trusted them leaves them. Nothing here approves Novadeck's MCP tools: Novadeck's
 * shim does, as for anyone's session in its shells.
 */
const trustHooks = async (
  sandbox: Sandbox,
  options: { readonly hooks?: boolean } = {},
): Promise<void> => {
  // An app-server that never answers `initialize` (not one that is slow: `answerMs` waits
  // that out) is started afresh once, the files its first start made kept in CODEX_HOME;
  // a Windows runner's cold start was seen to outlast even 60 s (2026-11-08, #763).
  try {
    await trustHooksOnce(sandbox, options)
  } catch (error) {
    if (!String(error).includes("didn't answer initialize")) throw error
    await trustHooksOnce(sandbox, options)
  }
}

const trustHooksOnce = async (
  sandbox: Sandbox,
  { hooks = true }: { readonly hooks?: boolean } = {},
): Promise<void> => {
  const server = appServer(sandbox.env)
  try {
    await server.start()
    const list = () => server.request("hooks/list", { cwds: [sandbox.project] })
    const listed = (await list()) as Listed
    // Novadeck's, and any a seed registered.
    const all = (listed.data ?? []).flatMap((entry) => entry.hooks ?? [])
    if (!all.some((hook) => hook.pluginId === "novadeck@novadeck"))
      throw new Error("Codex lists none of Novadeck's hooks")
    if (hooks)
      await server.request("config/batchWrite", {
        edits: [
          {
            keyPath: "hooks.state",
            value: Object.fromEntries(
              all.map((hook) => [hook.key, { trusted_hash: hook.currentHash }]),
            ),
            mergeStrategy: "upsert",
          },
        ],
      })
    const after = await list()
    if (trustedIn(after) !== hooks)
      throw new Error(
        `Codex ${hooks ? "still doesn't trust" : "trusts"} Novadeck's hooks: ${JSON.stringify(after)}`,
      )
  } finally {
    await server.close()
  }
}
