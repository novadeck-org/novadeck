import type { AwakeFor } from "@novadeck/core/desktop/keep-awake"
import type { Backend } from "@novadeck/core/port"
import { useEffect, useState } from "react"

import { FooterAwake } from "../shell/FooterAwake"
import { useUiState, useWorkspaceServices } from "./controller/context"

/**
 * The footer's coffee cup wired to the app: the choice is this device's saved preference, and
 * whether the computer is being kept awake right now is the app's word, which it gives on each
 * change. Render it only while Keep awake is on and the app takes a wish and says whether it holds.
 */
export const FooterAwakeCup = ({
  holding: listen,
}: {
  readonly holding: NonNullable<Backend["keepAwakeHolding"]>
}): React.JSX.Element => {
  const { commands, ui } = useWorkspaceServices()
  const choice = useUiState((state) => state.preferences.stayAwakeFor)
  const [holding, setHolding] = useState(false)
  useEffect(() => listen(setHolding), [listen])
  const choose = (next: AwakeFor | null): void =>
    commands.updatePreferences({ ...ui.getSnapshot().preferences, stayAwakeFor: next })
  return <FooterAwake choice={choice} holding={holding} onChoose={choose} />
}
