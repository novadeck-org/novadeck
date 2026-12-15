import { harnesses } from "../harnesses"

// What a backend knows of a terminal's foreground process, as the runner reports it:
// its name, and its command line where the platform tells.
export type ForegroundProcess = {
  readonly name: string
  readonly argv: readonly string[] | null
}

// Programs that wait for commands rather than doing work of their own.
const shells = new Set([
  "bash",
  "zsh",
  "fish",
  "sh",
  "dash",
  "ksh",
  "mksh",
  "tcsh",
  "csh",
  "ash",
  "pwsh",
  "powershell",
  "cmd",
  "nu",
  "elvish",
  "xonsh",
])

// Node CLIs whose foreground process is "node": the script it runs names the program,
// either the package's entry point or an installed launcher named after the program.
const nodeLaunchers: readonly { readonly script: string; readonly program: string }[] =
  harnesses.flatMap(({ id, nodeScript }) =>
    nodeScript === undefined ? [] : [{ script: nodeScript, program: id }],
  )
const nodePrograms = new Set(nodeLaunchers.map((launcher) => launcher.program))

// "/usr/bin/zsh", "-zsh" (a login shell) and "pwsh.exe" all name the program "zsh" or "pwsh".
const baseName = (path: string): string =>
  (path.split(/[\\/]/).at(-1) ?? path)
    .replace(/^-/, "")
    .replace(/\.exe$/i, "")
    .toLowerCase()

const launchedProgram = (script: string): string | undefined => {
  const path = script.replaceAll("\\", "/")
  const name = path.split("/").at(-1)!
  if (nodePrograms.has(name)) return name
  return nodeLaunchers.find((launcher) => path.endsWith(launcher.script))?.program
}

// The program a terminal runs, as the UI knows it: the process's normalized name, or for
// Node the known CLI it launched. Only argv[1], the script Node executes, counts; later
// arguments may mention another program without changing what runs.
export const programName = ({ name, argv }: ForegroundProcess): string => {
  const program = baseName(name)
  const script = argv?.[1]
  if ((program !== "node" && program !== "nodejs") || !script) return program
  return launchedProgram(script) ?? program
}

// The program a terminal runs, from what the runner reports: its foreground process, and
// the agent that reported a session since the shell's last prompt. The agent names the
// program where the process cannot: on Windows, which reports no process, and for a Node
// CLI whose command line the platform hides, as macOS does.
export const runningProgram = (process: ForegroundProcess | null, agent: string | null): string => {
  const program = process ? programName(process) : ""
  if (!agent) return program
  const hidden = (program === "node" || program === "nodejs") && !process?.argv
  return !program || hidden ? agent : program
}

// Takes a name from `programName`.
export const isShellProcess = (program: string): boolean => shells.has(program)

// The agents Novadeck hears from through their hooks, by program name.
const agentPrograms: ReadonlySet<string> = new Set(harnesses.map(({ id }) => id))

const agentProgramAliases: ReadonlyMap<string, string> = new Map([
  ["agent", "cursor"],
  ["cursor-agent", "cursor"],
])

// Takes a name from `programName`.
export const isAgentProgram = (program: string): boolean =>
  agentPrograms.has(program) || agentProgramAliases.has(program)

// A Node harness's package, as its script's path names it: "@anthropic-ai/claude-code" from
// "/@anthropic-ai/claude-code/cli.js". What `npx`, `pnpm dlx` and `bunx` are given to run.
const packageOf = (script: string): string =>
  script
    .split("/")
    .filter(Boolean)
    .slice(0, script.includes("/@") ? 2 : 1)
    .join("/")
const agentPackages: readonly string[] = harnesses.flatMap(({ nodeScript }) =>
  nodeScript === undefined ? [] : [packageOf(nodeScript)],
)

// Runners of packages, by the word that names them: the program (`npx`, `bunx`, `pnpx`), or the
// script a Node program runs (`npx-cli.js`, `pnpx`) or that takes a subcommand (`pnpm.cjs dlx`,
// `yarn.js dlx`, `npm-cli.js exec`, `bun x`).
const packageRunners: ReadonlySet<string> = new Set(["npx", "bunx", "pnpx", "npx-cli"])
const subcommandRunners: ReadonlySet<string> = new Set([
  "pnpm",
  "yarn",
  "yarnpkg",
  "npm-cli",
  "bun",
])
const runnerSubcommands: ReadonlySet<string> = new Set(["dlx", "exec", "x"])
const scriptRunners: ReadonlySet<string> = new Set(["node", "nodejs", "bun", "deno"])

const isAgentPackage = (word: string | undefined): boolean =>
  word !== undefined && agentPackages.some((name) => word === name || word.startsWith(`${name}@`))

const firstWord = (words: readonly (string | undefined)[]): string | undefined =>
  words.find((word) => word !== undefined && !word.startsWith("-"))

// Whether a command line runs an agent, by what it runs and nothing it only mentions: the script
// a Node program runs (`node …/@openai/codex/bin/codex.js`, as `programName` reads argv[1]), or
// the package right after a runner of packages (`npx @anthropic-ai/claude-code`, `pnpm dlx
// @openai/codex@latest`, `bunx …`, `bun x …`, `yarn dlx …`, `npm exec …`), skipping its options,
// by the harnesses' own table. `npm install -g @anthropic-ai/claude-code` and `vim
// …/codex.js` run no agent. A native harness (Antigravity) names itself by its process, which
// `isAgentProgram` takes.
export const runsAgentCommand = (argv: readonly string[] | undefined): boolean => {
  const [program = "", script, ...rest] = argv ?? []
  const name = baseName(program)
  if (["npx", "bunx", "pnpx"].includes(name)) return isAgentPackage(firstWord([script, ...rest]))
  if (script === undefined) return false
  // `bun x pkg`, and `pnpm dlx pkg` where pnpm is a native binary.
  if (subcommandRunners.has(name) && runnerSubcommands.has(script))
    return isAgentPackage(firstWord(rest))
  if (!scriptRunners.has(name)) return false
  const path = script.replaceAll("\\", "/")
  if (nodeLaunchers.some(({ script: known }) => path.endsWith(known))) return true
  const runner = baseName(script).replace(/\.[^.]+$/, "")
  if (packageRunners.has(runner)) return isAgentPackage(firstWord(rest))
  return subcommandRunners.has(runner) && runnerSubcommands.has(rest[0] ?? "")
    ? isAgentPackage(firstWord(rest.slice(1)))
    : false
}
