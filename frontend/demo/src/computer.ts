import type { ComputerState } from "@novadeck/core/port"
import { createStore } from "@novadeck/core/store"

// Only a rehearsal. No pixels or input leave the page.
export const demoComputer = () => {
  const acting = createStore(false)
  const enabled = createStore(false)
  const state = createStore<ComputerState>({ available: true, holder: null })
  let fail = false
  const release = (): void => {
    state.update(({ available }) => ({ available, holder: null }))
    acting.update(() => false)
    fail = false
  }
  const set = (on: boolean): void => {
    enabled.update(() => on)
    if (!on) release()
  }
  return {
    computerUse: { enabled, set },
    computer: {
      state,
      acting,
      stop: async () => {
        if (fail) {
          fail = false
          throw new Error("Stop failed")
        }
        release()
      },
    },
    offer: (available: boolean) => {
      if (!available) release()
      state.update((current) => ({ ...current, available }))
    },
    hold: (
      holder: NonNullable<ComputerState["holder"]>,
      {
        failOnce = false,
        stopKey,
        active = false,
      }: { failOnce?: boolean; stopKey?: string; active?: boolean } = {},
    ) => {
      set(true)
      acting.update(() => active)
      fail = failOnce
      state.update(() => ({ available: true, holder, stopKey }))
    },
  }
}
