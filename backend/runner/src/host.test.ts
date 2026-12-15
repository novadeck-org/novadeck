import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { MessageChannel } from "node:worker_threads"

import { connectRunner } from "@novadeck/runner-client"
import { messagePort } from "@novadeck/wire/client"
import { servePort } from "@novadeck/wire/server"

import { Host } from "./host.js"
import { createRunner, type RunnerOptions } from "./index.js"
import { describe, expect, it } from "./test.js"
import { ptyOptions } from "./testing/pty.js"
import type { Resources } from "./testing/resources.js"

// A runner in memory, with no home or login shell but a scratch one, reached as the desktop
// app's main process reaches it: over a port of its own, as the owner.
const owned = async (resources: Resources, options: RunnerOptions = {}) => {
  const root = mkdtempSync(join(tmpdir(), "novadeck-host-"))
  resources.defer(() => rmSync(root, { recursive: true, force: true }))
  const runner = createRunner({
    terminals: { ...ptyOptions },
    agents: { login: false, home: root, env: { PATH: process.env.PATH, HOME: root } },
    ...options,
  })
  resources.defer(() => runner.close())
  const { port1, port2 } = new MessageChannel()
  resources.defer(servePort(runner.sessions, port1))
  const client = await connectRunner(messagePort(port2), { retryDelay: () => 10 })
  resources.defer(() => client.close())
  return client
}

describe("what the app that started a runner follows of it", () => {
  it("is whether agents work and its launch facts, as they stand when it asks", async ({
    resources,
  }) => {
    const client = await owned(resources)
    const working = client.host.working()
    await expect(working.next()).resolves.toEqual({ value: false, done: false })
    const launch = client.host.launch()
    // The look at the login environment says, with no agent installed in the scratch home.
    let facts = await launch.next()
    while (facts.value?.agentsFound === null)
      // eslint-disable-next-line no-await-in-loop -- Each fact as it comes, in order.
      facts = await launch.next()
    expect(facts.value).toEqual({ agentsFound: false, agentRan: false })
    await working.return?.(undefined)
    await launch.return?.(undefined)
  })

  it("is told the same to a client that asks later", async ({ resources }) => {
    const found: boolean[] = []
    const client = await owned(resources, { agentsFound: (value) => found.push(value) })
    await expect.poll(() => found).toEqual([false])
    const launch = client.host.launch()
    await expect(launch.next()).resolves.toEqual({
      value: { agentsFound: false, agentRan: false },
      done: false,
    })
    await launch.return?.(undefined)
  })
})

describe("what the app that started a runner hands it", () => {
  it("is the transcript key and its end, where the runner takes them", async ({ resources }) => {
    const keys: (Uint8Array | null)[] = []
    let ends = 0
    const client = await owned(resources, {
      host: { transcriptKey: (key) => keys.push(key), close: () => (ends += 1) },
    })
    const key = Buffer.alloc(32, 7)
    await client.host.transcriptKey(key.toString("base64"))
    await client.host.transcriptKey(null)
    expect(keys).toEqual([key, null])
    await client.host.close()
    expect(ends).toBe(1)
  })

  it("is refused by a runner that keeps its own key and ends by its system", async ({
    resources,
  }) => {
    const client = await owned(resources)
    await expect(client.host.transcriptKey(null)).rejects.toMatchObject({ code: "CONFLICT" })
    await expect(client.host.close()).rejects.toMatchObject({ code: "CONFLICT" })
  })

  it("offers computer use only while a desktop follows, with the local switch off by default", async ({
    resources,
  }) => {
    const client = await owned(resources, { host: {} })
    const state = client.computer.watch()
    expect((await state.next()).value).toEqual({ available: false, holder: null })
    const stop = new AbortController()
    const requests = await client.host.computer(stop.signal)
    const first = requests[Symbol.asyncIterator]()
      .next()
      .catch(() => {})
    expect((await state.next()).value).toEqual({ available: true, holder: null })
    expect((await client.settings.get()).computerUse).toBe(false)
    await client.settings.set({ computerUse: true })
    expect((await client.settings.get()).computerUse).toBe(true)
    await client.computer.stop()
    stop.abort()
    await first
    expect((await state.next()).value).toEqual({ available: false, holder: null })
    await state.return?.(undefined)
  })

  it("refuses a desktop connection on a standalone runner", async ({ resources }) => {
    const client = await owned(resources)
    await expect(client.host.computer(new AbortController().signal)).rejects.toMatchObject({
      code: "CONFLICT",
    })
  })

  it("never takes a key that isn't 32 bytes of base64", async ({ resources }) => {
    const keys: unknown[] = []
    const client = await owned(resources, { host: { transcriptKey: (key) => keys.push(key) } })
    await expect(client.host.transcriptKey("short")).rejects.toMatchObject({
      code: "BAD_REQUEST",
    })
    expect(keys).toEqual([])
  })
})

describe("a host's feeds", () => {
  it("start following once, at the first to ask", () => {
    let follows = 0
    const host = new Host({ follow: () => (follows += 1) })
    const signal = new AbortController().signal
    void host.watchWorking(signal).next()
    void host.watchLaunch(signal).next()
    host.follow()
    expect(follows).toBe(1)
  })
})
