import type { ViewMode } from "@novadeck/core/types"

import { useDesktop } from "../shell/desktop"
import { useWorkspaceState } from "./controller/context"
import { currentState, shownView } from "./selectors"

// The view the session on screen shows here: the person's choice, or Focus on a phone's layout
// (shell/desktop.ts). What depends on the view on screen reads this, not the session's choice.
export const useShownView = (): ViewMode => {
  const desktop = useDesktop()
  return shownView(
    useWorkspaceState((workspace) => currentState(workspace).view),
    desktop,
  )
}
