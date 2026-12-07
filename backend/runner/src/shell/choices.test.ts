import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { startsCommands } from "@novadeck/terminal/shell"
import { afterEach, beforeEach } from "vitest"

import { describe, expect, it } from "../test.js"
import { findShell, shellsOn, systemShell, terminalShells } from "./choices.js"

const posix = process.platform !== "win32"

let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "novadeck-shells-"))
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

// A program at `folder/name` in the test's home, runnable unless `mode` says otherwise.
const program = (folder: string, name: string, mode = 0o755): string => {
  mkdirSync(join(home, folder), { recursive: true })
  const path = join(home, folder, name)
  writeFileSync(path, "#!/bin/sh\n", { mode })
  return path
}

describe("the shells offered for new terminals", () => {
  it("are only those Novadeck's shell integration starts commands in, on every system", () => {
    for (const platform of ["linux", "darwin", "win32"] as const)
      for (const id of shellsOn(platform)) expect(startsCommands(id)).toBe(true)
  })

  it("are bash, zsh, fish and PowerShell 7 on Linux and macOS, and cmd and both PowerShells on Windows", () => {
    expect(shellsOn("linux")).toEqual(["bash", "zsh", "fish", "pwsh"])
    expect(shellsOn("darwin")).toEqual(["bash", "zsh", "fish", "pwsh"])
    expect(shellsOn("win32")).toEqual(["cmd", "powershell", "pwsh"])
  })
})

describe("the system shell", () => {
  it("is $SHELL on Linux and macOS, and %COMSPEC% on Windows, as before any pick", () => {
    expect(systemShell({ SHELL: "/usr/bin/zsh" }, "linux")).toBe("/usr/bin/zsh")
    expect(systemShell({}, "darwin")).toBe("/bin/sh")
    expect(systemShell({ COMSPEC: "C:\\Windows\\System32\\cmd.exe" }, "win32")).toBe(
      "C:\\Windows\\System32\\cmd.exe",
    )
    expect(systemShell({ ComSpec: "D:\\cmd.exe" }, "win32")).toBe("D:\\cmd.exe")
    expect(systemShell({}, "win32")).toBe("cmd.exe")
  })
})

describe.skipIf(!posix)("finding a shell on Linux and macOS", () => {
  it("takes the first of its name on PATH", () => {
    const first = program("a", "fish")
    program("b", "fish")
    const env = { PATH: [join(home, "a"), join(home, "b")].join(":") }
    expect(findShell("fish", { env, shellsFile: "" })).toBe(first)
  })

  it("takes one /etc/shells lists where PATH has none, as a Homebrew shell an app's PATH lacks", () => {
    const listed = program("brew", "fish")
    const shellsFile = `# /etc/shells\n/bin/sh\n${join(home, "gone", "fish")}\n${listed} # brew\n`
    expect(findShell("fish", { env: { PATH: "" }, shellsFile })).toBe(listed)
    expect(findShell("zsh", { env: { PATH: "" }, shellsFile })).toBeUndefined()
  })

  it("finds none of Windows' shells, whatever goes by their names", () => {
    program("bin", "cmd")
    program("bin", "powershell")
    const env = { PATH: join(home, "bin") }
    expect(findShell("cmd", { env, shellsFile: "" })).toBeUndefined()
    expect(findShell("powershell", { env, shellsFile: "" })).toBeUndefined()
  })

  it("passes over a file it can't run", () => {
    program("bin", "zsh", 0o644)
    expect(findShell("zsh", { env: { PATH: join(home, "bin") }, shellsFile: "" })).toBeUndefined()
  })

  it("offers the system shell by its name, and those installed beside it in Preferences' order", () => {
    program("bin", "pwsh")
    program("bin", "bash")
    const offered = terminalShells("/usr/local/bin/zsh", {
      env: { PATH: join(home, "bin") },
      platform: "linux",
      shellsFile: "",
    })
    expect(offered).toEqual({ system: "zsh", offered: ["bash", "pwsh"] })
  })
})

// Windows' own paths are only there on Windows, which CI runs.
describe.runIf(process.platform === "win32")("finding a shell on Windows", () => {
  it("finds cmd and Windows PowerShell where Windows keeps them", () => {
    expect(findShell("cmd", { env: process.env })?.toLowerCase()).toMatch(/\\cmd\.exe$/)
    expect(findShell("powershell", { env: process.env })?.toLowerCase()).toMatch(
      /\\windowspowershell\\v1\.0\\powershell\.exe$/,
    )
  })

  it("finds Command Prompt in System32, whatever program %COMSPEC% names", () => {
    const other = program("tcc", "tcc.exe")
    const env = { ...process.env, COMSPEC: other, ComSpec: other }
    expect(findShell("cmd", { env })?.toLowerCase()).toMatch(/\\system32\\cmd\.exe$/)
  })

  it("finds PowerShell 7 by the Microsoft Store's alias, where nothing else has it", () => {
    const alias = program(join("local", "Microsoft", "WindowsApps"), "pwsh.exe")
    const env = {
      PATH: "",
      PROGRAMFILES: join(home, "none"),
      LOCALAPPDATA: join(home, "local"),
    }
    expect(findShell("pwsh", { env })).toBe(alias)
  })

  it("finds PowerShell 7 on PATH, and never a pwsh without .exe", () => {
    const exe = program("bin", "pwsh.exe")
    program("other", "pwsh")
    const env = { ...process.env, PATH: `${join(home, "other")};${join(home, "bin")}` }
    expect(findShell("pwsh", { env })).toBe(exe)
  })

  it("names cmd as the system shell", () => {
    expect(terminalShells(systemShell(), { env: process.env }).system).toBe("cmd")
  })
})
