import type { Machine, Machines } from "@novadeck/core/machines"
import { createStore } from "@novadeck/core/store"

import { describe, expect, it } from "../test"
import { watchFollowing } from "./follow-machines"
import type { UiState } from "./ui-store"

describe("following the other machines", () => {
  it("does nothing for a backend that follows none", () => {
    expect(watchFollowing(undefined, createStore({} as UiState))).toBeUndefined()
  })

  it("follows the saved choice and changes to it, independent of the update channel", () => {
    const ui = createStore({
      flags: { IS_EXPERIMENTAL: false },
      preferences: { machines: true },
    } as UiState)
    const told: boolean[] = []
    const machines: Machines = {
      here: "here",
      list: createStore<readonly Machine[]>([]),
      follow: (on) => void told.push(on),
    }
    const stop = watchFollowing(machines, ui)
    expect(told).toEqual([true])
    const change = (on: boolean) =>
      ui.update((state) => ({ ...state, preferences: { ...state.preferences, machines: on } }))
    ui.update((state) => ({ ...state, flags: { ...state.flags, IS_EXPERIMENTAL: true } }))
    expect(told).toEqual([true])
    change(false)
    change(true)
    expect(told).toEqual([true, false, true])
    stop?.()
    change(false)
    expect(told).toEqual([true, false, true])
  })
})
