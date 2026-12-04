import { noTheme } from "@novadeck/terminal-views/theme"
import { afterAll, vi } from "vitest"

import { runnerSlice } from "../backend"
import { describe, expect, it } from "../test"
import { startTestRunner } from "../testing/runner"
import { compositeBackend } from "./composite"

// The person's settings across two real runners (architecture/multi-runner-frontend.md, 3.6):
// a page over both, one link of which drops while another device changes something on the
// other runner; once it is back, the change wins there too.

vi.setConfig({ testTimeout: 30_000 })
const eventually = { timeout: 15_000 }

const vpsId = "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a"
const here = await startTestRunner()
const vps = await startTestRunner()
afterAll(async () => {
  await Promise.all([here.close(), vps.close()])
})

const page = () => {
  const options = { theme: noTheme, saveDelay: 10, agentMode: "herd" as const }
  const { backend } = compositeBackend([
    { id: "here", name: "this computer", runner: runnerSlice(here.client, here.listing, options) },
    { id: vpsId, name: "vps", runner: runnerSlice(vps.client, vps.listing, options) },
  ])
  const heard: Record<string, string | null> = {}
  const stopHearing = backend.preferences!.subscribe((values) => Object.assign(heard, values))
  const stop = backend.start!({ dispatch: () => {}, open: () => {} })
  return {
    backend,
    heard,
    stop: () => {
      stopHearing()
      stop()
    },
  }
}

describe("a page over two runners", () => {
  it("takes a change made on one while the other was away, and that one takes it once it is back", async () => {
    const app = page()
    app.backend.preferences!.set("appearance", '"dusk"')
    await vi.waitFor(async () => {
      expect((await vps.client.preferences.get()).values.appearance).toBe('"dusk"')
    }, eventually)
    // The page's link to vps drops; meanwhile another device changes it on this computer.
    await vps.drop()
    const other = await here.another()
    await other.preferences.set("appearance", '"noon"', "another-device")
    await vi.waitFor(() => expect(app.heard.appearance).toBe('"noon"'), eventually)
    // vps is back: it takes the newer change, as made, at its own time.
    await vi.waitFor(async () => {
      const there = await vps.client.preferences.get()
      expect(there.values.appearance).toBe('"noon"')
      expect(there.at?.appearance).toBe((await here.client.preferences.get()).at?.appearance)
    }, eventually)
    app.stop()
  })

  it("keeps the person's agent mode the same on both, the newest change winning", async () => {
    const app = page()
    // Another device of vps's changes it there.
    const other = await vps.another()
    await other.settings.set({ agentMode: "solo" })
    await vi.waitFor(async () => {
      expect((await here.client.settings.get()).agentMode).toBe("solo")
    }, eventually)
    await vi.waitFor(
      () => expect(app.backend.agentMode!.mode.getSnapshot()).toBe("solo"),
      eventually,
    )
    // The person changes it here: both runners keep it.
    app.backend.agentMode!.set("herd")
    await vi.waitFor(async () => {
      expect((await vps.client.settings.get()).agentMode).toBe("herd")
      expect((await here.client.settings.get()).agentMode).toBe("herd")
    }, eventually)
    app.stop()
  })
})

describe("a page that follows a machine reached after it started", () => {
  it("keeps the person's preferences and settings the same on it, and stops once it leaves", async () => {
    const options = { theme: noTheme, saveDelay: 10, agentMode: "herd" as const }
    const composite = compositeBackend(
      [
        {
          id: "here",
          name: "this computer",
          runner: runnerSlice(here.client, here.listing, options),
        },
      ],
      { growing: true },
    )
    const { backend } = composite
    const heard: Record<string, string | null> = {}
    const stopHearing = backend.preferences!.subscribe((values) => Object.assign(heard, values))
    const stop = backend.start!({ dispatch: () => {}, open: () => {} })
    // A preference the person set before vps was reached.
    backend.preferences!.set("appearance", '"amber"')
    const vpsSlice = runnerSlice(vps.client, vps.listing, { ...options, late: true })
    composite.add({ id: vpsId, name: "vps", runner: vpsSlice })
    // vps takes it once it joins.
    await vi.waitFor(async () => {
      expect((await vps.client.preferences.get()).values.appearance).toBe('"amber"')
    }, eventually)
    // The person's changes reach it from now on, preferences and settings alike.
    backend.preferences!.set("appearance", '"slate"')
    backend.agentMode!.set("solo")
    await vi.waitFor(async () => {
      expect((await vps.client.preferences.get()).values.appearance).toBe('"slate"')
      expect((await vps.client.settings.get()).agentMode).toBe("solo")
    }, eventually)
    // Another device changes one on vps: this computer and the page take it.
    const other = await vps.another()
    await other.preferences.set("appearance", '"fern"', "another-device")
    await other.settings.set({ agentMode: "herd" })
    await vi.waitFor(async () => {
      expect(heard.appearance).toBe('"fern"')
      expect((await here.client.preferences.get()).values.appearance).toBe('"fern"')
      expect((await here.client.settings.get()).agentMode).toBe("herd")
    }, eventually)
    // Once it leaves, the person's changes stay on this computer.
    composite.remove(vpsId)
    backend.preferences!.set("appearance", '"dusk"')
    await vi.waitFor(async () => {
      expect((await here.client.preferences.get()).values.appearance).toBe('"dusk"')
    }, eventually)
    expect((await vps.client.preferences.get()).values.appearance).toBe('"fern"')
    stopHearing()
    stop()
  })
})
