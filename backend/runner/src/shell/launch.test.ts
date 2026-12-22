import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"

import { onTestFinished } from "vitest"

import { describe, expect, it } from "../test.js"
import type { InstalledShell } from "./install.js"
import { shellLaunch } from "./integration.js"
import { shellPaths } from "./scripts.js"

const paths: InstalledShell = {
  ...shellPaths("C:\\data", "win32"),
  launcher: "C:\\data\\hook.cmd",
  mcpLauncher: undefined,
}

describe("Novadeck's launchers in a shell", () => {
  it("names the hook's and, on Linux and macOS, the MCP server's, for every shell", () => {
    const posix: InstalledShell = {
      ...shellPaths("/data", "linux"),
      launcher: "/data/hook",
      mcpLauncher: "/data/mcp",
    }
    for (const shell of ["/bin/bash", "/bin/zsh", "fish", "pwsh", "/bin/dash"]) {
      const { env } = shellLaunch(shell, posix, {})
      expect(env.NOVADECK_HOOK).toBe("/data/hook")
      expect(env.NOVADECK_MCP).toBe("/data/mcp")
    }
  })

  it("puts the shims first with harnesses that use them, or while Nova is on, and names those harnesses", () => {
    const posix: InstalledShell = {
      ...shellPaths("/data", "linux"),
      launcher: "/data/hook",
      mcpLauncher: "/data/mcp",
    }
    expect(
      shellLaunch("bash", posix, { PATH: "/usr/bin" }, { shims: ["codex"] }).env,
    ).toMatchObject({
      PATH: `${posix.bin}${delimiter}/usr/bin`,
      NOVADECK_BIN: posix.bin,
      NOVADECK_SHIMS: "codex",
    })
    const without = shellLaunch("bash", posix, { PATH: "/usr/bin" }).env
    // Novadeck's own command still goes first, from a folder with no harness's shim in it.
    expect(without.PATH).toBe(`${posix.command}${delimiter}/usr/bin`)
    expect(without.NOVADECK_BIN).toBe(posix.command)
    expect(without).not.toHaveProperty("NOVADECK_SHIMS")
    // While Nova is on (its file is there), its `nova` is in that folder: it goes first with
    // no harness's shims, which all run their programs unchanged, as NOVADECK_SHIMS names none.
    const shell = mkdtempSync(join(tmpdir(), "launch-nova-"))
    onTestFinished(() => rmSync(shell, { recursive: true, force: true }))
    const on: InstalledShell = { ...shellPaths(shell, "linux"), launcher: "/h", mcpLauncher: "/m" }
    mkdirSync(join(shell, "nova"))
    writeFileSync(on.nova.on, "")
    const nova = shellLaunch("bash", on, { PATH: "/usr/bin" }).env
    expect(nova.PATH).toBe(`${on.bin}${delimiter}/usr/bin`)
    expect(nova).not.toHaveProperty("NOVADECK_SHIMS")
  })

  it("has a Windows cmd's startup command wait for its job through the relay", () => {
    const startup = { command: "claude", file: "C:\\data\\resume\\1" }
    const cmd = shellLaunch("cmd.exe", paths, {}, { startup, scoped: true }, "win32")
    expect(cmd.args).toBe(`/s /k ""${paths.relay}" held "C:\\data\\resume\\1.held" & claude"`)
    expect(cmd.scopeFile).toBe("C:\\data\\resume\\1.held")
    const pwsh = shellLaunch("pwsh.exe", paths, {}, { startup, scoped: true }, "win32")
    expect(pwsh.env.NOVADECK_SCOPE).toBe("C:\\data\\resume\\1.held")
  })

  it("puts the shims that open apps first in a terminal with a scope of its own, and names BROWSER", () => {
    const posix: InstalledShell = {
      ...shellPaths("/data", "linux"),
      launcher: "/data/hook",
      mcpLauncher: "/data/mcp",
    }
    // A PATH with an xdg-open on it: /usr/bin's on Linux, a stand-in elsewhere.
    const real = mkdtempSync(join(tmpdir(), "launch-open-"))
    onTestFinished(() => rmSync(real, { recursive: true, force: true }))
    writeFileSync(join(real, "xdg-open"), "#!/bin/sh\n", { mode: 0o755 })
    const scoped = shellLaunch("bash", posix, { PATH: real }, { scoped: true }, "linux").env
    expect(scoped).toMatchObject({
      PATH: `${posix.command}${delimiter}${posix.open}${delimiter}${real}`,
      NOVADECK_OPEN: posix.open,
      BROWSER: join(posix.open, "xdg-open"),
    })
    // Not the harnesses' shims, which go first only while one that has them is connected.
    expect(scoped.NOVADECK_BIN).toBe(posix.command)
    // The person's own browser stands, and none is named where no xdg-open is there.
    expect(
      shellLaunch("bash", posix, { PATH: real, BROWSER: "firefox" }, { scoped: true }, "linux").env
        .BROWSER,
    ).toBe("firefox")
    expect(
      shellLaunch("bash", posix, { PATH: "/nowhere" }, { scoped: true }, "linux").env,
    ).not.toHaveProperty("BROWSER")
    // A Windows job's terminal has none of Linux's shims.
    expect(
      shellLaunch("bash", posix, { PATH: real }, { scoped: true }, "win32").env,
    ).not.toHaveProperty("NOVADECK_OPEN")
    const unscoped = shellLaunch("bash", posix, { PATH: "/usr/bin" }, { scoped: false }).env
    expect(unscoped).not.toHaveProperty("NOVADECK_OPEN")
    expect(unscoped).not.toHaveProperty("BROWSER")
    expect(unscoped.PATH).toBe(`${posix.command}${delimiter}/usr/bin`)
  })

  it("leaves out the MCP server's on Windows, whose plugins start the relay itself", () => {
    for (const shell of ["pwsh.exe", "cmd.exe"]) {
      const { env } = shellLaunch(shell, paths, {})
      expect(env.NOVADECK_HOOK).toBe("C:\\data\\hook.cmd")
      expect(env).not.toHaveProperty("NOVADECK_MCP")
    }
  })
})
