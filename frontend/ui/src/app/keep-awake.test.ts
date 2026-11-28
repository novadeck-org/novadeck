import type { PreferencesValue } from "@novadeck/core/types"

import { preferencesFrom } from "../preferences/preferences-storage"
import { describe, expect, it } from "../test"
import { watchKeepAwake } from "./keep-awake"

type Setting = Partial<Pick<PreferencesValue, "keepAwake">>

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
  it("tells it on at the start, as the switch is on by default", () => {
    const told: boolean[] = []
    watched({}, (on) => told.push(on))
    expect(told).toEqual([true])
  })

  it("tells it off at the start where the switch was turned off", () => {
    const told: boolean[] = []
    watched({ keepAwake: false }, (on) => told.push(on))
    expect(told).toEqual([false])
  })

  it("follows the switch", () => {
    const told: boolean[] = []
    const { set } = watched({}, (on) => told.push(on))
    set({ keepAwake: false })
    set({ keepAwake: true })
    expect(told).toEqual([true, false, true])
  })

  it("tells it nothing again when something else changes", () => {
    const told: boolean[] = []
    const { listeners } = watched({}, (on) => told.push(on))
    listeners.forEach((listener) => listener())
    expect(told).toEqual([true])
  })

  it("does nothing where the page can't keep the computer awake, as in a browser", () => {
    const { stop, listeners } = watched({})
    expect(listeners.size).toBe(0)
    stop()
  })
})
