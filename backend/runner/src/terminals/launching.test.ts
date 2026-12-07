import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"

import type { TerminalShell } from "@novadeck/protocol"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { Launcher, withFolders } from "./launching.js"

const posix = process.platform !== "win32"

let home: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "novadeck-launching-"))
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

const launcher = (
  path: string,
  {
    shell = "/bin/sh",
    choice,
    search,
  }: {
    shell?: string
    choice?: () => TerminalShell | undefined
    search?: NodeJS.ProcessEnv
  } = {},
) =>
  new Launcher(
    {
      shell,
      shellArgs: undefined,
      shellChoice: choice ?? (() => undefined),
      // Never the machine's own /etc/shells, which lists CI's fish.
      shellSearch: () => ({ env: search ?? { PATH: path }, shellsFile: "" }),
      env: { PATH: path },
      freshPath: false,
      relay: "",
      shims: () => Promise.resolve([]),
      connected: () => Promise.resolve(true),
      install: () => Promise.resolve({ env: {}, home, platform: process.platform, plugin: "" }),
    },
    { stopping: () => false, scopes: undefined, handlers: {} as never },
  )

const program = (...path: string[]) => {
  mkdirSync(join(home, ...path.slice(0, -1)), { recursive: true })
  writeFileSync(join(home, ...path), "#!/bin/sh\n", { mode: 0o755 })
}

describe.skipIf(!posix)("the environment a new shell starts from", () => {
  it("is the runner's as it is where no agent is installed beside PATH", async () => {
    const env = await launcher("/usr/bin").environment()
    expect(env).toEqual({ PATH: "/usr/bin" })
  })

  it("has the folder an installer put an agent in last on PATH, where PATH lacks it", async () => {
    // As `curl … | bash` leaves Claude Code, in a folder macOS' PATH does not have.
    program(".local", "bin", "claude")
    const env = await launcher("/usr/bin").environment()
    expect(env.PATH).toBe(["/usr/bin", join(home, ".local", "bin")].join(delimiter))
  })

  it("adds a folder once, though several agents are in it, and none PATH already has", async () => {
    program(".local", "bin", "claude")
    program(".local", "bin", "agy")
    const env = await launcher("/usr/bin").environment()
    expect(env.PATH?.split(delimiter)).toEqual(["/usr/bin", join(home, ".local", "bin")])
    const kept = await launcher(
      ["/usr/bin", join(home, ".local", "bin")].join(delimiter),
    ).environment()
    expect(kept.PATH).toBe(["/usr/bin", join(home, ".local", "bin")].join(delimiter))
  })
})

describe.skipIf(!posix)("the shell a new terminal starts", () => {
  it("is the system shell until the person picks another", async () => {
    program("bin", "system-sh")
    const bin = join(home, "bin")
    const system = launcher(bin, { shell: "system-sh" })
    expect(await system.executable(home, system.environment())).toBe(join(bin, "system-sh"))
    const picked = launcher(bin, { shell: "system-sh", choice: () => "system" })
    expect(await picked.executable(home, picked.environment())).toBe(join(bin, "system-sh"))
  })

  it("is the shell the person picked, found on the PATH the shell gets", async () => {
    program("bin", "system-sh")
    program("bin", "fish")
    const bin = join(home, "bin")
    const picked = launcher(bin, { shell: "system-sh", choice: () => "fish" })
    expect(await picked.executable(home, picked.environment())).toBe(join(bin, "fish"))
    expect(picked.startingShell()).toBe("fish")
  })

  it("is the picked shell found only on the login PATH, as Homebrew's where the app's PATH is minimal", async () => {
    program("bin", "system-sh")
    program("brew", "fish")
    const minimal = join(home, "bin")
    const login = { PATH: [join(home, "brew"), minimal].join(delimiter) }
    const picked = launcher(minimal, { shell: "system-sh", choice: () => "fish", search: login })
    expect(await picked.executable(home, picked.environment())).toBe(join(home, "brew", "fish"))
    expect(picked.startingShell()).toBe("fish")
  })

  it("is the system shell when the picked one isn't installed, or the choice can't be read", async () => {
    program("bin", "system-sh")
    const bin = join(home, "bin")
    const gone = launcher(bin, { shell: "system-sh", choice: () => "fish" })
    expect(await gone.executable(home, gone.environment())).toBe(join(bin, "system-sh"))
    expect(gone.startingShell()).toBe("system-sh")
    const unreadable = launcher(bin, {
      shell: "system-sh",
      choice: () => {
        throw new Error("The store is closed.")
      },
    })
    expect(await unreadable.executable(home, unreadable.environment())).toBe(join(bin, "system-sh"))
  })

  it("is the one a restarted terminal ran while it's there, whatever is picked since", async () => {
    program("bin", "system-sh")
    program("bin", "zsh")
    program("bin", "fish")
    const bin = join(home, "bin")
    const later = launcher(bin, { shell: "system-sh", choice: () => "fish" })
    const kept = join(bin, "zsh")
    expect(await later.executable(home, later.environment(), kept)).toBe(kept)
    unlinkSync(kept)
    expect(await later.executable(home, later.environment(), kept)).toBe(join(bin, "fish"))
  })

  it("gives way to the pick when a restart resumes an agent the one it ran can't start", async () => {
    program("bin", "system-sh")
    program("bin", "nu")
    program("bin", "zsh")
    program("bin", "fish")
    const bin = join(home, "bin")
    const later = launcher(bin, { shell: "system-sh", choice: () => "fish" })
    const plain = join(bin, "nu")
    expect(await later.executable(home, later.environment(), plain)).toBe(plain)
    expect(await later.executable(home, later.environment(), plain, "claude")).toBe(
      join(bin, "fish"),
    )
    const starting = join(bin, "zsh")
    expect(await later.executable(home, later.environment(), starting, "claude")).toBe(starting)
  })

  it("is named in what the launch says it started, which a restart keeps", async () => {
    program("bin", "fish")
    const bin = join(home, "bin")
    const picked = launcher(bin, { choice: () => "fish" })
    const shell = await picked.executable(home, picked.environment())
    const { spec, started } = picked.launch(shell, home, { cols: 80, rows: 24 }, undefined, {})
    expect(spec.file).toBe(join(bin, "fish"))
    expect(started.shell).toBe(join(bin, "fish"))
  })
})

describe("putting folders last on a PATH", () => {
  it("leaves a Windows PATH that has the folder alone, whatever its case or trailing separator", () => {
    for (const have of [
      "C:\\Tools;C:\\Users\\a\\.local\\bin",
      "c:\\users\\A\\.LOCAL\\bin\\;C:\\Tools",
    ]) {
      const env = { Path: have }
      expect(withFolders(env, ["C:\\Users\\a\\.local\\bin"], "win32")).toBe(env)
    }
  })

  it("adds a Windows folder PATH lacks, once, after the rest, under PATH's own spelling", () => {
    const env = withFolders({ Path: "C:\\Tools" }, ["D:\\agy\\bin", "d:\\AGY\\bin\\"], "win32")
    expect(env).toEqual({ Path: "C:\\Tools;D:\\agy\\bin" })
  })

  it("compares POSIX folders as they are written", () => {
    expect(withFolders({ PATH: "/usr/bin:/Home/a/bin" }, ["/home/a/bin"], "linux")).toEqual({
      PATH: "/usr/bin:/Home/a/bin:/home/a/bin",
    })
  })
})
