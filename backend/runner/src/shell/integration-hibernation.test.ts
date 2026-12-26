import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import type { TerminalSummary } from "@novadeck/protocol"
import { vi } from "vitest"

import { vetoOf, type Facts, type Tree } from "../terminals/hibernation.js"
import type { Terminals } from "../terminals/index.js"
import { describe, expect } from "../test.js"
import { unsealed } from "../testing/sealing.js"
import { bash, create, fakeAgent, it, type Fixture } from "./integration.test-support.js"

type Options = {
  /** A process it starts at once, as an MCP server is, before it is recorded. */
  readonly before?: boolean
  /** A process it starts after it is recorded, as a tool does. */
  readonly after?: boolean
  /** How long it takes to end once hung up, in milliseconds. */
  readonly slow?: number
}

/**
 * A stand-in for Claude Code in the shell's foreground: it reports a session and one
 * completed turn the way the plugin's hooks do, under its own pid, then waits.
 */
const standIn = (home: string, session: string, options: Options = {}): string => {
  const bin = join(home, "bin")
  mkdirSync(bin, { recursive: true })
  const script = join(bin, "hib-agent.cjs")
  writeFileSync(
    script,
    [
      'const net = require("node:net")',
      'const fs = require("node:fs")',
      'const { spawn } = require("node:child_process")',
      `const options = ${JSON.stringify(options)}`,
      `const session = ${JSON.stringify(session)}`,
      `const home = ${JSON.stringify(home)}`,
      "const { NOVADECK_TERMINAL_ID: terminalId, NOVADECK_REPORT_TOKEN: token } = process.env",
      'fs.writeFileSync(home + "/agent.pid", String(process.pid))',
      "const child = (name) => {",
      '  const started = spawn("sleep", ["600"], { stdio: "ignore" })',
      '  fs.writeFileSync(home + "/" + name + ".pid", String(started.pid))',
      "}",
      'if (options.before) child("before")',
      // Started when the test says so, once its baseline has been taken.
      'if (options.after) process.on("SIGUSR1", () => child("after"))',
      'if (options.slow) process.on("SIGHUP", () => setTimeout(() => process.exit(0), options.slow))',
      "const base = Date.now()",
      'const events = [["SessionStart", "startup"], ["UserPromptSubmit", ""], ["Stop", ""]]',
      "const send = (index) => {",
      '  if (index === events.length) { console.log("hib-agent reported"); return process.stdin.resume() }',
      "  const [event, source] = events[index]",
      "  const socket = net.connect(process.env.NOVADECK_REPORT)",
      '  socket.on("close", () => setTimeout(() => send(index + 1), 50))',
      "  const payload = { hook_event_name: event, session_id: session, source }",
      "  const hook = { relay: 2, kind: 'hook', terminalId, token, agent: 'claude', event, seq: base + index + 1, ancestors: [], env: { CLAUDE_PID: String(process.pid) }, payload: JSON.stringify(payload) }",
      '  let text = ""',
      '  socket.setEncoding("utf8")',
      '  socket.on("data", (chunk) => {',
      "    text += chunk",
      '    if (!text.includes("\\n")) return',
      "    const { leaseId } = JSON.parse(text)",
      '    socket.end(leaseId ? JSON.stringify({ ack: leaseId }) + "\\n" : undefined)',
      "  })",
      '  socket.write(JSON.stringify(hook) + "\\n")',
      "}",
      "send(0)",
    ].join("\n"),
  )
  writeFileSync(join(bin, "hib-agent"), `#!/bin/sh\nexec "${process.execPath}" "${script}"\n`)
  chmodSync(join(bin, "hib-agent"), 0o755)
  fakeAgent(home, "claude")
  return bin
}

/** A manager that looks for idle agents every 100 ms and stops those quiet for `windowMs`. */
const hibernating = (shell: Fixture, bin: string, windowMs = 300): Terminals =>
  shell.manager({
    env: { HOME: shell.home, PS1: "$ ", PATH: `${bin}:${process.env.PATH}` },
    hibernateAfterMinutes: () => 1,
    hibernation: { windowMs, sweepMs: 100, baselineMs: 200 },
  })

const pidOf = (shell: Fixture, name: string): number =>
  Number(readFileSync(join(shell.home, `${name}.pid`), "utf8"))

const running = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

/** The terminal as the manager lists it. */
const listed = (manager: Terminals, shell: Fixture, id: string): TerminalSummary | undefined =>
  manager.list(shell.sessionId).find((each) => each.id === id)

/** When the manager last took the shell's prompt; null before the first. */
const promptedAt = (manager: Terminals, id: string): number | null | undefined =>
  (manager as unknown as { records: Map<string, { promptedAt: number | null }> }).records.get(id)
    ?.promptedAt

/**
 * Starts the stand-in in a new terminal, waits until it has reported its turn. It types only
 * once the manager has taken the shell's prompt: the stand-in reports within tens of
 * milliseconds, so on a busy machine a line typed ahead has its report taken before the
 * prompt that came first, which then ends the agent's binding as if it had left.
 */
const started = async (shell: Fixture, manager: Terminals, input = "hib-agent") => {
  const terminal = await create(manager, shell)
  await vi.waitFor(() => expect(promptedAt(manager, terminal.id)).toEqual(expect.any(Number)), {
    timeout: 15_000,
  })
  manager.write({ terminalId: terminal.id, data: `${input}\r` }, "owner")
  await shell.until(manager, terminal.id, "hib-agent reported")
  return terminal.id
}

/** Whether the manager still holds the terminal's shell, as the record it lists. */
const awake = (manager: Terminals, shell: Fixture, id: string): boolean =>
  listed(manager, shell, id)?.sleeping === false

/** The record's own flag, which says the agent is being stopped. */
const stopping = (manager: Terminals, id: string): boolean =>
  (manager as unknown as { records: Map<string, { hibernating?: true }> }).records.get(id)
    ?.hibernating === true

/**
 * Waits until the terminal sleeps, as the manager lists it. One that doesn't says why: the
 * veto its facts give with the processes the last sweep read (`unread` where no sweep read
 * any), whether its baseline was taken, and how many of the sweeps' listings meanwhile gave
 * nothing, as `ps` past its bound does.
 */
const rested = async (manager: Terminals, shell: Fixture, id: string): Promise<void> => {
  const inner = manager as unknown as {
    records: Map<string, unknown>
    hibernation: {
      listing: () => Promise<readonly unknown[] | undefined>
      read: (record: unknown) => Promise<Tree | undefined>
      facts: (record: unknown, now: number, seen?: { tree?: Tree | undefined }) => Facts
    }
  }
  const { hibernation } = inner
  const { listing, read } = hibernation
  const listings = { all: 0, none: 0 }
  let tree: Tree | undefined
  hibernation.listing = async () => {
    const rows = await listing()
    listings.all += 1
    if (!rows) listings.none += 1
    return rows
  }
  hibernation.read = async (record) => {
    const found = await read.call(hibernation, record)
    tree = found ?? tree
    return found
  }
  const why = () => {
    const record = inner.records.get(id) as { baseline?: { taken?: unknown } } | undefined
    const now = Date.now()
    const veto =
      record === undefined ? "gone" : vetoOf(hibernation.facts(record, now, { tree }), now)
    const baseline = record?.baseline?.taken ? "taken" : "none"
    return `awake: ${veto}; baseline ${baseline}; sweeps' listings that gave nothing: ${listings.none} of ${listings.all}`
  }
  try {
    await vi.waitFor(() => expect(listed(manager, shell, id)?.sleeping, why()).toBe(true), {
      timeout: 15_000,
    })
  } finally {
    hibernation.listing = listing
    hibernation.read = read
  }
}

/** Whether the host is ending the terminal's program. */
const ending = (manager: Terminals, id: string): boolean =>
  (manager as unknown as { host: { closing: (id: string) => boolean } }).host.closing(id)

describe.skipIf(process.platform === "win32" || !existsSync(bash))(
  "bash shell integration: hibernating agents",
  () => {
    it("stops an idle agent, rests its session, and wakes it by a message on the same session", async ({
      shell,
    }) => {
      const bin = standIn(shell.home, "hib-session-1")
      const manager = hibernating(shell, bin)
      const id = await started(shell, manager)
      const pid = pidOf(shell, "agent")
      await rested(manager, shell, id)
      await vi.waitFor(() =>
        expect(listed(manager, shell, id)).toMatchObject({
          sleeping: true,
          restingAgent: "claude",
          started: false,
          exit: null,
        }),
      )
      // The agent and its shell are gone, and the row says what resumes.
      expect(running(pid)).toBe(false)
      expect(shell.store.terminal(id)).toMatchObject({
        lastProgram: "claude",
        agents: { claude: { sessionId: "hib-session-1" } },
      })
      // A message wakes it: the shell the runner starts resumes the same session.
      const inside = manager as unknown as {
        messaging: { notice: (id: string, text: string, options: object) => boolean }
      }
      expect(inside.messaging.notice(id, "wake up", { always: true })).toBe(true)
      await vi.waitFor(() => expect(listed(manager, shell, id)?.started).toBe(true), {
        timeout: 15_000,
      })
      await shell.until(manager, id, "claude args: --resume hib-session-1")
    })

    it("saves its last screen with the row before the agent is stopped", async ({ shell }) => {
      const bin = standIn(shell.home, "hib-session-9")
      const manager = hibernating(shell, bin)
      const id = await started(shell, manager)
      await rested(manager, shell, id)
      // Saved on the screen of the running agent, not of the shell left after it.
      expect(unsealed(shell.store.terminal(id)?.transcript, id)).toContain("hib-agent reported")
    })

    it("rests all the same when a listing runs past its bound as its first turn starts", async ({
      shell,
    }) => {
      const bin = standIn(shell.home, "hib-session-10")
      const manager = hibernating(shell, bin)
      // The sweeps' listing gives none until the turn has ended, as `ps` past its bound does
      // on a busy Mac: the read that records the agent's processes, once, mustn't be it.
      const inner = (manager as unknown as { hibernation: { listing: () => Promise<unknown> } })
        .hibernation
      const listing = inner.listing
      let ended = false
      inner.listing = () => (ended ? listing() : Promise.resolve(undefined))
      const id = await started(shell, manager)
      ended = true
      await rested(manager, shell, id)
    })

    it("does not announce an exit while it stops, nor list the terminal as gone", async ({
      shell,
    }) => {
      const bin = standIn(shell.home, "hib-session-2")
      const manager = hibernating(shell, bin)
      const next = shell.watch(manager)
      const id = await started(shell, manager)
      const sleeping = await next((terminal) => terminal.id === id && terminal.sleeping)
      expect(sleeping).toMatchObject({ exit: null, restingAgent: "claude" })
      expect(manager.list(shell.sessionId).map((each) => each.id)).toContain(id)
    })

    it("refuses an attach while it stops, and while it sleeps", async ({ shell }) => {
      const bin = standIn(shell.home, "hib-session-3", { slow: 600 })
      const manager = hibernating(shell, bin)
      const id = await started(shell, manager)
      await vi.waitFor(() => expect(stopping(manager, id)).toBe(true), { timeout: 15_000 })
      await expect(
        manager.attach({ terminalId: id, mode: "observe" }, "late").next(),
      ).rejects.toMatchObject({ code: "TERMINAL_NOT_FOUND" })
      await rested(manager, shell, id)
      // Asleep, there is nothing to attach to until it is woken.
      await expect(
        manager.attach({ terminalId: id, mode: "observe" }, "later").next(),
      ).rejects.toMatchObject({ code: "TERMINAL_NOT_FOUND" })
    })

    it("leaves nothing behind when the terminal is closed while its agent stops", async ({
      shell,
    }) => {
      const bin = standIn(shell.home, "hib-session-4", { slow: 600 })
      const manager = hibernating(shell, bin)
      const id = await started(shell, manager)
      await vi.waitFor(() => expect(stopping(manager, id)).toBe(true), { timeout: 15_000 })
      await manager.close({ terminalId: id })
      expect(listed(manager, shell, id)).toBeUndefined()
      expect(shell.store.terminal(id)).toBeUndefined()
      const inside = manager as unknown as {
        sleepers: { resting: (id: string) => unknown }
        messaging: { resting: (id: string) => unknown }
      }
      expect(inside.sleepers.resting(id)).toBeUndefined()
      expect(inside.messaging.resting(id)).toBeUndefined()
      // Not woken either, whatever is sent to it afterwards.
      await new Promise((resolve) => setTimeout(resolve, 400))
      expect(listed(manager, shell, id)).toBeUndefined()
    })

    it("keeps an agent awake while the shell has a job in the background, until it ends", async ({
      shell,
    }) => {
      const bin = standIn(shell.home, "hib-session-5")
      const manager = hibernating(shell, bin)
      // One line, so no second prompt comes between the job and the agent.
      const id = await started(shell, manager, "sleep 600 & echo $! > job.pid; hib-agent")
      // Many looks pass; the job `npm run dev &` stands for keeps it.
      await new Promise((resolve) => setTimeout(resolve, 1_500))
      expect(awake(manager, shell, id)).toBe(true)
      const job = pidOf(shell, "job")
      expect(running(job)).toBe(true)
      process.kill(job)
      await rested(manager, shell, id)
    })

    it("keeps an agent awake while a process it started after it was up runs, until it ends", async ({
      shell,
    }) => {
      const bin = standIn(shell.home, "hib-session-6", { after: true })
      // Quiet for 2 s before it may stop, time enough to start its work once baselined.
      const manager = hibernating(shell, bin, 2_000)
      const id = await started(shell, manager)
      // Its turn has started and ended, so its baseline is read (one process listing, well
      // under a second): what it starts now is the agent's own work.
      await new Promise((resolve) => setTimeout(resolve, 1_000))
      process.kill(pidOf(shell, "agent"), "SIGUSR1")
      await vi.waitFor(() => expect(existsSync(join(shell.home, "after.pid"))).toBe(true))
      // Past its quiet window, it stays awake only for that process.
      await new Promise((resolve) => setTimeout(resolve, 2_500))
      expect(awake(manager, shell, id)).toBe(true)
      process.kill(pidOf(shell, "after"))
      await rested(manager, shell, id)
    })

    it("keeps a message that comes in while the agent stops for its wake", async ({ shell }) => {
      const bin = standIn(shell.home, "hib-session-11", { slow: 600 })
      const manager = hibernating(shell, bin)
      const id = await started(shell, manager)
      // Once its pty is ending: a message before that backs the stop out (it has business).
      await vi.waitFor(() => expect(ending(manager, id)).toBe(true), { timeout: 15_000 })
      const inside = manager as unknown as {
        messaging: { notice: (id: string, text: string, options: object) => boolean }
      }
      // Not rung into the agent that is ending: it waits, and wakes the session.
      expect(inside.messaging.notice(id, "while you stop", { always: true })).toBe(true)
      // It is stopped all the same, and woken for the message: the same session resumes.
      await vi.waitFor(
        async () => {
          await shell.until(manager, id, "claude args: --resume hib-session-11")
        },
        { timeout: 25_000, interval: 200 },
      )
      expect(running(pidOf(shell, "agent"))).toBe(false)
    })

    it("stops an agent whose helpers were running before it was recorded, and them with it", async ({
      shell,
    }) => {
      const bin = standIn(shell.home, "hib-session-7", { before: true })
      const manager = hibernating(shell, bin)
      const id = await started(shell, manager)
      await rested(manager, shell, id)
      await vi.waitFor(() => expect(running(pidOf(shell, "before"))).toBe(false))
    })

    it("never stops a plain shell, nor an agent while hibernation is off", async ({ shell }) => {
      const bin = standIn(shell.home, "hib-session-8")
      const off = shell.manager({
        env: { HOME: shell.home, PS1: "$ ", PATH: `${bin}:${process.env.PATH}` },
        hibernateAfterMinutes: () => null,
        hibernation: { windowMs: 100, sweepMs: 100, baselineMs: 100 },
      })
      const plain = await create(off, shell)
      const id = await started(shell, off)
      await new Promise((resolve) => setTimeout(resolve, 1_500))
      expect(awake(off, shell, plain.id)).toBe(true)
      expect(awake(off, shell, id)).toBe(true)
    })
  },
)
