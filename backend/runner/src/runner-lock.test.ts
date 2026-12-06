import { spawn } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { vi } from "vitest"

import {
  factsIn,
  readRunnerFile,
  RunnerLockedError,
  runnerFileName,
  takeRunnerLock,
  type RunnerFacts,
} from "./runner-lock.js"
import { describe, expect, it } from "./test.js"
import type { Resources } from "./testing/resources.js"

// This very module, which plain Node runs as it is (see its header), as a file URL: an ESM
// import takes no Windows path (`d:` reads as a URL scheme).
const lockModule = new URL("runner-lock.ts", import.meta.url).href

const folderFor = (resources: Resources): string => {
  const folder = mkdtempSync(join(tmpdir(), "novadeck-lock-"))
  resources.defer(() => rmSync(folder, { recursive: true, force: true }))
  return folder
}

const facts = (pid: number): RunnerFacts => ({
  pid,
  port: null,
  version: "1.2.3",
  revision: 40,
  id: "runner-id",
})

/**
 * Another process that takes `folder`'s lock with this module and announces itself, then
 * does what `then` says (JavaScript run in it, with `lock` in scope); settles with its pid
 * once it holds the lock, and `exited` once it is gone.
 */
const holder = async (resources: Resources, folder: string, then = "") => {
  const script = `
    const { takeRunnerLock } = await import(${JSON.stringify(lockModule)})
    const lock = takeRunnerLock(${JSON.stringify(folder)}, { waitMs: 0 })
    lock.announce({ pid: process.pid, port: null, version: null, revision: 1, id: null })
    console.log("held")
    ${then}
  `
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    stdio: ["ignore", "pipe", "pipe"],
  })
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()))
  resources.defer(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
    await exited
  })
  let output = ""
  child.stdout.on("data", (data: Buffer) => {
    output += data.toString()
  })
  let errors = ""
  child.stderr.on("data", (data: Buffer) => {
    errors += data.toString()
  })
  await new Promise<void>((resolve, reject) => {
    child.stdout.on("data", () => {
      if (output.includes("held")) resolve()
    })
    child.once("exit", () => reject(new Error(`The holder exited first: ${errors}`)))
  })
  return { pid: child.pid ?? 0, exited, output: () => output }
}

describe("a data folder's runner lock", () => {
  it("is held by one runner, which its file names, until it lets go", ({ resources }) => {
    const folder = folderFor(resources)
    const lock = takeRunnerLock(folder, { waitMs: 0 })
    resources.defer(() => lock.release())
    lock.announce(facts(process.pid))

    expect(readRunnerFile(folder)).toEqual(facts(process.pid))
    let refused: unknown
    try {
      takeRunnerLock(folder, { waitMs: 0 })
    } catch (error) {
      refused = error
    }
    expect(refused).toBeInstanceOf(RunnerLockedError)
    expect(refused).toMatchObject({ folder, holder: facts(process.pid) })

    lock.release()
    expect(existsSync(join(folder, runnerFileName))).toBe(false)
    expect(readRunnerFile(folder)).toBeUndefined()
    takeRunnerLock(folder, { waitMs: 0 }).release()
  })

  it.skipIf(process.platform === "win32")(
    "writes its file readable by its owner alone",
    ({ resources }) => {
      const folder = folderFor(resources)
      const lock = takeRunnerLock(folder, { waitMs: 0 })
      resources.defer(() => lock.release())
      lock.announce(facts(process.pid))
      expect(statSync(join(folder, runnerFileName)).mode & 0o777).toBe(0o600)
    },
  )

  it("keeps out a runner in another process while one holds it", async ({ resources }) => {
    const folder = folderFor(resources)
    const other = await holder(resources, folder, "setInterval(() => {}, 1000)")

    expect(() => takeRunnerLock(folder, { waitMs: 0 })).toThrow(RunnerLockedError)
    expect(readRunnerFile(folder)).toMatchObject({ pid: other.pid })
  })

  it("waits for a runner that is letting go", async ({ resources }) => {
    const folder = folderFor(resources)
    await holder(resources, folder, "setTimeout(() => lock.release(), 500)")

    const started = performance.now()
    const lock = takeRunnerLock(folder, { waitMs: 10_000 })
    lock.release()
    expect(performance.now() - started).toBeGreaterThan(200)
  })

  it("is let go when its runner crashes, and the file it left says nothing", async ({
    resources,
  }) => {
    const folder = folderFor(resources)
    const crashed = await holder(resources, folder, 'process.kill(process.pid, "SIGKILL")')
    await crashed.exited
    // The file is still there, naming a process that is gone. Windows lets a dead process's
    // locks go a moment after it ends, so the reader is asked until it has.
    const left = factsIn(readFileSync(join(folder, runnerFileName), "utf8"))
    expect(left).toMatchObject({ pid: crashed.pid })
    await vi.waitFor(() => expect(readRunnerFile(folder)).toBeUndefined())
    expect(existsSync(join(folder, runnerFileName))).toBe(false)

    // Left again, then a new runner starts over it.
    writeFileSync(join(folder, runnerFileName), JSON.stringify(left))
    const lock = takeRunnerLock(folder, { waitMs: 5_000 })
    resources.defer(() => lock.release())
    expect(existsSync(join(folder, runnerFileName))).toBe(false)
    lock.announce(facts(process.pid))
    expect(readRunnerFile(folder)).toEqual(facts(process.pid))
  })

  it("isn't kept by a process its runner started, which outlives it", async ({ resources }) => {
    const folder = folderFor(resources)
    // A shell the runner started, still running after the runner crashed.
    const crashed = await holder(
      resources,
      folder,
      `
        const { spawn } = await import("node:child_process")
        const shell = spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], {
          detached: true,
          stdio: "ignore",
        })
        console.log("shell " + shell.pid)
        process.kill(process.pid, "SIGKILL")
      `,
    )
    await crashed.exited
    const shell = Number(/shell (\d+)/.exec(crashed.output())?.[1])
    expect(shell).toBeGreaterThan(0)
    resources.defer(() => {
      try {
        process.kill(shell, "SIGKILL")
      } catch {
        // Gone already.
      }
    })
    expect(() => process.kill(shell, 0)).not.toThrow()

    takeRunnerLock(folder, { waitMs: 0 }).release()
  })

  it("leaves nothing but its two files in the folder", ({ resources }) => {
    const folder = folderFor(resources)
    const lock = takeRunnerLock(folder, { waitMs: 0 })
    lock.announce(facts(process.pid))
    expect(existsSync(join(folder, "runner.lock-journal"))).toBe(false)
    lock.release()
    lock.release()
    expect(existsSync(join(folder, "runner.lock"))).toBe(true)
    expect(existsSync(join(folder, runnerFileName))).toBe(false)
  })
})

describe("a runner file", () => {
  it("is read only where whole and of this shape", () => {
    expect(factsIn(JSON.stringify(facts(7)))).toEqual(facts(7))
    expect(factsIn(JSON.stringify({ ...facts(7), port: 8787 }))).toMatchObject({ port: 8787 })
    expect(factsIn("{")).toBeUndefined()
    expect(factsIn("null")).toBeUndefined()
    expect(factsIn(JSON.stringify({ ...facts(7), pid: "7" }))).toBeUndefined()
    expect(factsIn(JSON.stringify({ ...facts(7), port: "8787" }))).toBeUndefined()
    expect(factsIn(JSON.stringify({ ...facts(7), version: 1 }))).toBeUndefined()
  })

  it("names no runner where none was ever there", ({ resources }) => {
    const folder = folderFor(resources)
    expect(readRunnerFile(folder)).toBeUndefined()
    expect(existsSync(join(folder, "runner.lock"))).toBe(false)
  })
})
