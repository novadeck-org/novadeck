import { randomUUID } from "node:crypto"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { MessageChannel } from "node:worker_threads"

import { agy } from "@novadeck/harness-agy/index"
import { startupCommand, type AgentIntegration, type AgentName } from "@novadeck/protocol"
import { connectRunner } from "@novadeck/runner-client"
import { messagePort } from "@novadeck/wire/client"
import { servePort } from "@novadeck/wire/server"
import { vi } from "vitest"

import { createRunner } from "../index.js"
import { cmdPrints, installShellFiles } from "../shell/install.js"
import type { ShellPaths } from "../shell/scripts.js"
import { describe, expect, it as base } from "../test.js"
import { hostless, ownHome } from "../testing/host.js"
import type { Resources } from "../testing/resources.js"
import { WorkspaceStore } from "../workspaces/store.js"
import { harnesses } from "./registry.js"
import { createHarnesses, locate, type ConnectionChange, type HarnessesOptions } from "./service.js"

const windows = process.platform === "win32"

// Stands in for an agent's `plugin` commands: it records each call and changes the
// agent's own configuration the way the real command does.
const fakeAgent = `
const fs = require("node:fs")
const path = require("node:path")
const [agent, ...args] = process.argv.slice(2)
const home = process.env.HOME
fs.appendFileSync(process.env.FAKE_LOG, JSON.stringify([agent, ...args]) + "\\n")
// pi's version, as a bare semver: another program named pi says none, and is not pi.
if (agent === "pi" && args[0] === "--version") { console.log("1.6.0"); return }
// FAKE_ENV: where it writes the names of the variables it was given.
if (process.env.FAKE_ENV) fs.writeFileSync(process.env.FAKE_ENV, JSON.stringify(Object.keys(process.env)))
// FAKE_HANG: a step that never ends, and leaves a child holding its error output open.
if (process.env.FAKE_HANG && args.join(" ").includes(process.env.FAKE_HANG)) {
  const child = require("node:child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: ["ignore", "ignore", "inherit"] })
  fs.writeFileSync(process.env.FAKE_HANG_PID, String(child.pid))
  setInterval(() => {}, 1000)
  return
}
if (process.env.FAKE_FAIL && args.join(" ").includes(process.env.FAKE_FAIL)) {
  console.error("something went wrong")
  process.exit(1)
}
const command = args.slice(1).filter((arg) => !arg.startsWith("/") && !/^[A-Za-z]:/.test(arg)).join(" ")
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }
if (agent === "claude") {
  const file = path.join(home, ".claude", "settings.json")
  if (command === "install novadeck@novadeck") write(file, JSON.stringify({ enabledPlugins: { "novadeck@novadeck": true } }))
  if (command === "uninstall novadeck@novadeck") write(file, JSON.stringify({ enabledPlugins: {} }))
}
if (agent === "codex") {
  const file = path.join(process.env.CODEX_HOME || path.join(home, ".codex"), "config.toml")
  if (command === "add novadeck@novadeck") write(file, '[plugins."novadeck@novadeck"]\\nenabled = true\\n')
  if (command === "remove novadeck@novadeck") write(file, "")
}
if (agent === "agy") {
  // It copies the plugin folder it installs, as the real one does.
  const folder = path.join(home, ".gemini", "config", "plugins", "novadeck")
  if (command === "install") {
    write(path.join(folder, "plugin.json"), "{}")
    const hooks = path.join(args.at(-1), "hooks.json")
    // FAKE_REWRITE: an agent that changes what it copies.
    if (fs.existsSync(hooks)) write(path.join(folder, "hooks.json"), fs.readFileSync(hooks, "utf8") + (process.env.FAKE_REWRITE ?? ""))
  }
  if (command === "uninstall novadeck") fs.rmSync(folder, { recursive: true, force: true })
}
`

type Fixture = {
  root: string
  home: string
  environment: (env?: NodeJS.ProcessEnv) => NodeJS.ProcessEnv
  /** Where the stand-in agents are on PATH. */
  bin: string
  paths: ShellPaths
  agents: (
    env?: NodeJS.ProcessEnv,
    options?: Partial<HarnessesOptions>,
  ) => ReturnType<typeof createHarnesses>
  calls: () => string[][]
}

const it = base.extend<{ fixture: Fixture }>({
  fixture: async ({ resources }, use) => {
    const root = mkdtempSync(join(tmpdir(), "novadeck-agents-"))
    // The relay copied in may still be reading the registry for a background lookup.
    resources.defer(() =>
      rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }),
    )
    const home = join(root, "home")
    const bin = join(root, "bin")
    mkdirSync(home)
    mkdirSync(bin)
    const script = join(root, "agent.cjs")
    writeFileSync(script, fakeAgent)
    for (const agent of ["claude", "codex", "agy", "opencode", "pi"])
      if (windows)
        writeFileSync(
          join(bin, `${agent}.cmd`),
          `@"${process.execPath}" "${script}" ${agent} %*\r\n`,
        )
      else
        writeFileSync(
          join(bin, agent),
          `#!/bin/sh\nexec "${process.execPath}" "${script}" ${agent} "$@"\n`,
          { mode: 0o755 },
        )
    const log = join(root, "calls.log")
    const paths = await installShellFiles(join(root, "shell"), {
      ...ownHome(root),
      worktrees: join(root, "worktrees"),
    })
    const environment = (env: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv =>
      hostless({
        HOME: home,
        USERPROFILE: home,
        SHELL: "/bin/sh",
        // Only the stand-ins and system tools: a real agent on this machine never runs.
        PATH: windows
          ? [bin, process.env.SystemRoot ? join(process.env.SystemRoot, "System32") : ""].join(
              delimiter,
            )
          : [bin, "/usr/bin", "/bin"].join(delimiter),
        // Agents' homes inside the fixture; an empty one would mean the working directory.
        CLAUDE_CONFIG_DIR: join(home, ".claude"),
        CODEX_HOME: join(home, ".codex"),
        // The host's XDG folders would move opencode's home out of the fixture's: none here.
        XDG_CONFIG_HOME: undefined,
        XDG_DATA_HOME: undefined,
        XDG_STATE_HOME: undefined,
        XDG_CACHE_HOME: undefined,
        FAKE_LOG: log,
        ...env,
      })
    const agents = (env: NodeJS.ProcessEnv = {}, options: Partial<HarnessesOptions> = {}) => {
      const made = createHarnesses(() => Promise.resolve(paths), {
        home,
        env: environment(env),
        // A loss is confirmed by a second read; soon, in tests.
        connectionConfirmMs: 10,
        ...options,
      })
      resources.defer(() => made.close())
      return made
    }
    const calls = () => {
      try {
        return readFileSync(log, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as string[])
      } catch {
        return []
      }
    }
    await use({ root, home, bin, paths, environment, agents, calls })
  },
})

// The events an Antigravity hooks file registers.
const hookEvents = (path: string) =>
  Object.keys((JSON.parse(readFileSync(path, "utf8")) as { novadeck: object }).novadeck)

// A PATH with none of the stand-in agents on it: their programs are not installed.
const withoutAgents = { PATH: "/usr/bin:/bin" }

// What list says of an agent that is not installed: where its installer is run from.
const missing = (agent: string) => ({
  agent,
  available: false,
  connected: false,
  installer: expect.any(String) as unknown as string,
})

const installed = (home: string, ...agents: string[]) => {
  const homes = {
    claude: [".claude"],
    codex: [".codex"],
    agy: [".gemini", "antigravity-cli"],
    opencode: [".local", "share", "opencode"],
    pi: [".pi", "agent"],
  }
  for (const agent of agents)
    mkdirSync(join(home, ...homes[agent as keyof typeof homes]), { recursive: true })
}

// A login shell that ignores SIGTERM, as an interactive one does, and that only the fixture's
// end ends otherwise, as one held by its startup files. It says who it is whole, and goes with
// the test's end whatever happens, even if it never got as far as saying.
const heldShell = (fixture: Fixture, resources: Resources) => {
  const path = join(fixture.home, "slow-shell")
  const pidFile = join(fixture.root, "shell.pid")
  writeFileSync(
    path,
    `#!/bin/sh\ntrap '' TERM\necho $$ > "${pidFile}.new" && mv "${pidFile}.new" "${pidFile}"\nwhile [ -d "${fixture.root}" ]; do sleep 1; done\n`,
    { mode: 0o755 },
  )
  const pid = () => (existsSync(pidFile) ? Number(readFileSync(pidFile, "utf8")) : 0)
  // Never 0, which would signal this process's whole group.
  const signal = (name: NodeJS.Signals | 0): boolean => {
    const each = pid()
    if (!(each > 0)) return false
    try {
      return process.kill(each, name)
    } catch {
      return false
    }
  }
  resources.defer(() => void signal("SIGKILL"))
  return { path, alive: () => signal(0) }
}

describe("agents Novadeck can connect", () => {
  it("are available where their own home exists, or their program is found", async ({
    fixture,
  }) => {
    installed(fixture.home, "codex")
    expect(await fixture.agents(withoutAgents).list()).toEqual([
      missing("claude"),
      { agent: "codex", available: true, connected: false },
      missing("agy"),
      missing("opencode"),
      missing("pi"),
    ])
    // Installed and never run: no home yet, but the program is on PATH.
    expect(await fixture.agents().list()).toEqual([
      { agent: "claude", available: true, connected: false },
      { agent: "codex", available: true, connected: false },
      { agent: "agy", available: true, connected: false },
      { agent: "opencode", available: true, connected: false },
      { agent: "pi", available: true, connected: false },
    ])
  })

  it("tell whether any of them is installed, each one counting alone", async ({ fixture }) => {
    expect(await fixture.agents(withoutAgents).anyInstalled()).toBe(false)
    const agents = ["claude", "codex", "agy", "opencode", "pi"]
    const found = await Promise.all(
      agents.map((agent) => {
        const home = join(fixture.root, `only-${agent}`)
        mkdirSync(home)
        installed(home, agent)
        return createHarnesses(() => Promise.resolve(fixture.paths), {
          home,
          env: fixture.environment({
            ...withoutAgents,
            HOME: home,
            USERPROFILE: home,
            CLAUDE_CONFIG_DIR: join(home, ".claude"),
            CODEX_HOME: join(home, ".codex"),
          }),
          login: false,
        }).anyInstalled()
      }),
    )
    expect(found).toEqual([true, true, true, true, true])
  })

  it.skipIf(windows)(
    "tell an agent installed only on the login shell's PATH, waiting for its lookup",
    async ({ fixture }) => {
      const profile = join(fixture.home, "profile.sh")
      writeFileSync(profile, `sleep 0.3\nexport PATH="${fixture.bin}:$PATH"\n`)
      const agents = fixture.agents({ ...withoutAgents, ENV: profile })
      expect(await agents.anyInstalled()).toBe(true)
    },
  )

  it("name the command that installs each one that is missing, and none once it is there", async ({
    fixture,
  }) => {
    installed(fixture.home, "claude")
    const [claude, codex, antigravity] = await fixture.agents(withoutAgents).list()
    expect(claude).not.toHaveProperty("installer")
    expect(codex?.installer).toBe(harnesses.codex.installer(process.platform))
    expect(antigravity?.installer).toBe(harnesses.agy.installer(process.platform))
    // The line a terminal is opened with passes the protocol's rule for one.
    for (const agent of [codex, antigravity])
      expect(startupCommand.safeParse(agent?.installer).success).toBe(true)
  })

  it.skipIf(windows)(
    "find a program its installer put beside PATH, before the person's PATH knows it",
    async ({ fixture }) => {
      const agents = fixture.agents(withoutAgents)
      expect((await agents.list())[2]).toMatchObject({ agent: "agy", available: false })
      // As `curl … | bash` leaves Antigravity, in the home's own bin.
      mkdirSync(join(fixture.home, ".local", "bin"), { recursive: true })
      copyFileSync(join(fixture.bin, "agy"), join(fixture.home, ".local", "bin", "agy"))
      expect((await agents.list())[2]).toEqual({ agent: "agy", available: true, connected: false })
      // Connecting runs it from there too.
      expect(await agents.set("agy", true)).toMatchObject({ available: true, connected: true })
    },
  )

  it("connect an agent that is installed but has never run, so has no home yet", async ({
    fixture,
  }) => {
    const agents = fixture.agents()
    for (const agent of ["claude", "codex", "agy", "opencode", "pi"] as const)
      // eslint-disable-next-line no-await-in-loop -- Each connects in its turn, as the runner's queue has them.
      expect(await agents.set(agent, true)).toMatchObject({
        agent,
        available: true,
        connected: true,
      })
    expect(fixture.calls()).toContainEqual(["codex", "plugin", "add", "novadeck@novadeck"])
  })

  it.skipIf(windows)(
    "start no login shell to list, even while an agent is missing, unless asked for a fresh look",
    async ({ fixture }) => {
      const shell = join(fixture.home, "login-shell")
      const count = join(fixture.root, "logins")
      // Slow enough that the fresh looks below overlap.
      writeFileSync(
        shell,
        `#!/bin/sh\necho x >> "${count}"\nsleep 0.3\necho __NOVADECK_ENV__\nenv\n`,
        { mode: 0o755 },
      )
      const logins = () =>
        existsSync(count) ? readFileSync(count, "utf8").trim().split("\n").length : 0
      const agents = createHarnesses(() => Promise.resolve(fixture.paths), {
        home: fixture.home,
        env: fixture.environment({ ...withoutAgents, SHELL: shell }),
      })
      // The one lookup made at start, which may still be under way below.
      await vi.waitFor(() => expect(logins()).toBe(1))
      expect((await agents.list())[2]).toMatchObject({ available: false })
      await agents.list()
      await agents.list({ fresh: false })
      expect(logins()).toBe(1)
      // A fresh look reads it again in a shell of its own, never the start's, which may have
      // begun before an install; looks asked for together share that one shell.
      await Promise.all([agents.list({ fresh: true }), agents.list({ fresh: true })])
      expect(logins()).toBe(2)
    },
  )

  it("connect Claude Code through its own plugin commands, from Novadeck's marketplace", async ({
    fixture,
  }) => {
    installed(fixture.home, "claude")
    const agents = fixture.agents()
    expect(await agents.set("claude", true)).toEqual({
      agent: "claude",
      available: true,
      connected: true,
    })
    expect(fixture.calls()).toEqual([
      ["claude", "plugin", "marketplace", "remove", "novadeck"],
      ["claude", "plugin", "marketplace", "add", fixture.paths.plugins.claude],
      ["claude", "plugin", "install", "novadeck@novadeck"],
    ])
    expect(await agents.set("claude", false)).toMatchObject({ connected: false })
    expect(fixture.calls().slice(3)).toEqual([
      ["claude", "plugin", "uninstall", "novadeck@novadeck"],
      ["claude", "plugin", "marketplace", "remove", "novadeck"],
    ])
  })

  it("stop a session Claude Code runs in the background by its job, whether or not it is there", async ({
    fixture,
  }) => {
    installed(fixture.home, "claude")
    const agents = fixture.agents()
    await agents.stopBackground("claude", join(fixture.home, ".claude", "jobs", "ea447efb"))
    expect(fixture.calls()).toEqual([["claude", "stop", "ea447efb"]])
    // The other harnesses run none.
    await agents.stopBackground("codex", "ea447efb")
    expect(fixture.calls()).toHaveLength(1)
  })

  it("connect Codex and Antigravity the same way", async ({ fixture }) => {
    installed(fixture.home, "codex", "agy")
    const agents = fixture.agents()
    await agents.set("codex", true)
    await agents.set("agy", true)
    expect(await agents.list()).toEqual([
      { agent: "claude", available: true, connected: false },
      { agent: "codex", available: true, connected: true },
      { agent: "agy", available: true, connected: true },
      { agent: "opencode", available: true, connected: false },
      { agent: "pi", available: true, connected: false },
    ])
    expect(fixture.calls()).toContainEqual(["codex", "plugin", "add", "novadeck@novadeck"])
    expect(fixture.calls()).toContainEqual(["agy", "plugin", "install", fixture.paths.plugins.agy])
    // Antigravity's status line, which only its settings name, runs Novadeck's hook too.
    const settings = join(fixture.home, ".gemini", "antigravity-cli", "settings.json")
    const statusLine = () =>
      (JSON.parse(readFileSync(settings, "utf8")) as { statusLine?: { command: string } })
        .statusLine
    expect(statusLine()?.command).toContain(
      windows ? "%NOVADECK_HOOK% agy StatusLine" : '"$NOVADECK_HOOK" agy StatusLine',
    )
    await agents.set("agy", false)
    expect((await agents.list())[2]).toMatchObject({ connected: false })
    expect(statusLine()).toBeUndefined()
  })

  it("connects opencode by Novadeck's own marker, running none of its commands and writing nothing of its own", async ({
    fixture,
  }) => {
    installed(fixture.home, "opencode")
    const agents = fixture.agents()
    expect(await agents.set("opencode", true)).toMatchObject({ connected: true })
    expect(existsSync(join(fixture.paths.plugins.opencode, "connected"))).toBe(true)
    // Only its version is asked, for whether Novadeck's plugin works with it.
    expect(fixture.calls()).toEqual([["opencode", "--version"]])
    // Nothing of opencode's own configuration: its plugin loads per launch, through the shim.
    expect(existsSync(join(fixture.home, ".config", "opencode"))).toBe(false)
    expect(await agents.shims()).toContain("opencode")
    expect(await agents.set("opencode", false)).toMatchObject({ connected: false })
    expect(existsSync(join(fixture.paths.plugins.opencode, "connected"))).toBe(false)
    expect(await agents.shims()).not.toContain("opencode")
  })

  it("connects pi by Novadeck's own marker, running none of its commands and writing nothing of its own", async ({
    fixture,
  }) => {
    installed(fixture.home, "pi")
    const agents = fixture.agents()
    expect(await agents.set("pi", true)).toMatchObject({ connected: true })
    expect(existsSync(join(fixture.paths.plugins.pi, "connected"))).toBe(true)
    // Only its version is asked, for whether Novadeck's extension works with it.
    expect(fixture.calls()).toEqual([["pi", "--version"]])
    // Nothing of pi's own files: its extension loads per launch, through the shim's `-e`.
    expect(existsSync(join(fixture.home, ".pi", "agent", "settings.json"))).toBe(false)
    expect(await agents.set("pi", false)).toMatchObject({ connected: false })
    expect(existsSync(join(fixture.paths.plugins.pi, "connected"))).toBe(false)
  })

  it.skipIf(windows)(
    "take no other program named pi for it, such as Ubuntu's, until one says a version",
    async ({ fixture }) => {
      const install = {
        env: { PATH: join(fixture.root, "apt") },
        home: join(fixture.root, "nohome"),
        platform: process.platform,
        plugin: join(fixture.root, "plugin"),
      }
      const program = (folder: string, output: string): string => {
        mkdirSync(join(fixture.root, folder), { recursive: true })
        const path = join(fixture.root, folder, "pi")
        writeFileSync(path, `#!/bin/sh\necho '${output}'\n`, { mode: 0o755 })
        return path
      }
      // Ubuntu's `pi` prints digits of π: it is no pi, however it is named.
      const apt = program("apt", "3.14159265358979")
      expect(await locate("pi", harnesses.pi, install)).toBeUndefined()
      // Another with a version is, and the first on PATH that says one.
      const real = program("real", "1.6.0")
      expect(
        await locate("pi", harnesses.pi, { ...install, env: { PATH: join(fixture.root, "real") } }),
      ).toBe(real)
      expect(apt).not.toBe(real)
    },
  )

  // Novadeck's plugin removed from each agent as another program would, outside Novadeck.
  const removeOutside = (fixture: Fixture, agent: AgentName): void => {
    const { home } = fixture
    if (agent === "claude")
      writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ enabledPlugins: {} }))
    if (agent === "codex") writeFileSync(join(home, ".codex", "config.toml"), "")
    if (agent === "agy")
      rmSync(join(home, ".gemini", "config", "plugins", "novadeck"), { recursive: true })
    if (agent === "opencode") rmSync(join(fixture.paths.plugins.opencode, "connected"))
    if (agent === "pi") rmSync(join(fixture.paths.plugins.pi, "connected"))
  }

  it.for(["claude", "codex", "agy", "opencode", "pi"] as const)(
    "tell of %s's plugin removed outside Novadeck as lost, until it is connected again",
    async (agent, { fixture }) => {
      installed(fixture.home, agent)
      const agents = fixture.agents()
      expect(await agents.set(agent, true)).toMatchObject({ connected: true })
      const changes: ConnectionChange[] = []
      agents.follow((change) => changes.push(change))
      // A look finds nothing changed: nothing is told.
      expect(await agents.connected(agent)).toBe(true)
      expect(changes).toEqual([])
      removeOutside(fixture, agent)
      expect(await agents.connected(agent)).toBe(false)
      expect(changes).toEqual([{ agent, connected: false, lost: true }])
      expect(agents.disconnected(agent)).toBe(true)
      expect((await agents.list()).find((each) => each.agent === agent)).toMatchObject({
        connected: false,
        lost: true,
      })
      // Looked at again, it is told once.
      await agents.connected(agent)
      expect(changes).toHaveLength(1)
      expect(await agents.set(agent, true)).toEqual(
        expect.not.objectContaining({ lost: expect.anything() as unknown }),
      )
      expect(changes.at(-1)).toEqual({ agent, connected: true, lost: false })
      expect(agents.disconnected(agent)).toBe(false)
    },
  )

  it("count no loss where a second read finds the plugin back, as a file caught mid-write", async ({
    fixture,
  }) => {
    installed(fixture.home, "claude")
    const agents = fixture.agents({}, { connectionConfirmMs: 200 })
    await agents.set("claude", true)
    const changes: ConnectionChange[] = []
    agents.follow((change) => changes.push(change))
    const settings = join(fixture.home, ".claude", "settings.json")
    const whole = readFileSync(settings, "utf8")
    writeFileSync(settings, whole.slice(0, 5))
    setTimeout(() => writeFileSync(settings, whole), 20)
    expect(await agents.connected("claude")).toBe(true)
    // A list that reads it half written asks for that confirmation, and counts nothing itself.
    writeFileSync(settings, whole.slice(0, 5))
    setTimeout(() => writeFileSync(settings, whole), 20)
    expect((await agents.list()).find((each) => each.agent === "claude")?.lost).toBeUndefined()
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(changes).toEqual([])
    expect(agents.disconnected("claude")).toBe(false)
  })

  it("never count Novadeck's own disconnect, or its reinstall, as lost", async ({ fixture }) => {
    installed(fixture.home, "claude")
    const agents = fixture.agents()
    await agents.set("claude", true)
    await agents.connected("claude")
    const changes: ConnectionChange[] = []
    agents.follow((change) => changes.push(change))
    expect(await agents.set("claude", false)).toEqual(
      expect.not.objectContaining({ lost: expect.anything() as unknown }),
    )
    expect(changes).toEqual([{ agent: "claude", connected: false, lost: false }])
    await agents.connected("claude")
    expect(changes).toHaveLength(1)
  })

  it("count an agent whose sleepers can't be woken as lost, though no look saw it connected", async ({
    fixture,
  }) => {
    installed(fixture.home, "codex")
    const agents = fixture.agents()
    const changes: ConnectionChange[] = []
    agents.follow((change) => changes.push(change))
    agents.strand("codex")
    agents.strand("codex")
    expect(changes).toEqual([{ agent: "codex", connected: false, lost: true }])
    expect((await agents.list()).find((each) => each.agent === "codex")).toMatchObject({
      lost: true,
    })
    // The person's own disconnect ends it too.
    await agents.set("codex", false)
    expect(changes.at(-1)).toEqual({ agent: "codex", connected: false, lost: false })
    expect((await agents.list()).find((each) => each.agent === "codex")?.lost).toBeUndefined()
  })

  it("look at each agent's connection every few seconds while someone follows", async ({
    fixture,
  }) => {
    installed(fixture.home, "claude")
    const agents = fixture.agents({}, { connectionPollMs: 20 })
    await agents.set("claude", true)
    const changes: ConnectionChange[] = []
    agents.follow((change) => changes.push(change))
    removeOutside(fixture, "claude")
    await vi.waitFor(() =>
      expect(changes).toEqual([{ agent: "claude", connected: false, lost: true }]),
    )
  })

  it("names Antigravity among the shimmed agents on Windows, with the cmd.exe pass-through or not", async ({
    fixture,
  }) => {
    installed(fixture.home, "agy")
    await fixture.agents().set("agy", true)
    const onWindows = (cmdShimDir?: string) =>
      createHarnesses(() => Promise.resolve({ ...fixture.paths, cmdShimDir }), {
        home: fixture.home,
        env: fixture.environment(),
        platform: "win32",
      })
    expect(await onWindows("C:\\NOVADE~1\\shell\\agy-cmd").shims()).toEqual(["agy"])
    // Every session takes Novadeck's tools through it.
    expect(await onWindows().shims()).toEqual(["agy"])
  })

  it("install the plugin again where an agent's own copy of it differs from Novadeck's", async ({
    fixture,
  }) => {
    installed(fixture.home, "agy", "codex")
    const agents = fixture.agents()
    // Not connected yet: nothing to refresh.
    expect(await agents.refresh()).toEqual([])
    await agents.set("agy", true)
    const copy = join(fixture.home, ".gemini", "config", "plugins", "novadeck", "hooks.json")
    const ours = join(fixture.paths.plugins.agy, "hooks.json")
    expect(readFileSync(copy, "utf8")).toBe(readFileSync(ours, "utf8"))
    // Its copy matches: no command runs.
    const before = fixture.calls().length
    expect(await agents.refresh()).toEqual([])
    expect(fixture.calls()).toHaveLength(before)
    // Novadeck renders its hooks otherwise now, as where cmd prints first.
    writeFileSync(ours, '{"novadeck":{}}')
    expect(await agents.refresh()).toEqual(["agy"])
    expect(fixture.calls().slice(before)).toContainEqual([
      "agy",
      "plugin",
      "install",
      fixture.paths.plugins.agy,
    ])
    expect(readFileSync(copy, "utf8")).toBe('{"novadeck":{}}')
    expect(await agents.refresh()).toEqual([])
  })

  // Windows CI's quirks job sets an AutoRun that prints (NOVADECK_TEST_CMD_AUTORUN=1), which
  // no test may on a developer's machine.
  it.runIf(process.platform === "win32" && process.env.NOVADECK_TEST_CMD_AUTORUN === "1")(
    "take PreToolUse out of a connected Antigravity's copy where cmd prints before every command",
    async ({ fixture }) => {
      expect(await cmdPrints()).toBe("prints")
      installed(fixture.home, "agy")
      const agents = fixture.agents()
      expect(hookEvents(join(fixture.paths.plugins.agy, "hooks.json"))).not.toContain("PreToolUse")
      // Connected before cmd printed: its copy still has Antigravity ask Novadeck first.
      await agents.set("agy", true)
      const copy = join(fixture.home, ".gemini", "config", "plugins", "novadeck", "hooks.json")
      const asking = agy
        .files("win32", { mcp: { command: "mcp" } })
        .find(({ path }) => path === "hooks.json")!.content
      writeFileSync(copy, asking)
      expect(hookEvents(copy)).toContain("PreToolUse")
      expect(await agents.refresh()).toEqual(["agy"])
      expect(hookEvents(copy)).not.toContain("PreToolUse")
    },
  )

  it("tell the folders every harness keeps for itself, as the environment moves them", async ({
    fixture,
  }) => {
    const bookkeeping = await fixture.agents().bookkeeping()
    expect(bookkeeping).toContain(join(fixture.home, ".claude", "plans"))
    expect(bookkeeping).toContain(join(fixture.home, ".codex", "memories"))
    expect(bookkeeping).toContain(join(fixture.home, ".gemini", "antigravity-cli", "brain"))
    // Not the homes whole: a skill or a setting there is the person's work.
    expect(bookkeeping).not.toContain(join(fixture.home, ".claude"))
    const moved = join(fixture.root, "moved")
    const elsewhere = await fixture
      .agents({ CLAUDE_CONFIG_DIR: moved, CODEX_HOME: join(moved, "codex") })
      .bookkeeping()
    expect(elsewhere).toContain(join(moved, "plans"))
    expect(elsewhere).toContain(join(moved, "codex", "sessions"))
  })

  it("never undo a disconnect asked for before the refresh looked", async ({ fixture }) => {
    installed(fixture.home, "agy")
    const agents = fixture.agents()
    await agents.set("agy", true)
    writeFileSync(join(fixture.paths.plugins.agy, "hooks.json"), '{"novadeck":{}}')
    // The person turns it off as Novadeck starts: their change goes first.
    const off = agents.set("agy", false)
    const refreshed = agents.refresh()
    await off
    expect(await refreshed).toEqual([])
    expect(await agents.connected("agy")).toBe(false)
  })

  it("finish at the next start a reinstall a quit cut short, unless disconnected since", async ({
    fixture,
  }) => {
    installed(fixture.home, "agy")
    const agents = fixture.agents()
    const marker = `${fixture.paths.plugins.agy}.reinstalling`
    // Uninstalled, not installed again yet: it looks disconnected.
    writeFileSync(marker, "")
    expect(await agents.connected("agy")).toBe(false)
    expect(await agents.refresh()).toEqual(["agy"])
    expect(await agents.connected("agy")).toBe(true)
    expect(existsSync(marker)).toBe(false)
    // A disconnect the person asks for takes the mark away with it.
    writeFileSync(marker, "")
    await agents.set("agy", false)
    expect(existsSync(marker)).toBe(false)
    expect(await agents.refresh()).toEqual([])
    expect(await agents.connected("agy")).toBe(false)
  })

  it("try a reinstall that fails only once, not again at every start", async ({ fixture }) => {
    installed(fixture.home, "agy")
    const agents = fixture.agents({ FAKE_FAIL: "plugin install" })
    const marker = `${fixture.paths.plugins.agy}.reinstalling`
    writeFileSync(marker, "")
    expect(await agents.refresh()).toEqual([])
    expect(existsSync(marker)).toBe(false)
    const tried = fixture.calls().length
    expect(await agents.refresh()).toEqual([])
    expect(fixture.calls()).toHaveLength(tried)
  })

  it("drop an unfinished reinstall for an agent uninstalled since", async ({ fixture }) => {
    const agents = fixture.agents()
    const marker = `${fixture.paths.plugins.agy}.reinstalling`
    // Antigravity's home is gone: the mark goes, and nothing is installed.
    writeFileSync(marker, "")
    expect(await agents.refresh()).toEqual([])
    expect(existsSync(marker)).toBe(false)
    expect(fixture.calls()).toEqual([])
  })

  it("say so where the agent's copy still differs once installed again", async ({ fixture }) => {
    installed(fixture.home, "agy")
    const agents = fixture.agents({ FAKE_REWRITE: " " })
    await agents.set("agy", true)
    const logged = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      expect(await agents.refresh()).toEqual(["agy"])
      expect(logged).toHaveBeenCalledWith(expect.stringContaining("its copy still differs"))
    } finally {
      logged.mockRestore()
    }
  })

  it.skipIf(windows)(
    "find an agent home the login shell moves, as a desktop-launched app would not",
    async ({ fixture }) => {
      const moved = join(fixture.home, "codex-elsewhere")
      mkdirSync(moved)
      // sh reads $ENV when interactive, as bash and zsh read their rc files.
      const profile = join(fixture.home, "profile.sh")
      writeFileSync(profile, `export CODEX_HOME="${moved}"\n`)
      const agents = fixture.agents({ ENV: profile })
      // Connecting waits for the login environment; listing uses it once known.
      expect(await agents.set("codex", true)).toMatchObject({ available: true, connected: true })
      expect(readFileSync(join(moved, "config.toml"), "utf8")).toContain("novadeck@novadeck")
      expect((await agents.list())[1]).toEqual({ agent: "codex", available: true, connected: true })
    },
  )

  it.skipIf(windows)(
    "tell where the login shell moves a tool's logins, once it answered",
    async ({ fixture }) => {
      const moved = join(fixture.home, "gh-elsewhere")
      const profile = join(fixture.home, "profile.sh")
      writeFileSync(
        profile,
        [
          `export GH_CONFIG_DIR="${moved}"`,
          `export KUBECONFIG="${moved}"`,
          // In lower case, as npm reads its own.
          `export npm_config_userconfig="${moved}"`,
          "export UNRELATED=1",
          "",
        ].join("\n"),
      )
      const own = join(fixture.home, "kube-own")
      const agents = fixture.agents({ ENV: profile, GH_CONFIG_DIR: undefined, KUBECONFIG: own })
      // The app's own until the shell answers.
      expect(agents.environment().GH_CONFIG_DIR).toBeUndefined()
      await expect.poll(() => agents.environment().GH_CONFIG_DIR, { timeout: 10_000 }).toBe(moved)
      expect(agents.environment()).toMatchObject({
        KUBECONFIG: moved,
        npm_config_userconfig: moved,
      })
      expect(agents.environment().UNRELATED).toBeUndefined()
      // Agents' own commands keep the app's values of the tools' variables, as before.
      const install = await agents.install("codex")
      expect(install?.env.KUBECONFIG).toBe(own)
      expect(install?.env.GH_CONFIG_DIR).toBeUndefined()
      expect(install?.env.npm_config_userconfig).toBeUndefined()
    },
  )

  it.skipIf(windows)(
    "keep the environment they are given as it is when told not to read the login shell's",
    async ({ fixture }) => {
      installed(fixture.home, "codex")
      const moved = join(fixture.home, "codex-elsewhere")
      mkdirSync(moved)
      const profile = join(fixture.home, "profile.sh")
      writeFileSync(profile, `export CODEX_HOME="${moved}"\n`)
      const agents = createHarnesses(() => Promise.resolve(fixture.paths), {
        home: fixture.home,
        env: fixture.environment({ ENV: profile }),
        login: false,
      })
      expect(await agents.set("codex", true)).toMatchObject({ available: true, connected: true })
      expect(readFileSync(join(fixture.home, ".codex", "config.toml"), "utf8")).toContain(
        "novadeck@novadeck",
      )
      expect(existsSync(join(moved, "config.toml"))).toBe(false)
    },
  )

  it.skipIf(windows)(
    "do not wait on a background job the login shell's startup files leave running",
    async ({ fixture }) => {
      installed(fixture.home, "claude")
      const shell = join(fixture.home, "slow-shell")
      writeFileSync(shell, '#!/bin/sh\nsleep 30 &\nexec /bin/sh "$@"\n', { mode: 0o755 })
      const started = Date.now()
      await fixture.agents({ SHELL: shell }).set("claude", true)
      expect(Date.now() - started).toBeLessThan(10_000)
    },
  )

  it.skipIf(windows)(
    "end the login shell's lookup when the runner can't be built",
    async ({ fixture, resources }) => {
      const shell = heldShell(fixture, resources)
      expect(() =>
        createRunner({
          database: join(fixture.root, "workspace.sqlite"),
          terminals: { maxRetained: 0 },
          agents: { home: fixture.home, env: fixture.environment({ SHELL: shell.path }) },
        }),
      ).toThrow(RangeError)
      // The build fails within moments of the spawn, which may be before the shell can say
      // who it is: long after, none that did may still be there.
      await new Promise((resolve) => setTimeout(resolve, 1_000))
      await vi.waitFor(() => expect(shell.alive()).toBe(false), { timeout: 5_000 })
    },
  )

  it.skipIf(windows)(
    "end a login shell its startup files hold when closed",
    async ({ fixture, resources }) => {
      const shell = heldShell(fixture, resources)
      const agents = createHarnesses(() => Promise.resolve(fixture.paths), {
        home: fixture.home,
        env: fixture.environment({ SHELL: shell.path }),
      })
      await vi.waitFor(() => expect(shell.alive()).toBe(true), { timeout: 10_000 })
      await agents.close()
      await vi.waitFor(() => expect(shell.alive()).toBe(false), { timeout: 5_000 })
    },
  )

  it.skipIf(windows)(
    "end a login shell that outlives its time limit",
    async ({ fixture, resources }) => {
      const shell = heldShell(fixture, resources)
      const agents = createHarnesses(() => Promise.resolve(fixture.paths), {
        home: fixture.home,
        env: fixture.environment({ SHELL: shell.path }),
        loginTimeoutMs: 1_000,
      })
      resources.defer(() => agents.close())
      await new Promise((resolve) => setTimeout(resolve, 1_000))
      await vi.waitFor(() => expect(shell.alive()).toBe(false), { timeout: 5_000 })
    },
  )

  it("run no plugin commands of a refresh when the runner can't be built", async ({
    fixture,
    resources,
  }) => {
    installed(fixture.home, "agy")
    await fixture.agents().set("agy", true)
    // A copy that differs from Novadeck's: a runner that starts installs the plugin again.
    const copy = join(fixture.home, ".gemini", "config", "plugins", "novadeck", "hooks.json")
    writeFileSync(copy, '{"novadeck":{}}')
    const before = fixture.calls().length
    const options = (name: string) => ({
      database: join(fixture.root, `${name}.sqlite`),
      shell: join(fixture.root, name),
      agents: { home: fixture.home, env: fixture.environment(), login: false },
    })
    const failed = options("failed")
    expect(() => createRunner({ ...failed, terminals: { maxRetained: 0 } })).toThrow(RangeError)
    await vi.waitFor(() => expect(existsSync(join(failed.shell, "plugins", "agy"))).toBe(true), {
      timeout: 5_000,
    })
    await new Promise((resolve) => setTimeout(resolve, 1_000))
    expect(fixture.calls()).toHaveLength(before)
    // The same runner, built, does: what was left undone above is what the runner stopped.
    const built = options("built")
    const runner = createRunner(built)
    resources.defer(() => runner.close())
    const mark = `${join(built.shell, "plugins", "agy")}.reinstalling`
    await vi.waitFor(
      () => {
        expect(fixture.calls().length).toBeGreaterThan(before)
        expect(existsSync(mark)).toBe(false)
      },
      { timeout: 10_000 },
    )
  })

  it.skipIf(windows)(
    "connect Claude Code's local install, which only an alias names",
    async ({ fixture }) => {
      installed(fixture.home, "claude")
      const local = join(fixture.home, ".claude", "local")
      mkdirSync(local)
      const script = readFileSync(join(fixture.bin, "claude"), "utf8")
      writeFileSync(join(local, "claude"), script, { mode: 0o755 })
      rmSync(join(fixture.bin, "claude"))
      expect(await fixture.agents().set("claude", true)).toMatchObject({ connected: true })
    },
  )

  it("give up on a step that outlives its time, ending all it started, and go on with the next change", async ({
    fixture,
  }) => {
    installed(fixture.home, "claude")
    const pidFile = join(fixture.root, "hung.pid")
    const agents = createHarnesses(() => Promise.resolve(fixture.paths), {
      home: fixture.home,
      env: fixture.environment({ FAKE_HANG: "plugin install", FAKE_HANG_PID: pidFile }),
      login: false,
      timeoutMs: 500,
    })
    const started = Date.now()
    const connecting = agents.set("claude", true)
    // Queued behind the step that hangs.
    const disconnecting = agents.set("claude", false)
    await expect(connecting).rejects.toMatchObject({
      code: "AGENT_SETUP_FAILED",
      message: expect.stringContaining("took longer"),
    })
    expect(Date.now() - started).toBeLessThan(5_000)
    await expect(disconnecting).resolves.toMatchObject({ connected: false })
    // The child the hung step left holding its output ends with it.
    const pid = Number(readFileSync(pidFile, "utf8"))
    const alive = () => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    }
    await vi.waitFor(() => expect(alive()).toBe(false), { timeout: 5_000 })
  })

  it("never hand the runner's token or an agent session's markers to an agent's commands or the login shell", async ({
    fixture,
  }) => {
    installed(fixture.home, "claude")
    const seen = join(fixture.root, "env.json")
    const shellSeen = join(fixture.root, "shell-env.txt")
    const shell = join(fixture.home, "recording-shell")
    writeFileSync(shell, `#!/bin/sh\nenv > "${shellSeen}"\nexec /bin/sh "$@"\n`, { mode: 0o755 })
    const agents = fixture.agents({
      FAKE_ENV: seen,
      NOVADECK_TOKEN: "x".repeat(32),
      CLAUDECODE: "1",
      ...(!windows && { SHELL: shell }),
    })
    await agents.set("claude", true)
    const names = JSON.parse(readFileSync(seen, "utf8")) as string[]
    expect(names).toContain("FAKE_LOG")
    expect(names.map((name) => name.toUpperCase())).not.toContain("NOVADECK_TOKEN")
    expect(names).not.toContain("CLAUDECODE")
    if (windows) return
    const shellEnv = readFileSync(shellSeen, "utf8")
    expect(shellEnv).toContain("FAKE_LOG=")
    expect(shellEnv).not.toContain("NOVADECK_TOKEN")
  })

  it("leave an agent whose settings can't be changed as it was, disconnected or connected", async ({
    fixture,
  }) => {
    installed(fixture.home, "agy")
    const settings = join(fixture.home, ".gemini", "antigravity-cli", "settings.json")
    writeFileSync(settings, "{ not json")
    const agents = fixture.agents()
    await expect(agents.set("agy", true)).rejects.toMatchObject({
      code: "AGENT_SETUP_FAILED",
      message: expect.stringContaining("not valid settings"),
    })
    // Its plugin went in, and out again: not connected without its status line.
    expect(fixture.calls().at(-1)).toEqual(["agy", "plugin", "uninstall", "novadeck"])
    expect((await agents.list())[2]).toMatchObject({ connected: false })
    // Connected before, as a refresh finds it, it stays connected.
    writeFileSync(settings, "{}")
    await agents.set("agy", true)
    writeFileSync(settings, "{ not json")
    await expect(agents.set("agy", true)).rejects.toMatchObject({ code: "AGENT_SETUP_FAILED" })
    expect((await agents.list())[2]).toMatchObject({ connected: true })
  })

  it("say why an agent could not be connected", async ({ fixture }) => {
    installed(fixture.home, "claude")
    await expect(
      fixture.agents({ FAKE_FAIL: "install" }).set("claude", true),
    ).rejects.toMatchObject({
      code: "AGENT_SETUP_FAILED",
      message: expect.stringContaining("something went wrong"),
    })
    await expect(fixture.agents(withoutAgents).set("codex", true)).rejects.toMatchObject({
      code: "AGENT_SETUP_FAILED",
    })
  })
})

// The runner's shells run bash with the fixture's home and stand-ins, as elsewhere here.
describe.skipIf(windows)("resuming an agent's saved session", () => {
  it("happens only while the agent is connected, and disconnecting forgets it", async ({
    fixture,
    resources,
  }) => {
    installed(fixture.home, "claude")
    const database = join(fixture.root, "data", "workspace.sqlite")
    const [before, after] = [randomUUID(), randomUUID()]
    const saved = new WorkspaceStore(database)
    resources.defer(() => saved.close())
    const project = await saved.createProject({ id: randomUUID(), name: "P", cwd: fixture.home })
    const session = saved.createSession({ id: randomUUID(), projectId: project.id, name: "S" })
    for (const [id, sessionId] of [
      [before, "before-connecting"],
      [after, "after-connecting"],
    ] as const)
      saved.saveTerminal({
        id,
        sessionId: session.id,
        cwd: fixture.home,
        agents: { claude: { sessionId, seq: 1 } },
        promptedAt: null,
        handle: id === before ? "moth" : "fox",
        naming: { person: null, opener: null, murmur: null, own: null, summary: null },
        openedBy: null,
        ledBy: null,
        command: null,
        lastProgram: null,
        work: null,
      })
    const runner = createRunner({
      database,
      shell: join(fixture.root, "data", "shell"),
      agents: { home: fixture.home, env: fixture.environment() },
      terminals: { shell: "/bin/bash", env: fixture.environment() },
    })
    resources.defer(() => runner.close())
    const { port1, port2 } = new MessageChannel()
    servePort(runner.sessions, port1)
    const client = await connectRunner(messagePort(() => Promise.resolve(port2)))
    resources.defer(() => client.close())
    const restore = (id: string) =>
      client.terminals.create({
        id,
        sessionId: session.id,
        cols: 80,
        rows: 24,
        restore: true,
        resume: "claude",
      })

    await restore(before)
    await client.agents.set("claude", true)
    await restore(after)
    // A connected Claude Code runs through Novadeck's shim, which adds its status line.
    const resumed = (id: string) =>
      fixture
        .calls()
        .some((call) => call[0] === "claude" && call.slice(-2).join(" ") === `--resume ${id}`)
    await expect.poll(() => resumed("after-connecting"), { timeout: 10_000 }).toBe(true)
    // By now the first shell is long at its prompt, where it would have resumed.
    expect(resumed("before-connecting")).toBe(false)
    await client.agents.set("claude", false)
    expect(saved.terminal(after)?.agents).toEqual({})
  })

  it("waits for an agent lost outside Novadeck, tells clients, and wakes its sleeper once connected", async ({
    fixture,
    resources,
  }) => {
    installed(fixture.home, "claude")
    const database = join(fixture.root, "data", "workspace.sqlite")
    const id = randomUUID()
    const saved = new WorkspaceStore(database)
    resources.defer(() => saved.close())
    const project = await saved.createProject({ id: randomUUID(), name: "P", cwd: fixture.home })
    const session = saved.createSession({ id: randomUUID(), projectId: project.id, name: "S" })
    // Asleep in a turn the stop cut short, which the person is asked about at the start.
    saved.saveTerminal({
      id,
      sessionId: session.id,
      cwd: fixture.home,
      agents: { claude: { sessionId: "cut-short", seq: 1, turn: "running" } },
      promptedAt: null,
      handle: "moth",
      naming: { person: null, opener: null, murmur: null, own: null, summary: null },
      openedBy: null,
      ledBy: null,
      command: null,
      lastProgram: "claude",
      work: null,
    })
    const runner = createRunner({
      database,
      shell: join(fixture.root, "data", "shell"),
      agents: { home: fixture.home, env: fixture.environment() },
      terminals: { shell: "/bin/bash", env: fixture.environment() },
    })
    resources.defer(() => runner.close())
    const { port1, port2 } = new MessageChannel()
    servePort(runner.sessions, port1)
    const client = await connectRunner(messagePort(() => Promise.resolve(port2)))
    resources.defer(() => client.close())
    const watch = client.agents.watch()
    resources.defer(async () => void (await watch.return?.()))
    const claude = (list: readonly AgentIntegration[]) =>
      list.find((each) => each.agent === "claude")
    // Claude Code isn't connected: the sleeper can't be woken, so it counts as lost.
    await expect
      .poll(async () => claude(await client.agents.list())?.lost, { timeout: 10_000 })
      .toBe(true)
    const listed = await client.terminals.list({ sessionId: session.id })
    expect(listed.find((each) => each.id === id)).toMatchObject({ sleeping: true })
    let seen = await watch.next()
    while (claude(seen.value ?? [])?.lost !== true)
      // eslint-disable-next-line no-await-in-loop -- Each value of the feed, in turn.
      seen = await watch.next()
    // The person says it carries on: it waits for its agent to be connected.
    const wakes = client.terminals.wakes()
    resources.defer(async () => void (await wakes.return?.()))
    expect((await wakes.next()).value).toEqual([
      { terminalId: id, agent: "claude", why: "running" },
    ])
    await client.terminals.answerWakes({ terminalIds: [id], wake: true })
    expect((await wakes.next()).value).toEqual([])
    await client.agents.set("claude", true)
    seen = await watch.next()
    expect(claude(seen.value ?? [])).toMatchObject({ connected: true })
    expect(claude(seen.value ?? [])?.lost).toBeUndefined()
    // Connected again, the runner wakes it itself, resuming its session.
    await expect
      .poll(
        () =>
          fixture
            .calls()
            .some(
              (call) => call[0] === "claude" && call.slice(-2).join(" ") === "--resume cut-short",
            ),
        { timeout: 20_000 },
      )
      .toBe(true)
  })

  it("lists the models an agent starts with, as its harness tells them", async ({ fixture }) => {
    mkdirSync(join(fixture.home, ".claude"), { recursive: true })
    const agents = fixture.agents()
    expect((await agents.models("claude")).map(({ id }) => id)).toContain("opus")
    // Codex's are the ones its own cache lists.
    mkdirSync(join(fixture.home, ".codex"), { recursive: true })
    writeFileSync(
      join(fixture.home, ".codex", "models_cache.json"),
      JSON.stringify({
        models: [
          {
            slug: "gpt-x",
            visibility: "list",
            supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }],
          },
        ],
      }),
    )
    expect(await agents.models("codex")).toEqual([{ id: "gpt-x", efforts: ["low", "high"] }])
  })

  it("lists none for an agent that isn't installed, or whose list can't be read", async ({
    fixture,
  }) => {
    const agents = fixture.agents(withoutAgents)
    expect(await agents.models("claude")).toEqual([])
    mkdirSync(join(fixture.home, ".codex"), { recursive: true })
    writeFileSync(join(fixture.home, ".codex", "models_cache.json"), "{ not json")
    expect(await agents.models("codex")).toEqual([])
  })
})
