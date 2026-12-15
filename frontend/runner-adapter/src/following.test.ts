import type { RunnerSettingsState } from "@novadeck/protocol"

import { context, describe, expect, it } from "./test"
import { scripted } from "./testing/scripted"

// The runner's settings as another device left them.
const settings = (changed: Partial<RunnerSettingsState> = {}): RunnerSettingsState => ({
  transcripts: true,
  transcriptsAvailable: true,
  welcomed: false,
  inboxOrder: [],
  inboxSnoozed: [],
  inboxHistory: [],
  hibernateAfterMinutes: 60,
  agentModes: true,
  agentMode: "herd",
  shippingGate: false,
  worktrees: false,
  ...changed,
})

const settled = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("computer use", () => {
  it("offers nothing on a runner before revision 58", () => {
    const app = scripted({ shown: [] })
    expect(app.backend.computerUse).toBeUndefined()
    expect(app.backend.computer).toBeUndefined()
    app.stop()
  })

  it("follows the switch and holder independently, and waits for the runner to clear the holder", async () => {
    const app = scripted({ shown: [], follows: true, computerUse: false })
    const { state, stop } = app.backend.computer!
    const { enabled, set } = app.backend.computerUse!
    expect(state.getSnapshot()).toEqual({ available: false, holder: null })
    expect(enabled.getSnapshot()).toBe(false)
    app.settingsChanges.push(settings({ computerUse: true }))
    const holder = { terminalId: "a", handle: "moth" }
    app.computerChanges.push({ available: true, holder, stopKey: "Ctrl+Shift+F12" })
    await settled()
    expect(enabled.getSnapshot()).toBe(true)
    await stop()
    expect(app.of("stop computer")).toHaveLength(1)
    expect(state.getSnapshot()).toMatchObject({ holder, stopKey: "Ctrl+Shift+F12" })
    app.computerChanges.push({ available: true, holder: null })
    await settled()
    expect(state.getSnapshot().holder).toBeNull()
    set(false)
    await app.idle()
    expect(app.of("settings")).toEqual([{ computerUse: false }])
    app.stop()
    expect(app.computerChanges.returned()).toBe(1)
    expect(state.getSnapshot().available).toBe(false)
  })

  it("withdraws availability when the stream ends and rolls back an unsaved switch", async () => {
    const app = scripted({
      shown: [],
      computerUse: false,
      saveSettings: async () => {
        throw new Error("offline")
      },
    })
    const { enabled, set } = app.backend.computerUse!
    app.computerChanges.push({ available: true, holder: null })
    set(true)
    await app.idle()
    expect(enabled.getSnapshot()).toBe(false)
    app.computerChanges.end()
    await settled()
    expect(app.backend.computer!.state.getSnapshot().available).toBe(false)
    app.stop()
  })
})

describe("following another device", () => {
  context("when the runner tells of its settings as they change", () => {
    it("shows where Nova's download stands, as the runner tells it", async () => {
      const app = scripted({ shown: [], follows: true, nova: false })
      app.settingsChanges.push(
        settings({
          nova: true,
          novaFetch: { state: "downloading", received: 1_000_000, size: 59_000_000 },
        }),
      )
      await settled()
      expect(app.backend.nova!.enabled.getSnapshot()).toBe(true)
      expect(app.backend.nova!.fetch.getSnapshot()).toEqual({
        state: "downloading",
        received: 1_000_000,
        size: 59_000_000,
      })
      // A state a newer runner added reads as off.
      app.settingsChanges.push(settings({ nova: true, novaFetch: { state: "paused" as "off" } }))
      await settled()
      expect(app.backend.nova!.fetch.getSnapshot()).toEqual({ state: "off" })
      app.stop()
    })

    it("shows the tour where Nova's download stands", async () => {
      const app = scripted({ shown: [], follows: true, nova: true, tour: true })
      const { agent } = app.backend.tour!
      app.settingsChanges.push(
        settings({
          nova: true,
          novaFetch: { state: "downloading", received: 2_000_000, size: 59_000_000 },
        }),
      )
      await settled()
      expect(agent.getSnapshot()).toEqual({
        state: "downloading",
        received: 2_000_000,
        size: 59_000_000,
      })
      app.stop()
    })

    it("shows each switch as another device left it", async () => {
      const app = scripted({ shown: [], follows: true, inboxOrder: [], inboxSnoozed: [] })
      app.settingsChanges.push(
        settings({
          agentMode: "solo",
          hibernateAfterMinutes: null,
          welcomed: true,
        }),
      )
      await settled()
      expect(app.backend.agentMode!.mode.getSnapshot()).toBe("solo")
      // An older runner's off: there is no off any more, so it shows the default wait.
      expect(app.backend.hibernation!.after.getSnapshot()).toBe(60)
      expect(app.backend.agents!.welcome.getSnapshot()).toBe(false)
      expect(app.backend.inbox!.order!.getSnapshot()).toEqual([])
      app.settingsChanges.push(settings({ inboxOrder: ["a@1", "b@2"] }))
      await settled()
      expect(app.backend.inbox!.order!.getSnapshot()).toEqual(["a@1", "b@2"])
      app.stop()
    })

    it("shows the shell another device picked, and the shells the runner finds now", async () => {
      const app = scripted({
        shown: [],
        follows: true,
        shells: { shell: "system", shells: { system: "bash", offered: ["bash"] } },
      })
      app.settingsChanges.push(
        settings({ shell: "pwsh", shells: { system: "bash", offered: ["bash", "pwsh"] } }),
      )
      await settled()
      expect(app.backend.terminalShell!.shell.getSnapshot()).toBe("pwsh")
      expect(app.backend.terminalShell!.shells.getSnapshot()).toEqual({
        system: "bash",
        offered: ["bash", "pwsh"],
      })
      app.stop()
    })

    it("keeps a change of this device's own under way until the runner answers it", async () => {
      let answer: () => void = () => {}
      const app = scripted({
        shown: [],
        follows: true,
        saveSettings: () => new Promise<void>((resolve) => (answer = resolve)),
      })
      app.backend.agentMode!.set("swarm")
      app.settingsChanges.push(settings({ agentMode: "herd" }))
      await settled()
      expect(app.backend.agentMode!.mode.getSnapshot()).toBe("swarm")
      answer()
      await settled()
      app.settingsChanges.push(settings({ agentMode: "swarm" }))
      await settled()
      expect(app.backend.agentMode!.mode.getSnapshot()).toBe("swarm")
      app.stop()
    })
  })

  context("with the person's preferences", () => {
    it("tells every value first, then others' changes, never this device's own", async () => {
      const app = scripted({ shown: [], follows: true })
      const heard: [Record<string, string | null>, boolean][] = []
      const stop = app.backend.preferences!.subscribe((values, first) =>
        heard.push([{ ...values }, first]),
      )
      app.preferenceChanges.push({ values: { appearance: '"dusk"' }, revision: 1, writer: null })
      await settled()
      app.backend.preferences!.set("chat-view", "true")
      await settled()
      const writer = (app.of("preference") as [string, string, string][])[0]?.[2] ?? ""
      app.preferenceChanges.push({ values: { "chat-view": "true" }, revision: 2, writer })
      app.preferenceChanges.push({ values: { appearance: '"noon"' }, revision: 3, writer: "other" })
      await settled()
      expect(heard).toEqual([
        [{ appearance: '"dusk"' }, true],
        [{ appearance: '"noon"' }, false],
      ])
      // One that subscribes later hears every value at once.
      const later: Record<string, string | null>[] = []
      app.backend.preferences!.subscribe((values) => later.push({ ...values }))
      expect(later).toEqual([{ appearance: '"noon"', "chat-view": "true" }])
      stop()
      app.stop()
    })

    it("keeps a change under way over another's of the same key, which the runner has before it", async () => {
      let answer: () => void = () => {}
      const app = scripted({ shown: [], follows: true })
      const heard: Record<string, string | null>[] = []
      app.backend.preferences!.subscribe((values, first) => {
        if (!first) heard.push({ ...values })
      })
      app.preferenceChanges.push({ values: {}, revision: 0, writer: null })
      await settled()
      // The runner answers this one's change only when the test says.
      app.answerPreference(() => new Promise<number>((resolve) => (answer = () => resolve(2))))
      app.backend.preferences!.set("appearance", '"noon"')
      app.preferenceChanges.push({
        values: { appearance: '"dusk"', "chat-view": "true" },
        revision: 1,
        writer: "other",
      })
      await settled()
      expect(heard).toEqual([{ "chat-view": "true" }])
      answer()
      await settled()
      app.preferenceChanges.push({ values: { appearance: '"dawn"' }, revision: 3, writer: "other" })
      await settled()
      expect(heard.at(-1)).toEqual({ appearance: '"dawn"' })
      app.stop()
    })

    it("sends again a change the runner couldn't take, once it says anything", async () => {
      const app = scripted({ shown: [], follows: true })
      const heard: Record<string, string | null>[] = []
      app.backend.preferences!.subscribe((values, first) => {
        if (!first) heard.push({ ...values })
      })
      app.preferenceChanges.push({ values: { appearance: '"dusk"' }, revision: 1, writer: null })
      await settled()
      app.answerPreference(() => Promise.reject(new Error("DISCONNECTED")))
      app.backend.preferences!.set("appearance", '"noon"')
      await settled()
      app.answerPreference(async () => 2)
      // Back after a reconnection, the runner tells everything again, its value stale.
      app.preferenceChanges.push({ values: { appearance: '"dusk"' }, revision: 1, writer: null })
      await settled()
      expect(app.of("preference").map((input) => (input as unknown[])[1])).toEqual([
        '"noon"',
        '"noon"',
      ])
      expect(heard).toEqual([])
      app.stop()
    })

    it("offers none where the runner keeps none", () => {
      const app = scripted({ shown: [] })
      expect(app.backend.preferences).toBeUndefined()
      app.stop()
    })
  })
})
