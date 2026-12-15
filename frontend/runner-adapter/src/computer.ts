import type { ComputerState } from "@novadeck/core/port"
import { createStore } from "@novadeck/core/store"
import type { Runner } from "@novadeck/runner-client"

import { consume } from "./streams"

// Only the runner says when control ends. A failed Stop must leave the button in reach.
export const runnerComputer = (calls: Runner["computer"]) => {
  const absent: ComputerState = { available: false, holder: null }
  const state = createStore(absent)
  let stream: ReturnType<typeof calls.watch> | undefined
  return {
    port: { state, stop: () => calls.stop() },
    follow: () => {
      if (stream) return
      const changes = calls.watch()
      stream = changes
      void consume(changes, (next) => {
        if (stream === changes) state.update(() => next)
      }).then(() => {
        if (stream !== changes) return
        stream = undefined
        state.update(() => absent)
      })
    },
    end: () => {
      const old = stream
      stream = undefined
      state.update(() => absent)
      void old?.return?.().catch(() => {})
    },
  }
}
