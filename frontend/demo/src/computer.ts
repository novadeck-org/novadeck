import type { ComputerState } from "@novadeck/core/port"
import { createStore } from "@novadeck/core/store"

// Only a rehearsal. No pixels or input leave the page.
export const demoComputer = () => {
  const enabled = createStore(false)
  const state = createStore<ComputerState>({ available: true, holder: null })
  let fail = false
  const release = (): void => {
    state.update(({ available }) => ({ available, holder: null }))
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
      { failOnce = false, stopKey }: { failOnce?: boolean; stopKey?: string } = {},
    ) => {
      set(true)
      fail = failOnce
      state.update(() => ({ available: true, holder, stopKey }))
    },
  }
}
