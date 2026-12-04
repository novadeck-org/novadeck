// @vitest-environment node
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { Machine } from "@novadeck/core/machines"
import { createStore } from "@novadeck/core/store"
import { connectRunner, type Runner } from "@novadeck/runner-client"
// eslint-disable-next-line no-restricted-imports -- whole runners on this machine, for the test
import { startServer } from "@novadeck/runner/server"
import { websocket } from "@novadeck/wire/client"
import { afterAll, vi } from "vitest"

import { describe, expect, it } from "../test"
import { type LinkingParty, machineLinking } from "./linking"

// Linking from the frontend over three whole runners (architecture/multi-runner-frontend.md,
// step 3.7): the desktop's, which no other reaches, and two headless ones others reach at their
// address. Adding each from the desktop's page links it to the desktop and to every machine the
// page follows; a pair broken is finished from the page.

vi.setConfig({ testTimeout: 60_000 })
const eventually = { timeout: 20_000, interval: 100 }
const token = "novadeck-linking-tests-only-not-a-production-credential"

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })

const closing: (() => Promise<unknown>)[] = []
afterAll(async () => {
  // eslint-disable-next-line no-await-in-loop -- Each closes after what it depends on.
  for (const close of closing.toReversed()) await close().catch(() => {})
})

type Started = { readonly id: string; readonly client: Runner }

// A whole runner on this machine, reached at its address where it has one (`reached`).
const runner = async (name: string, reached: boolean): Promise<Started> => {
  const directory = await mkdtemp(join(tmpdir(), "novadeck-linking-"))
  closing.push(() => rm(directory, { recursive: true, force: true }))
  const port = reached ? await freePort() : 0
  const server = await startServer({
    port,
    token,
    name,
    database: join(directory, "workspace.sqlite"),
    ...(reached && { publicUrl: `http://127.0.0.1:${port}` }),
  })
  closing.push(() => server.close())
  const origin = new URL(server.origin)
  const client = await connectRunner(websocket(`ws://127.0.0.1:${origin.port}/api/rpc`, { token }))
  closing.push(() => client.close())
  return { id: client.identity!.id, client }
}

const linkedTo = async (client: Runner): Promise<string[]> =>
  (await client.machines.list()).map(({ word }) => word).toSorted()

describe("linking three machines from the desktop's page", () => {
  it("adds two machines, links them to each other, and finishes a pair broken", async () => {
    const [desk, vps, nas] = await Promise.all([
      runner("desk", false),
      runner("vps", true),
      runner("nas", true),
    ])
    // What the page follows: the machines reached, as following reaches them once added.
    const reachedNow: LinkingParty[] = []
    const machines = createStore<readonly Machine[]>([])
    const reach = (one: Started, word: string) => {
      reachedNow.push({ id: one.id, runner: one.client })
      machines.update((list) => [...list, { id: one.id, word, name: word, state: "connected" }])
    }
    const linking = machineLinking({
      own: { id: desk.id, runner: desk.client },
      reached: () => reachedNow,
      machines,
      reachMs: 5_000,
    })
    closing.push(async () => linking.stop())
    const inviteOf = async (one: Started) => {
      const invite = await one.client.machines.invite()
      return `${invite.url}#${invite.invite}`
    }

    // The first: the desktop links to it; nothing else is followed.
    const addingVps = linking.add(await inviteOf(vps))
    setTimeout(() => reach(vps, "vps"), 200)
    expect(await addingVps).toEqual({ word: "vps", linked: [], failed: [] })

    // The second: the desktop links to it, and it to vps.
    const addingNas = linking.add(await inviteOf(nas))
    setTimeout(() => reach(nas, "nas"), 200)
    expect(await addingNas).toEqual({ word: "nas", linked: ["vps"], failed: [] })
    await vi.waitFor(async () => {
      expect(await linkedTo(desk.client)).toEqual(["nas", "vps"])
      expect(await linkedTo(vps.client)).toEqual(["desk", "nas"])
      expect(await linkedTo(nas.client)).toEqual(["desk", "vps"])
    }, eventually)
    await vi.waitFor(() => expect(linking.unlinked.getSnapshot()).toEqual({}), eventually)

    // vps removes nas, which may not hear of it (or, before revision 38, keeps its side): the
    // page says which pair, and finishes it.
    await vps.client.machines.remove(nas.id)
    await vi.waitFor(
      () =>
        expect(linking.unlinked.getSnapshot()).toEqual({ [vps.id]: [nas.id], [nas.id]: [vps.id] }),
      eventually,
    )
    expect(await linking.finish(vps.id)).toEqual({ word: "vps", linked: ["nas"], failed: [] })
    await vi.waitFor(async () => {
      expect(await linkedTo(vps.client)).toEqual(["desk", "nas"])
      expect(await linkedTo(nas.client)).toEqual(["desk", "vps"])
      expect(linking.unlinked.getSnapshot()).toEqual({})
    }, eventually)

    // A rename takes on every machine that holds a word for it.
    await linking.rename(nas.id, "store")
    expect(await linkedTo(desk.client)).toEqual(["store", "vps"])
    expect(await linkedTo(vps.client)).toEqual(["desk", "store"])
  })
})
