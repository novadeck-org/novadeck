import { randomUUID } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { delimiter, join } from "node:path"

import { commandLine, startLine } from "@novadeck/harness-core/prompts"
import type { AgentName } from "@novadeck/protocol"
import { shellName } from "@novadeck/terminal/shell"

import { agents, harnesses } from "../harnesses/registry.js"
import type { Terminals } from "../terminals/manager.js"
import { describe, expect } from "../test.js"
import { findShell, shellsOn, systemShell, type PickedShell } from "./choices.js"
import { it, create, type Fixture } from "./integration.test-support.js"

// Harness parity in every shell Preferences offers: each harness's agent starts with a task and
// resumes its session in each shell the person may pick, through the real integration. Each
// offered shell installed here runs (bash, zsh, fish and PowerShell 7 on Linux and macOS; cmd,
// Windows PowerShell and PowerShell 7 on Windows, which CI runs); stand-ins print what they got.
const windows = process.platform === "win32"
// Windows PowerShell 5.1 shows nothing through the bundled ConPTY on CI, resuming or not (as
// integration-shells.test.ts says): it runs here only off CI, by hand.
const ptyless = (id: string) => windows && id === "powershell" && process.env.CI !== undefined
const installed = shellsOn(process.platform).filter(
  (id) => !ptyless(id) && findShell(id, { env: process.env }) !== undefined,
)

// The system shell the manager falls back to where the pick isn't found. On Linux and macOS, sh,
// which starts no agent: a pick that went unused fails the run rather than pass in the system's.
// Windows has none such, so each test also asks which shell the terminal ran.
const fallback = windows ? systemShell() : "/bin/sh"

// How long a picked shell may take to start and run its command. Most start in a second, but
// PowerShell 7's first start in a process tree compiles its own startup code: on a loaded CI
// runner it drew nothing for over ten seconds once (the screen empty, the command not yet
// run: the integration runs it itself, not typed ahead of a prompt, so none is lost).
const startMs = 45_000
// Above the 60 s Windows gives a test by default, with room for the terminal's start.
const startTest = { timeout: startMs + 20_000 }

// The shell a terminal's run started, by its name.
const ran = (manager: Terminals, terminal: string): string | undefined => {
  const records = (manager as unknown as { records: Map<string, { shell: string }> }).records
  const shell = records.get(terminal)?.shell
  return shell === undefined ? undefined : shellName(shell)
}

// The words a resume starts the agent with, after its program, as its harness builds them.
const resumeArgs = (agent: AgentName, session: string): string => {
  const [, ...rest] = harnesses[agent].launch.resume?.(session) ?? []
  return rest.join(" ")
}

// The program each harness's resume starts, as a stand-in on the fixture's own PATH that prints
// the arguments it was given, then waits.
const standIns = (fixture: Fixture): NodeJS.ProcessEnv => {
  const bin = join(fixture.home, "bin")
  mkdirSync(bin, { recursive: true })
  for (const agent of agents) {
    const [program = agent] = harnesses[agent].launch.resume?.("abc-1") ?? []
    if (windows)
      writeFileSync(join(bin, `${program}.cmd`), `@echo ${agent} args: %*\r\n@pause >nul\r\n`)
    else
      writeFileSync(join(bin, program), `#!/bin/sh\necho "${agent} args: $*"\nread line\n`, {
        mode: 0o755,
      })
  }
  const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === "PATH") ?? "PATH"
  // Windows spells it Path; a second spelling would leave which one wins open.
  return { HOME: fixture.home, [pathKey]: `${bin}${delimiter}${process.env[pathKey]}` }
}

// Linux's test jobs install fish and set this, so its rows can't skip there unseen.
it.runIf(process.env.NOVADECK_REQUIRE_FISH === "1" && process.platform === "linux")(
  "has fish to run in, where the job installed it",
  () => {
    expect(installed).toContain("fish")
  },
)

describe.skipIf(installed.length === 0)("agents in the shell the person picked", () => {
  for (const id of installed)
    for (const agent of agents) {
      it(`${agent} resumes its session in ${id}`, startTest, async ({ shell }) => {
        const manager = shell.manager({
          shell: fallback,
          shellChoice: () => id,
          env: standIns(shell),
        })
        const terminal = randomUUID()
        shell.saveSession(terminal, agent, "abc-1")
        await create(manager, shell, { id: terminal, restore: true, resume: agent })
        await shell.until(
          manager,
          terminal,
          `${agent} args: ${resumeArgs(agent, "abc-1")}`,
          startMs,
        )
        expect(ran(manager, terminal)).toBe(id)
      })

      it(`${agent} starts with its task's start prompt in ${id}`, startTest, async ({ shell }) => {
        const manager = shell.manager({
          shell: fallback,
          shellChoice: () => id,
          env: standIns(shell),
        })
        const [program = agent] = harnesses[agent].launch.resume?.("abc-1") ?? []
        const line = startLine("Ab12Cd")
        const terminal = await create(manager, shell, { command: commandLine([program, line]) })
        // cmd's echo shows the quotes the word came in.
        await shell.until(
          manager,
          terminal.id,
          `${agent} args: ${windows ? `"${line}"` : line}`,
          startMs,
        )
        expect(ran(manager, terminal.id)).toBe(id)
      })
    }

  // Ends the stand-in agent, then the shell, and waits for the terminal to show it ended. The
  // shell's exit is typed again until it takes: fish and PowerShell drop what's typed before
  // their prompt is back.
  const end = async (fixture: Fixture, manager: Terminals, terminal: string) => {
    const next = fixture.watch(manager)
    const exited = next((summary) => summary.id === terminal && summary.exit !== null)
    manager.write({ terminalId: terminal, data: "\r" }, "owner")
    for (let tries = 0; tries < 40; tries += 1) {
      manager.write({ terminalId: terminal, data: "exit\r" }, "owner")
      // eslint-disable-next-line no-await-in-loop -- Each try waits for the last to take.
      const ended = await Promise.race([
        exited.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 500)),
      ])
      if (ended) return
    }
    await exited
  }
  for (const id of installed)
    // Two shells start, and the first ends between them: more than one start's time.
    it(
      `keeps ${id} on a restart in place, whatever is picked since, and resumes there`,
      // Two starts, and the end between them, which may take up to 20 s.
      { timeout: 2 * startMs + 30_000 },
      async ({ shell }) => {
        let choice: PickedShell | undefined = id
        const manager = shell.manager({
          shell: fallback,
          shellChoice: () => choice,
          env: standIns(shell),
        })
        const terminal = randomUUID()
        shell.saveSession(terminal, "claude", "abc-1")
        await create(manager, shell, { id: terminal, restore: true, resume: "claude" })
        const resumed = `claude args: ${resumeArgs("claude", "abc-1")}`
        await shell.until(manager, terminal, resumed, startMs)
        await end(shell, manager, terminal)
        choice = undefined
        await manager.restart(
          { terminalId: terminal, cols: 100, rows: 20, resume: "claude" },
          "owner",
        )
        // A restart starts on a clear screen: what it shows is the new run's.
        await shell.until(manager, terminal, resumed, startMs)
        expect(ran(manager, terminal)).toBe(id)
      },
    )
})

// A terminal whose shell can't start an agent, as sh, restarted to resume one: it takes the pick
// rather than keep a shell the resume would be lost in.
describe.skipIf(windows || installed.length === 0)(
  "a restart that resumes in a shell that can't",
  () => {
    it(`starts the picked ${installed[0]} instead`, startTest, async ({ shell }) => {
      const id = installed[0]!
      let choice: PickedShell | undefined
      const manager = shell.manager({
        shell: fallback,
        shellChoice: () => choice,
        env: standIns(shell),
      })
      const terminal = randomUUID()
      shell.saveSession(terminal, "claude", "abc-1")
      await create(manager, shell, { id: terminal, restore: true })
      expect(ran(manager, terminal)).toBe("sh")
      const next = shell.watch(manager)
      manager.write({ terminalId: terminal, data: "exit\r" }, "owner")
      await next((summary) => summary.id === terminal && summary.exit !== null)
      choice = id
      await manager.restart(
        { terminalId: terminal, cols: 100, rows: 20, resume: "claude" },
        "owner",
      )
      await shell.until(manager, terminal, `claude args: ${resumeArgs("claude", "abc-1")}`, startMs)
      expect(ran(manager, terminal)).toBe(id)
    })
  },
)
