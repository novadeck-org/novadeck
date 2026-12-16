import { spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"

import { expect, it, onTestFinished } from "vitest"

import { locked } from "./rustup.ts"

const folder = (): string => {
  const path = mkdtempSync(join(tmpdir(), "novadeck-rustup-"))
  onTestFinished(() => rmSync(path, { recursive: true, force: true }))
  return path
}

it("lets one process install at a time", async () => {
  const at = folder()
  const log = join(at, "log")
  const source = pathToFileURL(join(import.meta.dirname, "rustup.ts")).href
  const script = `
    import { appendFileSync } from "node:fs"
    import { locked } from ${JSON.stringify(source)}
    locked(${JSON.stringify(join(at, "lock"))}, () => {
      appendFileSync(${JSON.stringify(log)}, "in ")
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150)
      appendFileSync(${JSON.stringify(log)}, "out ")
    })`
  const exits = await Promise.all(
    [1, 2, 3].map(async () => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", script])
      const [code] = await once(child, "exit")
      return code
    }),
  )
  expect(exits).toEqual([0, 0, 0])
  expect(readFileSync(log, "utf8")).toBe("in out ".repeat(3))
  expect(existsSync(join(at, "lock"))).toBe(false)
})

it("takes over from a process that ended without letting go", async () => {
  const gone = spawn(process.execPath, ["-e", ""])
  await once(gone, "exit")
  const lock = join(folder(), "lock")
  writeFileSync(lock, String(gone.pid))
  expect(locked(lock, () => "installed")).toBe("installed")
})

it("lets go when the install fails", () => {
  const lock = join(folder(), "lock")
  const fail = () => {
    throw new Error("no network")
  }
  expect(() => locked(lock, fail)).toThrow("no network")
  expect(locked(lock, () => 1)).toBe(1)
})
