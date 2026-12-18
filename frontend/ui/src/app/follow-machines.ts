import type { Backend } from "@novadeck/core/port"

import { machinesShownIn, type UiStore } from "./ui-store"

// Only windows opened with Machines on have a follower. Others offer a reload in Preferences.
export const watchFollowing = (
  machines: Backend["machines"],
  ui: UiStore,
): (() => void) | undefined => {
  const follow = machines?.follow
  if (!follow) return undefined
  let following = machinesShownIn(ui.getSnapshot())
  follow(following)
  return ui.subscribe(() => {
    const next = machinesShownIn(ui.getSnapshot())
    if (next === following) return
    following = next
    follow(next)
  })
}
