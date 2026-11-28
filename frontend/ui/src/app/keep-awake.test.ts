import type { KeepAwakeWish } from "@novadeck/core/desktop/keep-awake"
import { createStore } from "@novadeck/core/store"
import type { PreferencesValue } from "@novadeck/core/types"
import { afterEach, beforeEach, vi } from "vitest"

import { preferencesFrom } from "../preferences/preferences-storage"
import { describe, expect, it } from "../test"
import { watchKeepAwake } from "./keep-awake"
import type { UiState } from "./ui-store"

type Setting = Partial<Pick<PreferencesValue, "stayAwake" | "stayAwakeFor">>

const start = 1_700_000_000_000
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
})
afterEach(() => {
  vi.useRealTimers()
})

// A store with the switch and the choice, and a watcher over it.
const watched = (setting: Setting, app: Parameters<typeof watchKeepAwake>[1]) => {
  const store = createStore({ preferences: preferencesFrom(setting) } as unknown as UiState)
  const set = (next: Setting): void => {
    store.update((state) => ({
      ...state,
      preferences: { ...state.preferences, ...next },
    }))
  }
  return { stop: watchKeepAwake(store, app), set, store }
}

describe("telling the app to keep the computer awake", () => {
  describe("an app that takes a wish", () => {
    const wishes = () => {
      const told: KeepAwakeWish[] = []
      return { told, app: { keepAwakeFor: (wish: KeepAwakeWish) => void told.push(wish) } }
    }

    it("tells it off at the start, as the switch is off by default", () => {
      const { told, app } = wishes()
      watched({}, app)
      expect(told).toEqual([{ on: false, always: false, until: null }])
    })

    it("tells it on, while agents work, where the switch was turned on", () => {
      const { told, app } = wishes()
      watched({ stayAwake: true }, app)
      expect(told).toEqual([{ on: true, always: false, until: null }])
    })

    it("follows the switch and the cup's choice, each once", () => {
      const { told, app } = wishes()
      const { set, store } = watched({}, app)
      set({ stayAwake: true })
      set({ stayAwakeFor: { until: start + 3_600_000, hours: 1 } })
      set({ stayAwakeFor: { until: null } })
      set({ stayAwakeFor: null })
      // Nothing else changing tells nothing.
      store.update((state) => ({ ...state }))
      expect(told).toEqual([
        { on: false, always: false, until: null },
        { on: true, always: false, until: null },
        { on: true, always: true, until: start + 3_600_000 },
        { on: true, always: true, until: null },
        { on: true, always: false, until: null },
      ])
    })

    it("clears a timed choice as its time runs out, and tells the app it is back to agents", () => {
      const { told, app } = wishes()
      const { store } = watched({ stayAwake: true, stayAwakeFor: { until: start + 1000 } }, app)
      expect(told.at(-1)).toEqual({ on: true, always: true, until: start + 1000 })
      vi.advanceTimersByTime(1100)
      expect(store.getSnapshot().preferences.stayAwakeFor).toBeNull()
      expect(told.at(-1)).toEqual({ on: true, always: false, until: null })
    })

    it("stops waiting for a time once stopped", () => {
      const { app } = wishes()
      const { stop, store } = watched(
        { stayAwake: true, stayAwakeFor: { until: start + 1000 } },
        app,
      )
      stop()
      vi.advanceTimersByTime(5000)
      expect(store.getSnapshot().preferences.stayAwakeFor).toEqual({ until: start + 1000 })
    })
  })

  describe("an app that came before wishes", () => {
    it("tells it whether to keep awake while agents work, as the switch says", () => {
      const told: boolean[] = []
      const { set } = watched({}, { keepAwake: (on) => told.push(on) })
      set({ stayAwake: true })
      set({ stayAwake: false })
      expect(told).toEqual([false, true, false])
    })

    it("tells it nothing again when something else changes", () => {
      const told: boolean[] = []
      const { store } = watched({}, { keepAwake: (on) => told.push(on) })
      store.update((state) => ({ ...state }))
      expect(told).toEqual([false])
    })
  })

  it("does nothing where the page can't keep the computer awake, as in a browser", () => {
    const { stop, store } = watched({}, {})
    stop()
    expect(store.getSnapshot()).toBeDefined()
  })
})
