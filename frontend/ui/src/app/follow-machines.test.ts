import type { Backend } from "@novadeck/core/port"
import { createStore } from "@novadeck/core/store"

import { describe, eventually, expect, it } from "../test"
import { watchFollowing } from "./follow-machines"
import type { UiState } from "./ui-store"

type Channel = "stable" | "experimental"

// A UI whose Experimental flag and Machines switch are as given, an app on `channel`, and what
// the watcher told the machines to do.
const watched = ({
  flag,
  machines,
  channel,
}: {
  readonly flag: boolean
  readonly machines: boolean
  readonly channel: Channel
}) => {
  const ui = createStore({
    flags: { IS_EXPERIMENTAL: flag },
    preferences: { machines },
  } as unknown as UiState)
  const told: boolean[] = []
  const backendMachines = {
    here: "here",
    list: createStore([]),
    follow: (on: boolean) => void told.push(on),
  } as unknown as Backend["machines"]
  const updates = { channel: { get: async () => channel } } as unknown as Backend["updates"]
  const stop = watchFollowing(backendMachines, updates, ui)
  const set = (next: { flag?: boolean; machines?: boolean }) =>
    ui.update((state) => ({
      ...state,
      flags: { ...state.flags, IS_EXPERIMENTAL: next.flag ?? state.flags.IS_EXPERIMENTAL },
      preferences: {
        ...state.preferences,
        machines: next.machines ?? state.preferences.machines === true,
      },
    }))
  return { told, stop, set }
}

describe("following the other machines while the person sees them", () => {
  it("does nothing for a backend that follows none", () => {
    const ui = createStore({} as UiState)
    expect(watchFollowing(undefined, undefined, ui)).toBeUndefined()
  })

  it("follows them on an experimental app with the switch on, before the flag is known", async () => {
    const { told } = watched({ flag: false, machines: true, channel: "experimental" })
    await eventually(() => expect(told).toEqual([true]))
  })

  it("never follows them with the switch off, as an app before it", async () => {
    const { told, set } = watched({ flag: true, machines: false, channel: "experimental" })
    await eventually(() => expect(told).toEqual([false]))
    set({ flag: true })
    expect(told.every((on) => !on)).toBe(true)
  })

  it("never follows them on a stable app, whatever the switch says", async () => {
    const { told } = watched({ flag: false, machines: true, channel: "stable" })
    await eventually(() => expect(told).toEqual([false]))
  })

  it("follows them as the switch turns on, and stops as it or the flag turns off", async () => {
    const { told, set } = watched({ flag: true, machines: false, channel: "experimental" })
    await eventually(() => expect(told).toEqual([false]))
    set({ machines: true })
    expect(told.at(-1)).toBe(true)
    set({ flag: false })
    expect(told.at(-1)).toBe(false)
  })

  it("tells nothing once stopped, even of a channel that answers late", async () => {
    const { told, stop } = watched({ flag: true, machines: true, channel: "experimental" })
    stop?.()
    await Promise.resolve()
    await Promise.resolve()
    expect(told).toEqual([])
  })
})
