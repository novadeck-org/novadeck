import { randomUUID } from "node:crypto"
import { mkdirSync, writeFileSync } from "node:fs"
import { delimiter, join } from "node:path"

import { commandLine, startLine } from "@novadeck/harness-core/prompts"
import type { AgentName } from "@novadeck/protocol"

import { agents, harnesses } from "../harnesses/registry.js"
import { describe, expect } from "../test.js"
import { findShell, shellsOn, systemShell } from "./choices.js"
import { it, create, type Fixture } from "./integration.test-support.js"

// Harness parity in every shell Preferences offers: each harness's agent starts with a task and
// resumes its session in each shell the person may pick, through the real integration. Each
// offered shell installed here runs (bash, zsh, fish and PowerShell 7 on Linux and macOS; cmd,
// Windows PowerShell and PowerShell 7 on Windows, which CI runs); stand-ins print what they got.
const windows = process.platform === "win32"
const installed = shellsOn(process.platform).flatMap((id) => {
  const path = findShell(id, { env: process.env })
  return path === undefined ? [] : [{ id, path }]
})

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

describe.skipIf(installed.length === 0)("agents in the shell the person picked", () => {
  for (const { id, path } of installed)
    for (const agent of agents) {
      it(`${agent} resumes its session in ${id}`, async ({ shell }) => {
        const manager = shell.manager({
          shell: systemShell(),
          shellChoice: () => id,
          env: standIns(shell),
        })
        const terminal = randomUUID()
        shell.saveSession(terminal, agent, "abc-1")
        await create(manager, shell, { id: terminal, restore: true, resume: agent })
        await shell.until(manager, terminal, `${agent} args: ${resumeArgs(agent, "abc-1")}`)
        expect(shell.store.terminal(terminal)).toBeDefined()
        expect(path).toBeTruthy()
      })

      it(`${agent} starts with its task's start prompt in ${id}`, async ({ shell }) => {
        const manager = shell.manager({
          shell: systemShell(),
          shellChoice: () => id,
          env: standIns(shell),
        })
        const [program = agent] = harnesses[agent].launch.resume?.("abc-1") ?? []
        const line = startLine("Ab12Cd")
        const terminal = await create(manager, shell, { command: commandLine([program, line]) })
        // cmd's echo shows the quotes the word came in.
        await shell.until(manager, terminal.id, `${agent} args: ${windows ? `"${line}"` : line}`)
      })
    }
})
