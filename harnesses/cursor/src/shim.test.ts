import { execFile } from "node:child_process"
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"

import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { kept, makeCmdShim, posixShim, shims } from "./shim.js"

const run = promisify(execFile)

const fakeAgent = `#!/bin/sh
[ "$1" = --version ] && { echo 'grok 2.0.21 (linux)'; exit 0; }
for a in "$@"; do echo "$a"; done
`

describe.skipIf(process.platform === "win32")("Grok Build's shim", () => {
  let root: string
  let shell: string
  let path: string

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "cursor-shim-"))
    shell = join(root, "shell")
    await mkdir(join(shell, "bin"), { recursive: true })
    const body = posixShim()
    await writeFile(join(shell, "bin", "agent"), body, { mode: 0o700 })
    await writeFile(join(shell, "bin", "cursor-agent"), body, { mode: 0o700 })
    const real = join(root, "real")
    await mkdir(real)
    await writeFile(join(real, "agent"), fakeAgent)
    await chmod(join(real, "agent"), 0o755)
    path = `${join(shell, "bin")}:${real}:/usr/bin:/bin`
  })

  afterAll(() => rm(root, { recursive: true, force: true }))

  const words = async (binary: string, args: readonly string[], env: NodeJS.ProcessEnv = {}) => {
    const { stdout } = await run(join(shell, "bin", binary), args, {
      env: {
        PATH: path,
        NOVADECK_TERMINAL_ID: "t1",
        NOVADECK_SHIMS: "claude cursor",
        ...env,
      },
    })
    return stdout.split("\n").filter(Boolean)
  }

  it("passes session launches through to the real agent", async () => {
    expect(await words("agent", [])).toEqual([])
    expect(await words("agent", ["--model", "gpt-5.4", "fix it"])).toEqual([
      "--model",
      "gpt-5.4",
      "fix it",
    ])
    expect(await words("cursor-agent", ["hi"])).toEqual(["hi"])
  })

  it("runs subcommands, help, version and print as the real agent", async () => {
    expect(await words("agent", ["plugin", "list"])).toEqual(["plugin", "list"])
    expect(await words("agent", ["--version"])).toEqual(["grok 2.0.21 (linux)"])
    expect(await words("agent", ["-p", "hi"])).toEqual(["-p", "hi"])
  })

  it("does not treat a subcommand name buried in the prompt as a command", async () => {
    expect(await words("agent", ["use the plugin API"])).toEqual(["use the plugin API"])
  })

  it("runs plain outside Novadeck's terminals, or when cursor isn't connected", async () => {
    expect(await words("agent", [], { NOVADECK_TERMINAL_ID: "" })).toEqual([])
    expect(await words("agent", [], { NOVADECK_SHIMS: "claude codex" })).toEqual([])
  })

  it("finds Grok Build in the installer's folder when PATH has none", async () => {
    const home = join(root, "home")
    await mkdir(join(home, ".local", "bin"), { recursive: true })
    await writeFile(join(home, ".local", "bin", "agent"), fakeAgent)
    await chmod(join(home, ".local", "bin", "agent"), 0o755)
    const onlyShim = `${join(shell, "bin")}:/usr/bin:/bin`
    expect(await words("agent", ["x"], { PATH: onlyShim, HOME: home })).toEqual(["x"])
  })

  it("skips another program called agent that is not Grok Build", async () => {
    const other = join(root, "other")
    await mkdir(other)
    await writeFile(join(other, "agent"), '#!/bin/sh\n[ "$1" = --version ] && echo 1.2.3\n')
    await chmod(join(other, "agent"), 0o755)
    const earlier = `${join(shell, "bin")}:${other}:${join(root, "real")}:/usr/bin:/bin`
    expect(await words("agent", ["ok"], { PATH: earlier })).toEqual(["ok"])
  })
})

describe("Grok Build's Windows shim", () => {
  it("passes the words on whole and names both binaries", () => {
    const cmd = makeCmdShim()
    expect(cmd).toContain('"%novadeck_real%" %*')
    expect(cmd).toContain("for %%c in (plugin sessions memory usage export trace persist help generate-rule)")
    expect(shims("win32")).toEqual([
      { path: "agent.cmd", content: cmd },
      { path: "cursor-agent.cmd", content: cmd },
    ])
  })
})

describe("what a resume of Grok Build carries over", () => {
  it("keeps model and session flags like other harnesses", async () => {
    const { keptFlags } = await import("@novadeck/harness-core/kept-flags")
    expect(keptFlags(["--model", "gpt-5.4", "-s", "abc", "--continue", "go"], kept)).toEqual([
      "--model",
      "gpt-5.4",
      "--session-id",
      "abc",
      "--continue",
    ])
  })
})