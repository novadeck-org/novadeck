import type { PreferencesValue } from "@novadeck/core/types"

import { preferencesFrom } from "../preferences/preferences-storage"
import { describe, expect, it } from "../test"
import { watchKeepAwake } from "./keep-awake"

type Setting = Partial<Pick<PreferencesValue, "stayAwake">>

// A store with the switch, and what the app was told.
const watched = (start: Setting, keepAwake?: (on: boolean) => void) => {
  let setting: Setting = start
  const listeners = new Set<() => void>()
  const store = {
    getSnapshot: () => ({ preferences: preferencesFrom(setting) }),
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
  const set = (next: Setting): void => {
    setting = { ...setting, ...next }
    listeners.forEach((listener) => listener())
  }
  return { stop: watchKeepAwake(store, keepAwake), set, listeners }
}

describe("telling the app to keep the computer awake", () => {
  it("tells it off at the start, as the switch is off by default", () => {
    const told: boolean[] = []
    watched({}, (on) => told.push(on))
    expect(told).toEqual([false])
  })

  it("tells it on at the start where the switch was turned on", () => {
    const told: boolean[] = []
    watched({ stayAwake: true }, (on) => told.push(on))
    expect(told).toEqual([true])
  })

  it("follows the switch", () => {
    const told: boolean[] = []
    const { set } = watched({}, (on) => told.push(on))
    set({ stayAwake: true })
    set({ stayAwake: false })
    expect(told).toEqual([false, true, false])
  })

  it("tells it nothing again when something else changes", () => {
    const told: boolean[] = []
    const { listeners } = watched({}, (on) => told.push(on))
    listeners.forEach((listener) => listener())
    expect(told).toEqual([false])
  })

  it("does nothing where the page can't keep the computer awake, as in a browser", () => {
    const { stop, listeners } = watched({})
    expect(listeners.size).toBe(0)
    stop()
  })
})
