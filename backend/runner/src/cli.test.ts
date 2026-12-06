import { existsSync } from "node:fs"
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { AttachedTerminal } from "@novadeck/runner-client"

import { factsIn, readRunnerFile, RunnerLockedError, takeRunnerLock } from "./runner-lock.js"
import { describe, expect, it } from "./test.js"
import { launchCli } from "./testing/cli.js"
import type { Resources } from "./testing/resources.js"

const token = "novadeck-cli-tests-only-not-a-production-credential"

const directoryFixture = async (resources: Resources) => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "novadeck-cli-")))
  // The CLI's cwd is this directory, and the processes it starts inherit it. launchCli's stop()
  // waits for the runner's own exit, but on Windows the rest of its tree, killed by taskkill,
  // can still hold the directory a moment, so rmdir can see EBUSY. rm retries that, backing off
  // over about 20 seconds; a process that stays would still fail the test.
  resources.defer(() =>
    rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }),
  )
  await writeFile(
    join(directory, ".env"),
    [
      "HOST=127.0.0.1",
      "PORT=0",
      `NOVADECK_TOKEN=${token}`,
      `NOVADECK_DATABASE="${join(directory, "workspace.sqlite").replaceAll("\\", "/")}"`,
      process.platform === "win32" ? "COMSPEC=cmd.exe" : "SHELL=/bin/sh",
    ].join("\n"),
  )
  return directory
}

const reader = (terminal: AttachedTerminal, resources: Resources) => {
  const timeout = setTimeout(() => void terminal.detach(), 10_000)
  timeout.unref()
  resources.defer(() => {
    clearTimeout(timeout)
    return terminal.detach()
  })
  let output = ""
  const next = async () => {
    const result = await terminal.next()
    if (result.done) throw new Error("CLI terminal ended before the expected event")
    const event = result.value
    if (event.type === "snapshot") output = event.data
    if (event.type === "output") output += event.data
    return event
  }
  const untilOutput = async (pattern: RegExp) => {
    while (!pattern.test(output)) {
      // eslint-disable-next-line no-await-in-loop -- Read ordered events until the shell's output checkpoint.
      await next()
    }
    return output
  }
  return { next, untilOutput, output: () => output }
}

describe("built runner CLI", () => {
  it("environment, authentication, shell I/O and metadata persistence after restart", async ({
    resources,
  }) => {
    const directory = await directoryFixture(resources)
    await writeFile(
      join(directory, "check.mjs"),
      [
        'import { strict as assert } from "node:assert"',
        "assert.equal(process.env.NOVADECK_TOKEN, undefined)",
        // The runner's own settings stay with it: a dev server here takes no PORT of its.
        "assert.equal(process.env.PORT, undefined)",
        "assert.equal(process.env.NOVADECK_DATABASE, undefined)",
        "assert.equal(process.stdin.isTTY, true)",
        "assert.equal(process.stdout.isTTY, true)",
        `assert.equal(process.cwd(), ${JSON.stringify(directory)})`,
        'console.log("CLI_" + "SHELL_OK")',
      ].join("\n"),
    )
    const cli = await launchCli(directory, resources)
    expect(
      (await fetch(`${cli.origin}/api/status`, { signal: AbortSignal.timeout(10_000) })).status,
    ).toBe(200)
    expect((await stat(join(directory, "workspace.sqlite"))).isFile()).toBe(true)
    expect(cli.output()).not.toContain(token)
    await expect(cli.connect("wrong")).rejects.toMatchObject({ code: "UNAUTHORIZED" })
    const runner = await cli.connect(token)
    expect(runner.status).toEqual({ state: "connected", epoch: expect.any(String) })
    const project = await runner.projects.create({
      id: crypto.randomUUID(),
      name: "CLI workspace",
      cwd: directory,
    })
    const session = await runner.sessions.create({
      id: crypto.randomUUID(),
      projectId: project.id,
      name: "CLI session",
    })
    const created = await runner.terminals.create({
      id: crypto.randomUUID(),
      sessionId: session.id,
      cols: 80,
      rows: 24,
    })
    const terminal = await runner.terminals.attach(created.id)
    const output = reader(terminal, resources)
    const command =
      process.platform === "win32"
        ? `"${process.execPath}" "${join(directory, "check.mjs")}"\r`
        : `'${process.execPath.replaceAll("'", "'\\''")}' '${join(directory, "check.mjs").replaceAll("'", "'\\''")}'\r`
    await terminal.write(command)
    await output.untilOutput(/CLI_SHELL_OK/)
    await terminal.write("exit 7\r")
    let event = await output.next()
    while (event.type !== "exited") {
      // eslint-disable-next-line no-await-in-loop -- The exit follows the shell's remaining output.
      event = await output.next()
    }
    expect(event.exit.code).toBe(7)
    await expect(terminal.next()).resolves.toEqual({ value: undefined, done: true })
    expect(output.output()).not.toContain(token)
    const first = runner.status
    await runner.close()
    const stopped = await cli.stop()
    if (process.platform !== "win32") expect(stopped).toEqual({ code: 0, signal: null })

    const restarted = await launchCli(directory, resources)
    const again = await restarted.connect(token)
    expect(again.status).toEqual({ state: "connected", epoch: expect.any(String) })
    expect(again.status).not.toEqual(first)
    await expect(again.projects.list()).resolves.toEqual([project])
    await expect(again.sessions.list({ projectId: project.id })).resolves.toEqual([session])
    // The terminal is kept until it is closed, with no shell in the new runner.
    await expect(again.terminals.list({ sessionId: session.id })).resolves.toEqual([
      expect.objectContaining({ id: created.id, title: "Terminal", started: false, run: 0 }),
    ])
  }, 30_000)

  it.skipIf(process.platform === "win32")(
    "POSIX SIGTERM saves every terminal, ends the owned shell, and the next start restores it with its transcript",
    async ({ resources }) => {
      const directory = await directoryFixture(resources)
      const cli = await launchCli(directory, resources)
      const runner = await cli.connect(token)
      const project = await runner.projects.create({
        id: crypto.randomUUID(),
        name: "Shutdown",
        cwd: directory,
      })
      const session = await runner.sessions.create({
        id: crypto.randomUUID(),
        projectId: project.id,
        name: "Live shell",
      })
      const created = await runner.terminals.create({
        id: crypto.randomUUID(),
        sessionId: session.id,
        cols: 80,
        rows: 24,
      })
      const terminal = await runner.terminals.attach(created.id)
      const output = reader(terminal, resources)
      await terminal.write("printf 'OWNED_%s_PID=%s\\n' SHELL \"$$\"\r")
      const text = await output.untilOutput(/OWNED_SHELL_PID=\d+/)
      const pid = Number(/OWNED_SHELL_PID=(\d+)/.exec(text)?.[1])
      expect(pid).toBeGreaterThan(0)
      expect(() => process.kill(pid, 0)).not.toThrow()
      // The client stays connected through the stop, as a browser left open would.
      expect(await cli.stop()).toEqual({ code: 0, signal: null })
      expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }))
      expect(cli.output()).toContain("Novadeck runner stopping (SIGTERM): saving terminals.")
      // The transcript was sealed with a key the runner made beside the database, for its owner alone.
      expect((await stat(join(directory, "transcript.key"))).mode & 0o777).toBe(0o600)

      const restarted = await launchCli(directory, resources)
      const again = await restarted.connect(token)
      await expect(again.terminals.list({ sessionId: session.id })).resolves.toEqual([
        expect.objectContaining({ id: created.id }),
      ])
      // Its shell starts again as a viewer opens it, with what it showed before replayed first.
      await again.terminals.create({
        id: created.id,
        sessionId: session.id,
        cols: 80,
        rows: 24,
        restore: true,
      })
      const restored = reader(await again.terminals.attach(created.id), resources)
      await restored.untilOutput(/OWNED_SHELL_PID=\d+/)
    },
    30_000,
  )

  it("holds its data folder, names its pid and port there, and leaves a stale file only when it crashes", async ({
    resources,
  }) => {
    const directory = await directoryFixture(resources)
    const cli = await launchCli(directory, resources)
    const running = readRunnerFile(directory)
    expect(running).toMatchObject({
      pid: expect.any(Number),
      port: Number(new URL(cli.origin).port),
      id: expect.any(String),
    })
    // Another runner on the folder, here this test's own, is kept out.
    expect(() => takeRunnerLock(directory, { waitMs: 0 })).toThrow(RunnerLockedError)

    // A crash (its own pid, which this test started) leaves the file behind, naming a process
    // that is gone; nothing takes it for a running runner, and the next start holds the folder.
    process.kill(running?.pid ?? 0, "SIGKILL")
    await cli.stop()
    const left = factsIn(await readFile(join(directory, "runner.json"), "utf8"))
    expect(left?.pid).toBe(running?.pid)
    const restarted = await launchCli(directory, resources)
    const now = readRunnerFile(directory)
    expect(now?.pid).not.toBe(running?.pid)
    expect(now?.port).toBe(Number(new URL(restarted.origin).port))
    expect(now?.id).toBe(running?.id)

    // A clean stop removes it.
    const stopped = await restarted.stop()
    if (process.platform !== "win32") {
      expect(stopped).toEqual({ code: 0, signal: null })
      expect(existsSync(join(directory, "runner.json"))).toBe(false)
    }
    expect(readRunnerFile(directory)).toBeUndefined()
    // Two starts of the built runner, each up to the other tests' whole budget on a loaded machine.
  }, 60_000)
})
