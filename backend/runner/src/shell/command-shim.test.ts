import { execFile } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "../test.js"
import type { Resources } from "../testing/resources.js"
import { commandShim } from "./command-shim.js"

// A data folder's `novadeck` shim, over a relay that prints what it was given.
const shimIn = async (root: string, name: string) => {
  const data = join(root, name)
  const folder = join(data, "shell", "command")
  const relay = join(data, "shell", "novadeck-relay")
  await mkdir(folder, { recursive: true })
  await writeFile(relay, `#!/bin/sh\nprintf '%s|' ${name} "$@"\nexit 7\n`, { mode: 0o755 })
  const shim = commandShim("linux", { relay, data })
  await writeFile(join(folder, shim.path), shim.content, { mode: 0o755 })
  return { data, folder }
}

const setup = async (resources: Resources) => {
  const root = await mkdtemp(join(tmpdir(), "novadeck it's a shim-"))
  resources.defer(() => rm(root, { recursive: true, force: true }))
  const [own, second] = [await shimIn(root, "own"), await shimIn(root, "second")]
  const installed = join(root, "installed")
  await mkdir(installed)
  await writeFile(join(installed, "novadeck"), `#!/bin/sh\nprintf '%s|' app "$@"\n`, {
    mode: 0o755,
  })
  const run = (path: readonly string[], ...args: string[]) =>
    new Promise<{ code: number; stdout: string }>((resolve) => {
      execFile(
        join(own.folder, "novadeck"),
        args,
        { env: { PATH: [...path, "/usr/bin", "/bin"].join(":") }, timeout: 5_000 },
        (error, stdout) => resolve({ code: error ? Number(error.code) : 0, stdout }),
      )
    })
  return { own, second, installed, run }
}

describe.skipIf(process.platform === "win32")("novadeck on a terminal's PATH", () => {
  it("hands the runner's commands to its own runner, with the exit code", async ({ resources }) => {
    const { own, second, installed, run } = await setup(resources)
    expect(await run([second.folder, own.folder, installed], "join", "a b#c")).toEqual({
      code: 7,
      stdout: `own|command|${own.data}|join|a b#c|`,
    })
  })

  it("runs the installed novadeck for anything else, past every Novadeck's shim", async ({
    resources,
  }) => {
    const { own, second, installed, run } = await setup(resources)
    const path = [own.folder, second.folder, installed]
    expect(await run(path, "--flag", "a b")).toEqual({ code: 0, stdout: "app|--flag|a b|" })
    expect(await run(path)).toEqual({ code: 0, stdout: "app|" })
  })

  it("shows help with none installed, and lets the runner refuse a mistyped command", async ({
    resources,
  }) => {
    const { own, second, run } = await setup(resources)
    const path = [own.folder, second.folder]
    expect((await run(path)).stdout).toBe(`own|command|${own.data}|help|`)
    expect((await run(path, "jion", "x")).stdout).toBe(`own|command|${own.data}|jion|x|`)
  })
})
