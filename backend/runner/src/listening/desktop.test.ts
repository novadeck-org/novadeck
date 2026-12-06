import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { createServer, type Server } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { connectRunner, type Runner } from "@novadeck/runner-client"
import { messagePort, websocket } from "@novadeck/wire/client"
import { servePort } from "@novadeck/wire/server"
import { vi } from "vitest"
import { WebSocket } from "ws"

import { readRunnerFile } from "../runner-lock.js"
import { createRunner } from "../runner.js"
import { startServer } from "../server.js"
import { describe, expect, it } from "../test.js"
import type { Resources } from "../testing/resources.js"

// A desktop app's runner, served to its window over a port as the app serves it, letting other
// devices reach it once the person turns its listener on (architecture/runner-service.md, "Step
// 2"): a page signs in through it as through a server's, and another desktop links to it.

const fast = { retryDelay: () => 20 }

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })

const policy = "default-src 'self'; script-src 'self'; connect-src 'self' wss:"

// The app's web build as it ships, in a folder of its own.
const webBuild = async (folder: string): Promise<string> => {
  const web = join(folder, "web")
  await mkdir(web, { recursive: true })
  await writeFile(
    join(web, "index.html"),
    `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${policy}" /></head><body></body></html>`,
  )
  return web
}

// A desktop app's runner named `name`, and its window's connection to it.
const desktop = async (resources: Resources, name: string) => {
  const folder = await mkdtemp(join(tmpdir(), "novadeck-desktop-"))
  resources.defer(() => rm(folder, { recursive: true, force: true }))
  const runner = createRunner({
    database: join(folder, "workspace.sqlite"),
    name,
    listen: { web: await webBuild(folder) },
  })
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    await runner.close()
  }
  resources.defer(close)
  const { port1, port2 } = new MessageChannel()
  resources.defer(servePort(runner.sessions, port1))
  const app = await connectRunner(messagePort(port2), fast)
  resources.defer(() => app.close())
  return { app, close }
}

// Whether anything answers on `port` here.
const answers = async (port: number): Promise<boolean> => {
  try {
    await fetch(`http://127.0.0.1:${port}/`)
    return true
  } catch {
    return false
  }
}

// The listener's state, once it settles on `state`.
const settled = (app: Runner, state: "on" | "off" | "failed") =>
  vi.waitFor(
    async () => {
      const listener = await app.listener.get()
      expect(listener.state).toBe(state)
      return listener
    },
    { timeout: 5_000, interval: 20 },
  )

const signIn = async (app: Runner, page: string) => {
  const { code } = await app.devices.invite()
  const signedIn = await fetch(`${page}/sign-in`, {
    method: "POST",
    headers: { origin: page, "content-type": "application/json" },
    body: JSON.stringify({ code, name: "Firefox on Android" }),
  })
  expect(signedIn.status).toBe(200)
  return signedIn.headers.get("set-cookie")!.split(";")[0]!
}

const opened = (socket: WebSocket) =>
  new Promise<void>((resolve, reject) => {
    socket.once("open", () => resolve())
    socket.once("error", reject)
  })

describe("a desktop app's listener for other devices", () => {
  it("is off until the person turns it on, and then lets a page in through its door", async ({
    resources,
  }) => {
    const { app } = await desktop(resources, "laptop")
    const port = await freePort()
    const page = `http://127.0.0.1:${port}`
    await expect(app.listener.get()).resolves.toEqual({
      settable: true,
      settings: null,
      state: "off",
    })
    await expect(app.devices.door()).resolves.toEqual({ reason: "desktop" })
    await expect(app.devices.invite()).rejects.toMatchObject({ code: "FORBIDDEN" })
    await app.preferences.set("machines", "true", "app")
    await expect(app.devices.invite()).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining('Turn on "Let other devices reach this computer"'),
    })
    expect(await answers(port)).toBe(false)

    await expect(app.listener.set({ url: page, port })).resolves.toEqual({
      settable: true,
      settings: { url: `${page}/`, port },
      state: "on",
    })
    await expect(app.devices.door()).resolves.toEqual({ url: `${page}/` })
    const served = await fetch(`${page}/`)
    expect(served.status).toBe(200)
    expect(served.headers.get("content-security-policy")).toBe(policy)
    // A page signs in through it, and its cookie opens its socket there; the owner's way in
    // stays the window's port: none comes in over the network.
    const cookie = await signIn(app, page)
    const socket = new WebSocket(`ws://127.0.0.1:${port}/api/rpc`, {
      origin: page,
      headers: { cookie },
    })
    resources.defer(() => void socket.terminate())
    await opened(socket)
    expect(await app.devices.list()).toEqual([
      expect.objectContaining({ name: "Firefox on Android", origin: page }),
    ])

    // Turned off, it stops listening, and the page's socket ends: the door shuts again. The
    // address stays, for next time.
    const ended = new Promise((resolve) => socket.once("close", resolve))
    await expect(app.listener.set(null)).resolves.toEqual({
      settable: true,
      settings: { url: `${page}/`, port },
      state: "off",
    })
    await ended
    expect(await answers(port)).toBe(false)
    await expect(app.devices.door()).resolves.toEqual({ reason: "desktop" })
  })

  it("lets in no owner over the network, and never lets a device move or shut it", async ({
    resources,
  }) => {
    const { app } = await desktop(resources, "laptop")
    const port = await freePort()
    const page = `http://127.0.0.1:${port}`
    await app.preferences.set("machines", "true", "app")
    await app.listener.set({ url: page, port })
    // No owner's token comes in over the network: there is none to take.
    const unsigned = new WebSocket(`ws://127.0.0.1:${port}/api/rpc`, { origin: page })
    resources.defer(() => void unsigned.terminate())
    await opened(unsigned)
    const refused = new Promise((resolve) => unsigned.once("close", resolve))
    unsigned.send(JSON.stringify({ protocolVersion: 1 }))
    await refused
    // A device, as one the window added, comes in, and may read it but not change it.
    const { credential } = await app.devices.mint("Tablet")
    const tablet = await connectRunner(
      websocket(`ws://127.0.0.1:${port}/api/rpc`, { token: credential }),
      fast,
    )
    resources.defer(() => tablet.close())
    await expect(tablet.listener.get()).resolves.toMatchObject({ settable: false, state: "on" })
    await expect(tablet.listener.set(null)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Only Novadeck on this computer can change who reaches it.",
    })
    await expect(app.listener.get()).resolves.toMatchObject({ state: "on" })
  })

  it("listens only while the person's Machines switch is on", async ({ resources }) => {
    const { app } = await desktop(resources, "laptop")
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    // Kept while Machines is off, and not listening.
    await expect(app.listener.set({ url, port })).resolves.toMatchObject({
      settings: { url: `${url}/`, port },
      state: "off",
    })
    expect(await answers(port)).toBe(false)
    await app.preferences.set("machines", "true", "app")
    await settled(app, "on")
    expect(await answers(port)).toBe(true)
    await app.preferences.set("machines", "false", "app")
    await settled(app, "off")
    expect(await answers(port)).toBe(false)
  })

  it("comes back where it was after a restart, and stops with the runner", async ({
    resources,
  }) => {
    const folder = await mkdtemp(join(tmpdir(), "novadeck-desktop-"))
    resources.defer(() => rm(folder, { recursive: true, force: true }))
    const database = join(folder, "workspace.sqlite")
    const port = await freePort()
    const url = `http://127.0.0.1:${port}`
    const start = async () => {
      const runner = createRunner({ database, listen: { web: await webBuild(folder) } })
      const { port1, port2 } = new MessageChannel()
      const stop = servePort(runner.sessions, port1)
      const app = await connectRunner(messagePort(port2), fast)
      return {
        app,
        close: async () => {
          await app.close()
          stop()
          await runner.close()
        },
      }
    }
    const first = await start()
    await first.app.preferences.set("machines", "true", "app")
    await first.app.listener.set({ url, port })
    expect(await answers(port)).toBe(true)
    // It holds the data folder all the while, and its runner.json names no port: the app
    // reaches it over its own, and the listener's is for other devices only.
    expect(readRunnerFile(folder)).toMatchObject({ pid: process.pid, port: null })
    await first.close()
    // Closed before the folder is let go: nothing listens once its runner.json is gone.
    expect(readRunnerFile(folder)).toBeUndefined()
    expect(await answers(port)).toBe(false)
    const second = await start()
    resources.defer(second.close)
    await settled(second.app, "on")
    expect(await answers(port)).toBe(true)
  })

  it("refuses an address it won't take, and listens nowhere for it", async ({ resources }) => {
    const { app } = await desktop(resources, "laptop")
    await app.preferences.set("machines", "true", "app")
    await expect(
      app.listener.set({ url: "http://192.168.1.20:8787", port: 8787 }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "Plain http reaches this computer only. For other devices, put https in front: Tailscale or a proxy.",
    })
    await expect(
      app.listener.set({ url: "http://127.0.0.1:9000", port: 8787 }),
    ).rejects.toMatchObject({
      code: "CONFLICT",
      message:
        "That address points at port 9000, but Novadeck listens on 8787. Make them the same.",
    })
    await expect(app.listener.set({ url: "laptop", port: 8787 })).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringContaining("isn't an address"),
    })
    await expect(app.listener.set({ url: "ftp://laptop", port: 8787 })).rejects.toMatchObject({
      code: "CONFLICT",
    })
    await expect(app.listener.get()).resolves.toMatchObject({ settings: null, state: "off" })
  })

  it("takes an https address, which a proxy in front of the port answers at", async ({
    resources,
  }) => {
    const { app } = await desktop(resources, "laptop")
    const port = await freePort()
    await app.preferences.set("machines", "true", "app")
    await expect(
      app.listener.set({ url: "https://laptop.tailnet.ts.net", port }),
    ).resolves.toMatchObject({ state: "on" })
    // It listens on this computer alone; the address is the proxy's.
    expect(await answers(port)).toBe(true)
    await expect(app.devices.door()).resolves.toEqual({ url: "https://laptop.tailnet.ts.net/" })
    await expect(app.machines.invite()).resolves.toMatchObject({
      url: "wss://laptop.tailnet.ts.net/api/link",
    })
  })

  it("says a port that's taken, and listens once given another", async ({ resources }) => {
    const { app } = await desktop(resources, "laptop")
    const holder: Server = createServer()
    await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", resolve))
    resources.defer(() => new Promise<void>((resolve) => holder.close(() => resolve())))
    const taken = (holder.address() as { port: number }).port
    await app.preferences.set("machines", "true", "app")
    await expect(
      app.listener.set({ url: "https://laptop.tailnet.ts.net", port: taken }),
    ).resolves.toEqual({
      settable: true,
      settings: { url: "https://laptop.tailnet.ts.net/", port: taken },
      state: "failed",
      failure: `Port ${taken} is taken by something else here. Pick another port.`,
    })
    await expect(app.devices.door()).resolves.toEqual({ reason: "desktop" })
    const port = await freePort()
    await expect(
      app.listener.set({ url: "https://laptop.tailnet.ts.net", port }),
    ).resolves.toMatchObject({ state: "on" })
  })
})

describe("two desktops linking", () => {
  it("link through the one others can reach, and its app follows the other as a device", async ({
    resources,
  }) => {
    const laptop = await desktop(resources, "laptop")
    const studio = await desktop(resources, "studio")
    const port = await freePort()
    await laptop.app.preferences.set("machines", "true", "app")
    await laptop.app.listener.set({ url: `http://127.0.0.1:${port}`, port })
    const invite = await laptop.app.machines.invite()
    expect(invite.url).toBe(`ws://127.0.0.1:${port}/api/link`)
    await studio.app.machines.join(invite.url, invite.invite)
    const states = async (app: Runner) =>
      (await app.machines.list()).map(({ name, state }) => ({ name, state }))
    await vi.waitFor(
      async () => {
        expect(await states(laptop.app)).toEqual([{ name: "studio", state: "connected" }])
        expect(await states(studio.app)).toEqual([{ name: "laptop", state: "connected" }])
      },
      { timeout: 10_000, interval: 50 },
    )
    // The studio's app follows the laptop as a device of its own there, over its listener.
    const [laptopThere] = await studio.app.machines.list()
    const { credential } = await studio.app.machines.credential(laptopThere!.id)
    expect(credential).toEqual(expect.any(String))
    const followed = await connectRunner(
      websocket(`ws://127.0.0.1:${port}/api/rpc`, { token: credential! }),
      fast,
    )
    resources.defer(() => followed.close())
    await expect(followed.projects.list()).resolves.toEqual(expect.any(Array))

    // The laptop stops letting others in: the studio can't reach it until it does again.
    await laptop.app.listener.set(null)
    await vi.waitFor(
      async () =>
        expect(await states(studio.app)).toEqual([{ name: "laptop", state: "unreachable" }]),
      { timeout: 10_000, interval: 50 },
    )
    await laptop.app.listener.set({ url: `http://127.0.0.1:${port}`, port })
    await vi.waitFor(
      async () =>
        expect(await states(studio.app)).toEqual([{ name: "laptop", state: "connected" }]),
      { timeout: 30_000, interval: 100 },
    )
  })
})

describe("a server's listener", () => {
  it("is set where it runs: told as off, and never set from a connection", async ({
    resources,
  }) => {
    const folder = await mkdtemp(join(tmpdir(), "novadeck-server-"))
    resources.defer(() => rm(folder, { recursive: true, force: true }))
    const token = "novadeck-listener-tests-only-not-a-production-credential"
    const server = await startServer({
      port: 0,
      token,
      database: join(folder, "workspace.sqlite"),
      publicUrl: "https://vps.example.com",
    })
    resources.defer(() => server.close())
    const owner = await connectRunner(
      websocket(`${server.origin.replace(/^http/, "ws")}/api/rpc`, { token }),
      fast,
    )
    resources.defer(() => owner.close())
    await expect(owner.listener.get()).resolves.toEqual({
      settable: false,
      settings: null,
      state: "off",
    })
    await expect(owner.listener.set(null)).rejects.toMatchObject({ code: "FORBIDDEN" })
  })
})
