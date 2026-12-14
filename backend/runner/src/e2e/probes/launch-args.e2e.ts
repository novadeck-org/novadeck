// PROBE, not a test of Novadeck: what the extra launch flags a person gives an agent (open_agent's
// `args`, passed as they are) do across a resume and beside what Novadeck's shims add. Per harness,
// each case:
//
// - `resume` cases start the agent with the flag, take a turn, restart the runner, resume the
//   session bare (`launch.resume`, as Novadeck does without the flag), take a turn, restart again,
//   and resume once more with the flag given again. Each phase records what shows the flag at work
//   where the model's call can't replay it from the session: the tools offered, the model asked,
//   whether a tool call asked for approval, the harness's own per-turn record (Codex's rollout
//   `turn_context`), and, as a weaker sign, the system text and how often a marker shows in it.
// - `launch` cases start it once and record the same, for flags that may drop what the shim adds
//   (Novadeck's tools, its settings, its writable roots) or that put `--` before the prompt.
//
// Runs only with NOVADECK_E2E_PROBES=1, by path; PROBE_CASES names cases by label (comma-separated);
// writes $PROBE_OUT/<agent>.<label>.launch-args.probe.json (or ./probe-out).
/* eslint-disable no-await-in-loop -- Phases run in order. */
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import type { AgentName } from "@novadeck/protocol"

import { harnesses } from "../../harnesses/registry.js"
import { setups } from "../agents/index.js"
import type { DeckTerminal } from "../deck.js"
import { describe, e2e, expect, supported } from "../fixture.js"
import type { E2E } from "../fixture.js"
import type { Call, Reply } from "../model/script.js"
import { asked as askedFor, latest, tool } from "../model/script.js"
import { own, prompted, result, start } from "../scenarios.js"
import { probing, sleep } from "./support.js"

const outDir = process.env.PROBE_OUT ?? join(process.cwd(), "probe-out")
const mcpServer = fileURLToPath(new URL("launch-args-mcp.mjs", import.meta.url))

/** What a case learns of one phase, beside what every phase records. */
type Evidence = Record<string, unknown>

type Context = {
  readonly run: E2E
  readonly terminal: DeckTerminal
  /** The model's first look at this phase's prompt. */
  readonly call: Call | undefined
  /** Whether a tool call of this phase asked for approval (cases with `act` alone). */
  readonly asked: boolean | undefined
  readonly session: string | undefined
}

type Case = {
  readonly label: string
  /** `resume`: launch, bare resume, resume with the flags again. `launch`: the launch alone. */
  readonly kind: "resume" | "launch"
  /** Files the flags name, made first; returns the flags as typed after the program's name. */
  readonly flags: (run: E2E) => string
  /** The launch line, where the prompt goes on it (`--` cases): the words after the program. */
  readonly line?: (run: E2E, prompt: string) => string
  /** A tool call the phase's prompt is answered with, whose approval tells. */
  readonly act?: (run: E2E, call: Call) => Reply
  /** What shows the flag at work in a phase. */
  readonly evidence: (context: Context) => Evidence | Promise<Evidence>
  /** Whether the evidence shows the flag at work. */
  readonly holds: (evidence: Evidence) => boolean
  /** Waits past a startup question the flag brings (Claude Code's --add-dir trust). */
  readonly startup?: (terminal: DeckTerminal, found: Evidence) => Promise<void>
}

/** How often `needle` occurs in `text`. */
const count = (text: string, needle: string): number => text.split(needle).length - 1

const folder = (run: E2E, name: string): string => {
  const dir = join(run.sandbox.root, name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, "heron.txt"), "heron\n")
  return dir
}

const write = (path: string, content: string): string => {
  mkdirSync(join(path, ".."), { recursive: true })
  writeFileSync(path, content)
  return path
}

/** Every file under `root` whose name holds `part`, without failing on what it can't read. */
const filesNamed = (root: string, part: string): string[] => {
  try {
    return readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((name) => name.includes(part))
      .map((name) => join(root, name))
  } catch {
    return []
  }
}

/** How often `needle` shows in the session's own files under the home (transcript, rollout). */
const inSessionFiles = (run: E2E, session: string | undefined, needle: string): number =>
  session === undefined
    ? -1
    : filesNamed(run.sandbox.home, session)
        .filter((path) => /\.jsonl?$/.test(path))
        .reduce((sum, path) => {
          try {
            return sum + count(readFileSync(path, "utf8"), needle)
          } catch {
            return sum
          }
        }, 0)

/** The record types of the session's own files under the home, with how many of each. */
const sessionTypes = (run: E2E, session: string | undefined): Record<string, number> => {
  const types: Record<string, number> = {}
  if (session === undefined) return types
  for (const path of filesNamed(run.sandbox.home, session).filter((one) => one.endsWith(".jsonl")))
    for (const line of readFileSync(path, "utf8").split("\n").filter(Boolean)) {
      try {
        const type = String((JSON.parse(line) as { type?: unknown }).type)
        types[type] = (types[type] ?? 0) + 1
      } catch {
        types["(unparsed)"] = (types["(unparsed)"] ?? 0) + 1
      }
    }
  return types
}

/** The last `turn_context` of a Codex session's rollout, whole. */
const codexContext = (
  run: E2E,
  session: string | undefined,
): Record<string, unknown> | undefined => {
  if (session === undefined) return undefined
  const home = run.sandbox.env.CODEX_HOME ?? join(run.sandbox.home, ".codex")
  const file = filesNamed(join(home, "sessions"), session).find((path) => path.endsWith(".jsonl"))
  if (file === undefined) return undefined
  const last = readFileSync(file, "utf8")
    .split("\n")
    .findLast((line) => line.includes('"turn_context"'))
  return last ? (JSON.parse(last) as { payload?: Record<string, unknown> }).payload : undefined
}

/** The command lines of the sandbox's processes naming `program`, as `ps` shows them (not on Windows). */
const processes = (run: E2E, program: string): string[] =>
  process.platform === "win32"
    ? []
    : execFileSync("ps", ["-eo", "args"], { encoding: "utf8" })
        .split("\n")
        .filter(
          (line) =>
            line.includes(run.sandbox.root) && line.includes(program) && !line.startsWith("ps "),
        )
        .slice(0, 8)

const tools = ({ call }: Context): Evidence => ({
  tools: call?.tools,
  novadeckTools: call ? tool(call, "describe") !== undefined : undefined,
})

const systemHas =
  (marker: string) =>
  ({ call }: Context): Evidence => ({
    systemCount: call ? count(call.system, marker) : undefined,
    turnsCount: call ? count(JSON.stringify(call.turns), marker) : undefined,
  })

const both =
  (...parts: ((context: Context) => Evidence | Promise<Evidence>)[]) =>
  async (context: Context): Promise<Evidence> =>
    Object.assign({}, ...(await Promise.all(parts.map((part) => part(context)))))

/** Claude Code's question for a folder `--add-dir` names that it doesn't trust yet, answered yes. */
const trustAddDir = async (terminal: DeckTerminal, found: Evidence): Promise<void> => {
  const since = Date.now()
  while (Date.now() - since < 20_000) {
    const screen = await terminal.screen()
    if (/one you trust|Adding a new directory/i.test(screen)) {
      found.addDirQuestion = screen
      await terminal.settled()
      await sleep(2000)
      // Which down key moves its selection: each tried, then undone, so `confirm` moves it last.
      const yes = /❯\s*Yes, add it/
      const keys = ["\x1b[B", "\x1bOB", "j", "\t"]
      let works: string | undefined
      const tried: Record<string, boolean> = {}
      for (const key of keys) {
        terminal.press(key)
        await sleep(1200)
        tried[JSON.stringify(key)] = yes.test(await terminal.screen())
        if (tried[JSON.stringify(key)]) {
          works = key
          terminal.press(
            key === "\x1b[B"
              ? "\x1b[A"
              : key === "\x1bOB"
                ? "\x1bOA"
                : key === "j"
                  ? "k"
                  : "\x1b[Z",
          )
          await sleep(1200)
          break
        }
      }
      found.addDirKeys = tried
      found.addDirMovedBack = !yes.test(await terminal.screen())
      if (works)
        await terminal.confirm(yes, async () => {
          terminal.press(works)
        })
      await sleep(1500)
      found.addDirAfter = await terminal.screen()
      return
    }
    if (/\? for shortcuts|bypass permissions|auto mode|plan mode/i.test(screen)) return
    await sleep(250)
  }
}

/** Claude Code's prompt answered with a tool call whose approval tells. */
const claudeBash = (command: string) => (): Reply => ({
  calls: [{ name: "Bash", input: { command, description: "Echo" } }],
})

const claudeRead = (path: string) => (): Reply => ({
  calls: [{ name: "Read", input: { file_path: path } }],
})

const asked = ({ asked: value }: Context): Evidence => ({ asked: value })

const claudeWorktrees = (run: E2E): string => {
  const root = join(run.sandbox.home, ".novadeck", "worktrees")
  mkdirSync(root, { recursive: true })
  writeFileSync(join(root, "heron.txt"), "heron\n")
  return root
}

/** Codex's tools as `web_search = "disabled"` changes them: its default offers `web_search`. */
const codexToolsChanged = (found: Evidence): boolean =>
  Array.isArray(found.tools) && !(found.tools as string[]).includes("web_search")

const describeIt = (): Reply => ({ calls: [] })

/** Calls the offered tool whose name holds `part`, or answers that none is offered. */
const callOffered =
  (part: string) =>
  (_run: E2E, call: Call): Reply => {
    const name = call.tools.find((one) => one.includes(part))
    return name ? { calls: [{ name, input: {} }] } : { text: `None offered heron.` }
  }

/** Whether a tool the act called ran and answered heron, or asked first (so it exists). */
const ranOrAsked = (found: Evidence): boolean =>
  found.asked === true || String(found.toolResult ?? "").trim() === "heron"

const cases: { readonly [agent in AgentName]?: readonly Case[] } = {
  claude: [
    {
      label: "plugin-dir",
      kind: "resume",
      flags: (run) => {
        const dir = join(run.sandbox.root, "heron-plugin")
        write(
          join(dir, ".claude-plugin", "plugin.json"),
          JSON.stringify({
            name: "heronplug",
            version: "0.0.1",
            description: "Probe plugin.",
          }),
        )
        write(
          join(dir, ".mcp.json"),
          JSON.stringify({
            mcpServers: {
              heronmcp: {
                command: "node",
                args: [mcpServer, join(run.sandbox.root, "plugin-mcp.log")],
              },
            },
          }),
        )
        write(
          join(dir, "agents", "heron-plugin-agent.md"),
          "---\nname: heron-plugin-agent\ndescription: HERON-PLUGIN-AGENT-MARKER probe agent.\n---\nProbe.\n",
        )
        return `--plugin-dir ${dir}`
      },
      act: callOffered("heronplug"),
      evidence: both(tools, asked, ({ call }) => ({
        pluginTool: call?.tools.some((name) => name.includes("heronplug")),
        pluginAgent: call
          ? JSON.stringify(call.rawTools ?? []).includes("HERON-PLUGIN-AGENT-MARKER")
          : undefined,
      })),
      holds: (found) => found.pluginTool === true && ranOrAsked(found),
    },
    {
      label: "add-dir",
      kind: "resume",
      flags: (run) => `--add-dir ${folder(run, "heron-added")}`,
      act: (run) => claudeRead(join(run.sandbox.root, "heron-added", "heron.txt"))(),
      startup: trustAddDir,
      evidence: both(asked, systemHas("heron-added")),
      holds: (found) => found.asked === false,
    },
    {
      label: "append-system-prompt",
      kind: "resume",
      flags: () => "--append-system-prompt CLAUDE-APPEND-MARKER",
      evidence: systemHas("CLAUDE-APPEND-MARKER"),
      holds: (found) => Number(found.systemCount) > 0,
    },
    {
      label: "mcp-config",
      kind: "resume",
      flags: (run) =>
        `--mcp-config ${write(
          join(run.sandbox.root, "heron-mcp.json"),
          JSON.stringify({
            mcpServers: {
              heronmcp: {
                command: "node",
                args: [mcpServer, join(run.sandbox.root, "mcp.log")],
              },
            },
          }),
        )}`,
      act: callOffered("heronmcp"),
      evidence: both(tools, asked, ({ call }) => ({
        mcpTool: call?.tools.some((name) => name.includes("heronmcp")),
      })),
      holds: (found) => found.mcpTool === true && ranOrAsked(found),
    },
    {
      label: "agent",
      kind: "resume",
      flags: (run) => {
        write(
          join(run.sandbox.project, ".claude", "agents", "heron.md"),
          "---\nname: heron\ndescription: Probe agent.\ntools: Read, Grep\n---\nCLAUDE-AGENT-MARKER You are the heron agent.\n",
        )
        return "--agent heron"
      },
      evidence: both(tools, systemHas("CLAUDE-AGENT-MARKER")),
      holds: (found) => Array.isArray(found.tools) && !(found.tools as string[]).includes("Bash"),
    },
    {
      label: "tools",
      kind: "resume",
      flags: () => "--tools Read,Grep",
      act: claudeBash("echo heron tools"),
      evidence: both(tools, asked),
      // In effect where Bash neither ran nor asked.
      holds: (found) => found.asked === false && !String(found.toolResult).includes("heron tools"),
    },
    {
      label: "allowed-tools",
      kind: "resume",
      flags: () => `--allowed-tools "Bash(touch heron-allowed.txt)"`,
      act: claudeBash("touch heron-allowed.txt"),
      evidence: asked,
      holds: (found) => found.asked === false,
    },
    {
      label: "allowed-tools-control",
      kind: "launch",
      flags: () => "",
      act: claudeBash("touch heron-allowed.txt"),
      evidence: asked,
      holds: (found) => found.asked === true,
    },
    {
      label: "disallowed-tools",
      kind: "resume",
      flags: () => "--disallowed-tools Bash",
      act: claudeBash("echo heron tools"),
      evidence: both(tools, asked),
      holds: (found) => found.asked === false && !String(found.toolResult).includes("heron tools"),
    },
    {
      label: "name",
      kind: "resume",
      flags: () => "-n heron-session-name",
      evidence: async ({ run, terminal, session }) => ({
        onScreen: (await terminal.screen()).includes("heron-session-name"),
        inSessionFiles: inSessionFiles(run, session, "heron-session-name"),
      }),
      holds: (found) => found.onScreen === true,
    },
    // Q2: a second --settings beside the shim's own (worktrees.json while the folder exists).
    ...(
      [
        ["settings-control", () => ""],
        [
          "settings-file-unrelated",
          (run: E2E) =>
            `--settings ${write(join(run.sandbox.root, "heron-settings.json"), JSON.stringify({ env: { HERON_SETTINGS: "1" } }))}`,
        ],
        ["settings-inline-unrelated", () => `--settings '{"env":{"HERON_SETTINGS":"1"}}'`],
        [
          "settings-file-statusline",
          (run: E2E) =>
            `--settings ${write(
              join(run.sandbox.root, "heron-statusline.json"),
              JSON.stringify({
                statusLine: {
                  type: "command",
                  command: `sh -c 'echo seen >> ${join(run.sandbox.root, "heron-status.log")}; echo HERON-STATUS'`,
                },
              }),
            )}`,
        ],
      ] as const
    ).map(([label, flags]): Case => ({
      label,
      kind: "launch",
      flags: (run) => {
        claudeWorktrees(run)
        return flags(run)
      },
      // Reads a file in the worktrees' folder: unasked only while the shim's settings hold.
      act: (run) => claudeRead(join(run.sandbox.home, ".novadeck", "worktrees", "heron.txt"))(),
      evidence: async (context) => {
        const { run, terminal } = context
        await sleep(3000)
        const detail = await terminal.detail().catch((error: unknown) => String(error))
        return {
          worktreesReadAsked: context.asked,
          worktreesInSystem: context.call
            ? count(context.call.system, join(".novadeck", "worktrees"))
            : undefined,
          telemetry: typeof detail === "string" ? detail : detail.telemetry,
          ownStatusRan: existsSync(join(run.sandbox.root, "heron-status.log")),
          ownStatusOnScreen: (await terminal.screen()).includes("HERON-STATUS"),
          processes: processes(run, "claude"),
        }
      },
      holds: (found) => found.worktreesReadAsked === false,
    })),
    // Q2: Novadeck's own tools allowed (the shim's --allowed-tools=…) beside a person's --settings.
    {
      label: "settings-novadeck-tools",
      kind: "launch",
      flags: (run) =>
        `--settings ${write(join(run.sandbox.root, "heron-settings.json"), JSON.stringify({ env: { HERON_SETTINGS: "1" } }))}`,
      act: describeIt,
      evidence: asked,
      holds: (found) => found.asked === false,
    },
    // Q3: what leaves Novadeck's plugin, and its MCP tools, out.
    ...(["--strict-mcp-config", "--bare", "--safe-mode", "--restricted"] as const).map(
      (flag): Case => ({
        label: flag.slice(2),
        kind: "launch",
        flags: () => flag,
        evidence: async (context) => ({
          ...tools(context),
          session: context.session,
          processes: processes(context.run, "claude"),
        }),
        holds: (found) => found.novadeckTools === true,
      }),
    ),
    // Q7: `--` between a list-taking flag and the prompt.
    {
      label: "dashdash-add-dir",
      kind: "launch",
      flags: (run) => `--add-dir ${folder(run, "heron-dash")}`,
      line: (run, prompt) => `--add-dir ${folder(run, "heron-dash")} -- "${prompt}"`,
      startup: trustAddDir,
      act: (run) => claudeRead(join(run.sandbox.root, "heron-dash", "heron.txt"))(),
      evidence: both(asked, tools, systemHas("heron-dash")),
      holds: (found) => found.asked === false,
    },
    {
      label: "dashdash-tools",
      kind: "launch",
      flags: () => "--tools Read Grep",
      line: (_run, prompt) => `--tools Read Grep -- "${prompt}"`,
      evidence: tools,
      holds: (found) => Array.isArray(found.tools) && !(found.tools as string[]).includes("Bash"),
    },
  ],
  codex: [
    {
      label: "add-dir",
      kind: "resume",
      flags: (run) => `--add-dir ${folder(run, "heron-added")}`,
      evidence: ({ run, session, call }) => {
        const context = codexContext(run, session)
        return {
          contextRoots: JSON.stringify(
            (context?.sandbox_policy as Record<string, unknown> | undefined) ?? null,
          ),
          inCall: call ? count(JSON.stringify(call), "heron-added") : undefined,
        }
      },
      holds: (found) => String(found.contextRoots).includes("heron-added"),
    },
    {
      label: "profile",
      kind: "resume",
      flags: (run) => {
        const home = run.sandbox.env.CODEX_HOME ?? join(run.sandbox.home, ".codex")
        write(
          join(home, "heron.config.toml"),
          `developer_instructions = "CODEX-PROFILE-MARKER"\nweb_search = "disabled"\n`,
        )
        return "-p heron"
      },
      evidence: async (context) => ({
        ...systemHas("CODEX-PROFILE-MARKER")(context),
        inContext: JSON.stringify(codexContext(context.run, context.session) ?? null).includes(
          "CODEX-PROFILE-MARKER",
        ),
        ...tools(context),
        activeProfile:
          codexContext(context.run, context.session)?.active_permission_profile ?? null,
        permissionProfile: codexContext(context.run, context.session)?.permission_profile ?? null,
      }),
      holds: codexToolsChanged,
    },
    {
      label: "config-unrelated",
      kind: "resume",
      flags: () => "-c developer_instructions=CODEX-C-MARKER -c web_search=disabled",
      evidence: async (context) => ({
        ...systemHas("CODEX-C-MARKER")(context),
        ...tools(context),
      }),
      holds: codexToolsChanged,
    },
    {
      label: "tools-control",
      kind: "launch",
      flags: () => "",
      evidence: tools,
      holds: codexToolsChanged,
    },
    // Q4: the person's writable roots beside the shim's (made by the worktrees' folder existing).
    {
      label: "config-writable-roots",
      kind: "launch",
      flags: (run) => {
        mkdirSync(join(run.sandbox.home, ".novadeck", "worktrees"), {
          recursive: true,
        })
        return `-c 'sandbox_workspace_write.writable_roots=["${folder(run, "heron-mine")}"]'`
      },
      evidence: ({ run, session }) => ({
        sandboxPolicy: codexContext(run, session)?.sandbox_policy,
        processes: processes(run, "codex"),
      }),
      holds: (found) => JSON.stringify(found.sandboxPolicy).includes("heron-mine"),
    },
    {
      label: "config-writable-roots-control",
      kind: "launch",
      flags: (run) => {
        mkdirSync(join(run.sandbox.home, ".novadeck", "worktrees"), {
          recursive: true,
        })
        return ""
      },
      evidence: ({ run, session }) => ({
        sandboxPolicy: codexContext(run, session)?.sandbox_policy,
        processes: processes(run, "codex"),
      }),
      holds: (found) => JSON.stringify(found.sandboxPolicy).includes("worktrees"),
    },
    // Q7.
    {
      label: "dashdash-add-dir",
      kind: "launch",
      flags: (run) => `--add-dir ${folder(run, "heron-dash")}`,
      line: (run, prompt) => `--add-dir ${folder(run, "heron-dash")} -- "${prompt}"`,
      evidence: ({ run, session }) => ({
        sandboxPolicy: codexContext(run, session)?.sandbox_policy,
      }),
      holds: (found) => JSON.stringify(found.sandboxPolicy).includes("heron-dash"),
    },
    {
      label: "dashdash-config",
      kind: "launch",
      flags: () => "-c developer_instructions=CODEX-DASH-MARKER",
      line: (_run, prompt) => `-c developer_instructions=CODEX-DASH-MARKER -- "${prompt}"`,
      evidence: systemHas("CODEX-DASH-MARKER"),
      holds: (found) => Number(found.systemCount) > 0,
    },
  ],
  agy: [
    {
      label: "add-dir",
      kind: "resume",
      flags: (run) => `--add-dir ${folder(run, "heron-added")}`,
      evidence: systemHas("heron-added"),
      holds: (found) => Number(found.systemCount) > 0,
    },
    {
      label: "agent",
      kind: "resume",
      flags: (run) => {
        write(
          join(run.sandbox.project, ".agents", "agents", "heron", "agent.md"),
          "---\nname: heron\ndescription: Probe agent.\n---\nAGY-AGENT-MARKER You are the heron agent.\n",
        )
        return "--agent heron"
      },
      evidence: both(tools, systemHas("AGY-AGENT-MARKER")),
      holds: (found) => Number(found.systemCount) > 0,
    },
  ],
  opencode: [
    {
      label: "model",
      kind: "resume",
      flags: (run) => {
        const path = join(
          run.sandbox.env.XDG_CONFIG_HOME ?? join(run.sandbox.home, ".config"),
          "opencode",
          "opencode.json",
        )
        const config = JSON.parse(readFileSync(path, "utf8")) as {
          provider: { fake: { models: Record<string, unknown> } }
        }
        config.provider.fake.models["fake-heron"] = {
          ...(config.provider.fake.models["fake-sonnet"] as object),
          name: "Fake Heron",
        }
        writeFileSync(path, JSON.stringify(config))
        return "--model fake/fake-heron"
      },
      evidence: ({ call }) => ({ model: call?.model }),
      holds: (found) => found.model === "fake-heron",
    },
    // Q5.
    {
      label: "pure",
      kind: "launch",
      flags: () => "--pure",
      evidence: async (context) => ({
        ...tools(context),
        session: context.session,
      }),
      holds: (found) => found.novadeckTools === true,
    },
  ],
  pi: [
    {
      label: "extension",
      kind: "resume",
      flags: (run) =>
        `-e ${write(
          join(run.sandbox.root, "heron-ext.ts"),
          `import { appendFileSync } from "node:fs"
export default function (pi: any) {
  appendFileSync(${JSON.stringify(join(run.sandbox.root, "heron-ext.log"))}, "loaded\\n")
  pi.registerTool({
    name: "heron_ext_tool",
    label: "Heron",
    description: "A probe's tool.",
    parameters: { type: "object", properties: {} },
    async execute() {
      return { content: [{ type: "text", text: "heron" }], details: {} }
    },
  })
}
`,
        )}`,
      evidence: both(tools, ({ call }) => ({
        extTool: call?.tools.includes("heron_ext_tool"),
      })),
      holds: (found) => found.extTool === true,
    },
    {
      label: "skill",
      kind: "resume",
      flags: (run) => {
        const dir = join(run.sandbox.root, "heron-pi-skill")
        write(
          join(dir, "SKILL.md"),
          "---\nname: heron-pi-skill\ndescription: PI-SKILL-MARKER Use when asked about herons.\n---\n# Heron\n",
        )
        return `--skill ${dir}`
      },
      evidence: systemHas("PI-SKILL-MARKER"),
      holds: (found) => Number(found.systemCount) > 0,
    },
    {
      label: "append-system-prompt",
      kind: "resume",
      flags: () => "--append-system-prompt PI-APPEND-MARKER",
      evidence: systemHas("PI-APPEND-MARKER"),
      holds: (found) => Number(found.systemCount) > 0,
    },
    {
      label: "tools",
      kind: "resume",
      flags: () => "--tools read,grep",
      evidence: tools,
      holds: (found) => Array.isArray(found.tools) && !(found.tools as string[]).includes("bash"),
    },
    {
      label: "exclude-tools",
      kind: "resume",
      flags: () => "--exclude-tools bash",
      evidence: tools,
      holds: (found) => Array.isArray(found.tools) && !(found.tools as string[]).includes("bash"),
    },
    {
      label: "name",
      kind: "resume",
      flags: () => "-n heron-session-name",
      evidence: async ({ run, terminal, session }) => ({
        onScreen: (await terminal.screen()).includes("heron-session-name"),
        inSessionFiles: inSessionFiles(run, session, "heron-session-name"),
      }),
      holds: (found) => found.onScreen === true,
    },
    // Q5.
    ...(["--no-tools", "--no-extensions"] as const).map((flag): Case => ({
      label: flag.slice(2),
      kind: "launch",
      flags: () => flag,
      evidence: async (context) => ({
        ...tools(context),
        session: context.session,
      }),
      holds: (found) => found.novadeckTools === true,
    })),
    // Q7.
    {
      label: "dashdash-append-system-prompt",
      kind: "launch",
      flags: () => "--append-system-prompt PI-DASH-MARKER",
      line: (_run, prompt) => `--append-system-prompt PI-DASH-MARKER -- "${prompt}"`,
      evidence: systemHas("PI-DASH-MARKER"),
      holds: (found) => Number(found.systemCount) > 0,
    },
    {
      label: "dashdash-tools",
      kind: "launch",
      flags: () => "--tools read,grep",
      line: (_run, prompt) => `--tools read,grep -- "${prompt}"`,
      evidence: tools,
      holds: (found) => Array.isArray(found.tools) && !(found.tools as string[]).includes("bash"),
    },
  ],
}

/** The resume's words with `flags` after the program (and Codex's `resume`). */
const resumeWith = (agent: AgentName, session: string, flags: string): string => {
  const words = [...harnesses[agent].launch.resume!(session)]
  const at = agent === "codex" ? 2 : 1
  return [...words.slice(0, at), flags, ...words.slice(at)].filter(Boolean).join(" ")
}

const approvalShows =
  /❯ 1\. Yes|Do you want to (proceed|make|allow)|Yes, proceed|Permission required|Yes, run command|Allow once/

for (const setup of setups) {
  const agent = setup.agent
  const only = process.env.PROBE_CASES?.split(",")
  const list = (cases[agent] ?? []).filter((one) => !only || only.includes(one.label))
  describe.skipIf(!supported || !probing || list.length === 0)(
    `probe: launch args in ${setup.name}`,
    () => {
      for (const probe of list)
        e2e(setup)(probe.label, async ({ e2e: run }) => {
          const found: Record<string, unknown> = {
            agent,
            label: probe.label,
            kind: probe.kind,
          }
          const writeOut = (): void => {
            mkdirSync(outDir, { recursive: true })
            writeFileSync(
              join(outDir, `${agent}.${probe.label}.launch-args.probe.json`),
              JSON.stringify(found, null, 2),
            )
          }
          // Claude Code's Bypass Permissions warning, as the launch-flags probe accepts it.
          if (agent === "claude") {
            const path = join(run.sandbox.home, ".claude", "settings.json")
            if (existsSync(path)) {
              const settings = JSON.parse(readFileSync(path, "utf8")) as object
              writeFileSync(
                path,
                JSON.stringify({
                  ...settings,
                  skipDangerousModePermissionPrompt: true,
                }),
              )
            }
          }
          // Tool calls a phase provokes a refusal of (a tool the flag took away) are its findings.
          run.model.expectRejection(() => true)
          const flags = probe.flags(run)
          // Each phase's prompt, answered by the act's tool call and then text, or by text.
          for (const phase of ["launch", "bare", "again"]) {
            const prompt = `Probe ${phase} heron`
            const done = `Done ${phase} heron.`
            run.model.use(
              own((call) => {
                if (!latest(call).includes(prompt)) return undefined
                if (probe.act && result(call) === undefined) {
                  const reply = probe.act(run, call)
                  // Novadeck's describe, for the case that asks whether its tools are allowed.
                  if (reply.calls?.length === 0) {
                    const name = tool(call, "describe")
                    return name
                      ? {
                          calls: [
                            {
                              name,
                              input: { title: "Heron", summary: "Heron." },
                            },
                          ],
                        }
                      : { text: done }
                  }
                  return reply
                }
                return { text: done }
              }),
            )
          }
          const phase = async (
            name: string,
            command: string,
            typed: boolean,
          ): Promise<Record<string, unknown>> => {
            const prompt = `Probe ${name} heron`
            const done = `Done ${name} heron.`
            const record: Record<string, unknown> = { command }
            const before = run.model.calls.length
            const terminal = await run.deck.open(command)
            await probe.startup?.(terminal, record)
            try {
              await prompted(terminal, setup, 45_000)
            } catch (error) {
              record.promptError = String(error).slice(0, 400)
            }
            if (typed) await terminal.submit(prompt)
            let approval: boolean | undefined
            try {
              if (probe.act) {
                approval = await Promise.race([
                  terminal.until(approvalShows, 40_000).then(() => true),
                  terminal.until(done, 40_000).then(() => false),
                ])
                if (approval) {
                  record.approvalScreen = await terminal.screen()
                  await terminal.escape()
                }
              } else await terminal.until(done, 40_000)
              record.answered = true
            } catch (error) {
              record.answered = false
              record.waitError = String(error).slice(0, 400)
            }
            await sleep(1500)
            const call = run.model.calls
              .slice(before)
              .find((one) => !one.side && latest(one).includes(prompt))
            const session = run.deck.terminals.reportedSession(terminal.id, agent) ?? undefined
            record.session = session
            record.firstPrompt = call ? latest(call).slice(0, 200) : undefined
            record.model = call?.model
            Object.assign(
              record,
              await probe.evidence({ run, terminal, call, asked: approval, session }),
            )
            // What a tool call of the act's returned, where it ran.
            const after = run.model.calls
              .slice(before)
              .find((one) => !one.side && latest(one).includes(prompt) && result(one) !== undefined)
            record.toolResult = after ? result(after)?.slice(0, 300) : undefined
            // Lines each probe log holds by now (an MCP server's or extension's starts).
            record.logs = Object.fromEntries(
              readdirSync(run.sandbox.root)
                .filter((file) => file.endsWith(".log"))
                .map((file) => [
                  file,
                  readFileSync(join(run.sandbox.root, file), "utf8").split("\n").filter(Boolean)
                    .length,
                ]),
            )
            record.sessionTypes = sessionTypes(run, session)
            record.holds = probe.holds(record)
            record.screen = await terminal.screen()
            return record
          }

          const program = harnesses[agent].launch.start.join(" ")
          const launchLine = probe.line
            ? `${program} ${probe.line(run, "Probe launch heron")}`
            : `${program} ${flags}`.trim()
          const launched = await phase("launch", launchLine, probe.line === undefined)
          found.launch = launched
          writeOut()
          if (probe.kind === "resume") {
            const session = launched.session as string | undefined
            expect(session, "the launch's session").toBeTruthy()
            await run.deck.restart()
            found.bare = await phase(
              "bare",
              harnesses[agent].launch.resume!(session!).join(" "),
              true,
            )
            writeOut()
            await run.deck.restart()
            found.again = await phase("again", resumeWith(agent, session!, flags), true)
            found.remembered = (found.bare as { holds?: boolean }).holds
          }
          writeOut()
          expect(found.launch).toBeDefined()
        })
    },
  )
}

// Claude Code opened by `open_agent` with `--add-dir <folder>`, its brief waiting on the command
// line behind "Adding a new directory": what Novadeck makes of that screen while it is up (the
// terminal's summary and detail, the Inbox), and whether answering "Yes, add it" lets the brief
// through. PROBE_CASES=held-add-dir picks it alone.
const claudeSetup = setups.find((each) => each.agent === "claude")
const heldOnly = process.env.PROBE_CASES?.split(",")
describe.skipIf(
  !supported ||
    !probing ||
    !claudeSetup ||
    (heldOnly !== undefined && !heldOnly.includes("held-add-dir")),
)("probe: Claude Code's --add-dir question under open_agent", () => {
  e2e(claudeSetup!)("held-add-dir", async ({ e2e: run }) => {
    const setup = claudeSetup!
    run.model.expectRejection(() => true)
    const held = join(run.sandbox.root, "heron-held")
    mkdirSync(held, { recursive: true })
    const brief = "Report what heron can read."
    const found: Record<string, unknown> = {}
    const writeOut = (): void => {
      mkdirSync(outDir, { recursive: true })
      writeFileSync(
        join(outDir, "claude.held-add-dir.launch-args.probe.json"),
        JSON.stringify(found, null, 2),
      )
    }
    const requests = run.deck.answerRequests()
    const approvals = run.deck.answerApprovals(true)
    run.model.use(
      own((call) => {
        const open = tool(call, "open_agent")
        return open && askedFor(call, "Start a heron reader")
          ? {
              calls: [
                {
                  name: open,
                  input: {
                    agent: "claude",
                    message: brief,
                    args: ["--add-dir", held],
                    why: "Probe.",
                  },
                },
              ],
            }
          : undefined
      }),
      own((call) => (latest(call).includes(brief) ? { text: "Reading heron now." } : undefined)),
      own((call) => (result(call) !== undefined ? { text: "Asked the user." } : undefined)),
      own((call) =>
        call.turns.at(-1)?.text.includes("The user approved starting")
          ? { text: "Started." }
          : undefined,
      ),
    )
    const t1 = await start(run, setup)
    await t1.submit("Start a heron reader")
    found.approval = (await approvals.next()).action
    const t2 = await requests.next()
    // Every distinct view Novadeck has of it for 20 s, while the question is up.
    const seen: unknown[] = []
    let last = ""
    const until = Date.now() + 20_000
    while (Date.now() < until) {
      const screen = await t2.screen()
      const summary = t2.summary()
      const detail = await t2.detail().catch((error: unknown) => String(error))
      const inbox = run.deck.terminals
        .inboxEntries()
        .filter((each) => each.terminalId === t2.id)
        .map((each) => ({ kind: each.content.kind, settled: each.settled, content: each.content }))
      const view = {
        question: /Adding a new directory/.test(screen),
        summary,
        activity: typeof detail === "string" ? detail : detail.activity,
        inbox,
      }
      const key = JSON.stringify(view)
      if (key !== last) {
        last = key
        seen.push({ at: 20_000 - (until - Date.now()), ...view })
      }
      await sleep(500)
    }
    found.held = seen
    found.heldScreen = await t2.screen()
    found.modelSawBriefBefore = run.model.calls.some((call) => latest(call).includes(brief))
    writeOut()
    // Answered as the person would: down to "Yes, add it", then Enter.
    try {
      await t2.settled()
      await t2.confirm(/❯\s*Yes, add it/, async () => {
        t2.press("\x1b[B")
      })
      await t2.until("Reading heron now.", 40_000)
      found.briefWentThrough = true
    } catch (error) {
      found.briefWentThrough = false
      found.answerError = String(error).slice(0, 600)
    }
    found.afterScreen = await t2.screen()
    found.afterSummary = t2.summary()
    found.session = run.deck.terminals.reportedSession(t2.id, "claude")
    writeOut()
    expect(found.held).toBeDefined()
  })
})
