import type { Backend } from "@novadeck/core/port"

import { machinesShownIn, type UiState, type UiStore } from "./ui-store"

// Follows the other machines while the person sees them (`machinesShownIn`: Experimental and its
// Machines switch on), and stops following them once they don't. A backend follows only where the
// switch was on as it started (connectRunnerBackend), so turning it on waits for the next start.
// Nothing is told until the app has said whether it follows experimental builds, which the
// Experimental flag waits on too: a start that already follows them isn't stopped for the moment
// before the flag is known.
export const watchFollowing = (
  machines: Backend["machines"],
  updates: Backend["updates"],
  ui: UiStore,
): (() => void) | undefined => {
  const follow = machines?.follow
  if (!follow) return undefined
  let live = true
  let stop: (() => void) | undefined
  const begin = (experimental: boolean) => {
    if (!live) return
    // Until the flag says otherwise, the channel the app said stands for it.
    let flag = ui.getSnapshot().flags.IS_EXPERIMENTAL
    let flagKnown = flag === experimental
    const wanted = (state: UiState): boolean => {
      if (state.flags.IS_EXPERIMENTAL !== flag) {
        flag = state.flags.IS_EXPERIMENTAL
        flagKnown = true
      }
      return flagKnown
        ? machinesShownIn(state)
        : experimental && state.preferences.machines === true
    }
    const apply = () => follow(wanted(ui.getSnapshot()))
    apply()
    stop = ui.subscribe(apply)
  }
  void (updates?.channel?.get() ?? Promise.resolve(undefined)).then(
    (channel) => begin(channel === "experimental"),
    () => begin(false),
  )
  return () => {
    live = false
    stop?.()
  }
}
