import { execFile } from "node:child_process"
import { existsSync, statSync } from "node:fs"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { connect, createServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { connectRunner } from "@novadeck/runner-client"
import { messagePort } from "@novadeck/wire/client"
import { servePort } from "@novadeck/wire/server"
import { vi } from "vitest"

import { createRunner } from "../runner.js"
import { shellPaths } from "../shell/scripts.js"
import { describe, expect, it } from "../test.js"
import { poolRelay } from "../testing/relay.js"
import type { Resources } from "../testing/resources.js"
import { listenForCommands, type RunCommand } from "./listen.js"

const listening = async (resources: Resources, run: RunCommand, readMs?: number) => {
  const listener = await listenForCommands(run, readMs === undefined ? {} : { readMs })
  resources.defer(() => listener.close())
  return listener
}

// What the socket answers `text` with, until it ends.
const answer = (endpoint: string, text: string): Promise<string> =>
  new Promise((resolve, reject) => {
    let said = ""
    const socket = connect(endpoint, () => socket.write(text))
    socket.setEncoding("utf8")
    socket.on("data", (chunk: string) => {
      said += chunk
    })
    socket.on("close", () => resolve(said))
    socket.on("error", reject)
  })

describe("the command's socket", () => {
  it("runs a command's line, answering each line as it comes and the code last", async ({
    resources,
  }) => {
    const { endpoint } = await listening(resources, async (args, out) => {
      out(`ran ${args.join("+")}`)
      return 3
    })
    expect(await answer(endpoint, '{"command":1,"args":["join","a b"]}\n')).toBe(
      '{"out":"ran join+a b"}\n{"exit":3}\n',
    )
  })

  it("fails a command it can't read or that broke, without saying what broke", async ({
    resources,
  }) => {
    const run = vi.fn<RunCommand>().mockRejectedValue(new Error("secret detail"))
    const { endpoint } = await listening(resources, run)
    for (const line of ["not json", '{"command":2,"args":[]}', '{"command":1}'])
      // eslint-disable-next-line no-await-in-loop -- One connection after another.
      expect(await answer(endpoint, `${line}\n`)).toContain('{"exit":1}')
    expect(run).not.toHaveBeenCalled()
    const broken = await answer(endpoint, '{"command":1,"args":["invite"]}\n')
    expect(broken).toContain('{"exit":1}')
    expect(broken).not.toContain("secret")
  })

  it("lets go of a connection that says nothing", async ({ resources }) => {
    const { endpoint } = await listening(resources, async () => 0, 50)
    expect(await answer(endpoint, "")).toBe("")
  })

  it.skipIf(process.platform === "win32")(
    "is in a folder only its owner opens, gone once closed",
    async () => {
      const listener = await listenForCommands(async () => 0)
      const folder = dirname(listener.endpoint)
      expect(statSync(folder).mode & 0o777).toBe(0o700)
      await listener.close()
      expect(existsSync(folder)).toBe(false)
    },
  )
})

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })

// A desktop app's runner named `name` with Machines on, its window's connection, and `novadeck`
// as its terminals have it: the shim the runner wrote, starting the real relay.
const desktop = async (resources: Resources, name: string, relay: string) => {
  const folder = await mkdtemp(join(tmpdir(), "novadeck command-"))
  // On Windows the runner may still be writing its shell files as it closes.
  resources.defer(() =>
    rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }),
  )
  const shell = join(folder, "shell")
  const runner = createRunner({
    database: join(folder, "workspace.sqlite"),
    shell,
    name,
    listen: {},
    // Never Novadeck's own, which a runner uses where none is named.
    tunnel: { relay },
  })
  let closed: Promise<void> | undefined
  const close = () => (closed ??= runner.close())
  resources.defer(close)
  const { port1, port2 } = new MessageChannel()
  resources.defer(servePort(runner.sessions, port1))
  const app = await connectRunner(messagePort(port2), { retryDelay: () => 20 })
  resources.defer(() => app.close())
  await app.preferences.set("machines", "true", "app")
  const windows = process.platform === "win32"
  const file = join(shellPaths(shell).command, windows ? "novadeck.cmd" : "novadeck")
  const novadeck = (...args: string[]) =>
    new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
      execFile(
        windows ? `"${file}"` : file,
        windows ? args.map((arg) => `"${arg}"`) : args,
        // Without the person's own PATH, which may hold an installed novadeck.
        { shell: windows, ...(!windows && { env: { PATH: "/usr/bin:/bin" } }) },
        (error, stdout, stderr) =>
          resolve({ code: error ? Number(error.code) : 0, stdout, stderr }),
      )
    })
  await vi.waitFor(
    async () => {
      expect(existsSync(file)).toBe(true)
      expect(JSON.parse(await readFile(join(folder, "runner.json"), "utf8"))).toHaveProperty(
        "commands",
      )
    },
    { timeout: 10_000, interval: 20 },
  )
  return { app, close, novadeck }
}

describe("novadeck in a desktop app's terminal", () => {
  it("makes an invite another desktop joins with its own command, or from its window", async ({
    resources,
  }) => {
    const { url: relay } = await poolRelay(resources)
    const laptop = await desktop(resources, "laptop", relay)
    // No address yet: said, with where it's set.
    const early = await laptop.novadeck("invite", "--direct")
    expect(early).toMatchObject({ code: 1 })
    expect(early.stdout).toContain('Set up "Direct access to this computer"')
    const port = await freePort()
    await laptop.app.listener.set({ url: `http://127.0.0.1:${port}`, port })

    const invited = async () => {
      const { code, stdout } = await laptop.novadeck("invite")
      expect(code).toBe(0)
      return stdout.trimEnd().split(/\r?\n/).at(-1)!
    }
    const first = await invited()
    const tower = await desktop(resources, "tower", relay)
    expect(await tower.novadeck("join", first)).toMatchObject({
      code: 0,
      stdout: expect.stringContaining("Linked to laptop."),
    })
    // A code works once.
    const mini = await desktop(resources, "mini", relay)
    expect(await mini.novadeck("join", first)).toMatchObject({
      code: 1,
      stdout: expect.stringContaining("That invite was refused"),
    })
    const second = await invited()
    const at = second.lastIndexOf("#")
    await mini.app.machines.join(second.slice(0, at), second.slice(at + 1))
    await vi.waitFor(
      async () => {
        const linked = await laptop.app.machines.list()
        expect(linked.map(({ name, state }) => [name, state]).toSorted()).toEqual([
          ["mini", "connected"],
          ["tower", "connected"],
        ])
      },
      { timeout: 10_000, interval: 50 },
    )
  }, 60_000)

  it("links through the relay where neither has an address, with nothing set up", async ({
    resources,
  }) => {
    const { url: relay } = await poolRelay(resources)
    const laptop = await desktop(resources, "laptop", relay)
    const tower = await desktop(resources, "tower", relay)
    const { code, stdout } = await laptop.novadeck("invite")
    expect(code, stdout).toBe(0)
    expect(await tower.novadeck("join", stdout.trimEnd().split(/\r?\n/).at(-1)!)).toMatchObject({
      code: 0,
      stdout: expect.stringContaining("Linked to laptop."),
    })
    await vi.waitFor(
      async () =>
        expect(
          [...(await laptop.app.machines.list()), ...(await tower.app.machines.list())].map(
            ({ state }) => state,
          ),
        ).toEqual(["connected", "connected"]),
      { timeout: 10_000, interval: 50 },
    )
  }, 60_000)

  it("says Novadeck isn't running once it has quit, and shows help with no command", async ({
    resources,
  }) => {
    const { url: relay } = await poolRelay(resources)
    const { novadeck, close } = await desktop(resources, "laptop", relay)
    expect(await novadeck()).toMatchObject({
      code: 0,
      stdout: expect.stringContaining("novadeck <command>"),
    })
    await close()
    expect(await novadeck("invite")).toMatchObject({
      code: 1,
      stderr: expect.stringContaining("Novadeck isn't running."),
    })
  }, 30_000)
})
