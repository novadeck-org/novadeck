import { maxForgottenPreferences, maxPreferences } from "@novadeck/protocol"

import { describe, expect, it } from "../test.js"
import { Preferences, keptPreferences } from "./preferences.js"
import { WorkspaceStore } from "./store.js"

describe("the person's preferences", () => {
  it("tells a stream every preference as it is read, missing none changed before it was", async () => {
    const store = new WorkspaceStore()
    const preferences = new Preferences(store.settings, () => 1000)
    const controller = new AbortController()
    const stream = preferences.watch(controller.signal)
    // Changed after the stream was asked for, before it was first read.
    preferences.set({ key: "appearance", value: '"dusk"', writer: "a" })
    await expect(stream.next()).resolves.toEqual({
      done: false,
      value: {
        values: { appearance: '"dusk"' },
        revision: 1,
        writer: null,
        at: { appearance: 1000 },
      },
    })
    const next = stream.next()
    preferences.set({ key: "chat-view", value: "true", writer: "b" })
    await expect(next).resolves.toEqual({
      done: false,
      value: {
        values: { "chat-view": "true" },
        revision: 2,
        writer: "b",
        at: { "chat-view": 1000 },
      },
    })
    controller.abort()
    await expect(stream.next()).resolves.toEqual({ done: true, value: undefined })
    store.close()
  })

  it("folds changes a slow reader missed, key by key, naming a writer only where one's alone", async () => {
    const store = new WorkspaceStore()
    const preferences = new Preferences(store.settings, () => 1000)
    const controller = new AbortController()
    const stream = preferences.watch(controller.signal)
    await stream.next()
    preferences.set({ key: "appearance", value: '"dusk"', writer: "a" })
    preferences.set({ key: "appearance", value: '"noon"', writer: "b" })
    preferences.set({ key: "chat-view", value: "true", writer: "b" })
    await expect(stream.next()).resolves.toEqual({
      done: false,
      value: {
        values: { appearance: '"noon"', "chat-view": "true" },
        revision: 3,
        writer: null,
        // The second change of a key is stamped past the first, at the same clock.
        at: { appearance: 1001, "chat-view": 1000 },
      },
    })
    controller.abort()
    store.close()
  })

  it("never ignores the person's own change, stamping it past what is held", ({ resources }) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    const preferences = keptPreferences(store.settings)
    // Another runner's value came carried, stamped later than this device's clock says now.
    preferences.set({ key: "appearance", value: '"noon"', writer: "x", at: 5000, carried: true })
    // A device whose clock is behind changes it: its change still wins here.
    expect(preferences.set({ key: "appearance", value: '"dusk"', writer: "a", at: 3000 })).toEqual({
      revision: 2,
      at: 5001,
    })
    expect(preferences.get()).toMatchObject({
      values: { appearance: '"dusk"' },
      at: { appearance: 5001 },
    })
  })

  it("drops a carried value older than the one held, and keeps a newer one at its own stamp", async ({
    resources,
  }) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    const preferences = new Preferences(store.settings, () => 4000)
    const controller = new AbortController()
    resources.defer(() => controller.abort())
    preferences.set({ key: "appearance", value: '"dusk"', writer: "a" })
    const stream = preferences.watch(controller.signal)
    await stream.next()
    expect(
      preferences.set({ key: "appearance", value: '"noon"', writer: "x", at: 3999, carried: true }),
    ).toEqual({ revision: 1, at: 4000 })
    // The same value at the same stamp changes nothing either.
    expect(
      preferences.set({ key: "appearance", value: '"dusk"', writer: "x", at: 4000, carried: true }),
    ).toEqual({ revision: 1, at: 4000 })
    expect(preferences.get().values).toEqual({ appearance: '"dusk"' })
    expect(
      preferences.set({ key: "appearance", value: '"noon"', writer: "x", at: 4500, carried: true }),
    ).toEqual({ revision: 2, at: 4500 })
    // A reader is told only of what changed.
    await expect(stream.next()).resolves.toEqual({
      done: false,
      value: {
        values: { appearance: '"noon"' },
        revision: 2,
        writer: "x",
        at: { appearance: 4500 },
      },
    })
  })

  it("settles a tie of two values at one stamp the same way every runner does: the later text", ({
    resources,
  }) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    const preferences = new Preferences(store.settings, () => 4000)
    preferences.set({ key: "appearance", value: '"noon"', writer: "x", at: 100, carried: true })
    // Two frontends carry different copies at the same stamp: whichever comes first, "noon"
    // stands, as '"noon"' sorts after '"dusk"'.
    preferences.set({ key: "appearance", value: '"dusk"', writer: "y", at: 100, carried: true })
    expect(preferences.get().values).toEqual({ appearance: '"noon"' })
    preferences.set({ key: "theme", value: '"dusk"', writer: "y", at: 100, carried: true })
    preferences.set({ key: "theme", value: '"noon"', writer: "x", at: 100, carried: true })
    expect(preferences.get().values).toMatchObject({ theme: '"noon"' })
  })

  it("keeps a forgotten key as null with its stamp, so an older carried value can't bring it back", ({
    resources,
  }) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    const preferences = new Preferences(store.settings, () => 2000)
    preferences.set({ key: "appearance", value: '"dusk"', writer: "a", at: 1000 })
    preferences.set({ key: "appearance", value: null, writer: "a" })
    expect(preferences.get()).toMatchObject({
      values: { appearance: null },
      at: { appearance: 2000 },
    })
    preferences.set({ key: "appearance", value: '"dusk"', writer: "x", at: 1000, carried: true })
    expect(preferences.get().values).toEqual({ appearance: null })
    // A newer one does: the person set it there after forgetting it here.
    preferences.set({ key: "appearance", value: '"noon"', writer: "x", at: 2500, carried: true })
    expect(preferences.get().values).toEqual({ appearance: '"noon"' })
  })

  it("keeps forgotten keys outside the cap on values, and only the newest of them", ({
    resources,
  }) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    let now = 0
    const preferences = new Preferences(store.settings, () => (now += 1))
    for (let index = 0; index < maxForgottenPreferences + 2; index += 1)
      preferences.set({ key: `gone-${index}`, value: null, writer: "a" })
    for (let index = 0; index < maxPreferences; index += 1)
      preferences.set({ key: `key-${index}`, value: "1", writer: "a" })
    expect(() => preferences.set({ key: "one-more", value: "1", writer: "a" })).toThrow(
      "no more preferences",
    )
    // A forgotten key set again counts against the cap as any new one.
    expect(() => preferences.set({ key: "gone-5", value: "1", writer: "a" })).toThrow(
      "no more preferences",
    )
    const { values } = preferences.get()
    const forgotten = Object.keys(values).filter((key) => values[key] === null)
    expect(forgotten).toHaveLength(maxForgottenPreferences)
    // The two oldest went.
    expect(forgotten).not.toContain("gone-0")
    expect(forgotten).not.toContain("gone-1")
    expect(forgotten).toContain("gone-2")
  })
})
