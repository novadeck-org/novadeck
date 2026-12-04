import { awayNote, machineOf, type Machine } from "@novadeck/core/machines"
import { isWindow } from "@novadeck/core/roster"
import { createStore } from "@novadeck/core/store"
import type { Tile } from "@novadeck/core/types"
import { useMemo, useSyncExternalStore } from "react"

import type { AwayRow } from "../projects/WorkspaceSwitcher"
import { useUiState, useWorkspaceServices, useWorkspaceState } from "./controller/context"
import type { UiState } from "./ui-store"

// No machines, for a backend that lists none, as every runner yet.
const none = createStore<readonly Machine[]>([])

// Whether the person sees machines: Experimental and its Machines switch on. Off, the app shows
// one machine's worth, as with one runner, whatever the backend lists.
export const machinesShownIn = (state: UiState): boolean =>
  state.flags.IS_EXPERIMENTAL && state.preferences.machines === true
export const useMachinesShown = (): boolean => useUiState(machinesShownIn)

// The machines the backend lists, this one among them (machines.ts); none where it lists none,
// and none while the person doesn't see machines.
export const useMachines = (): readonly Machine[] => {
  const list = useWorkspaceServices().backend.machines?.list ?? none
  const listed = useSyncExternalStore(list.subscribe, list.getSnapshot, list.getSnapshot)
  return useMachinesShown() ? listed : none.getSnapshot()
}

// The machine a terminal runs on, where that isn't here, while the person sees machines; never a
// window's.
export const useMachineOf = (tile: Tile): Machine | undefined => {
  const list = useMachines()
  const shown = useMachinesShown()
  const here = useWorkspaceServices().backend.machines?.here
  return isWindow(tile) || !shown ? undefined : machineOf(list, tile.machine, here)
}

const noAway: readonly AwayRow[] = []

// The projects on machines that can't be reached (machines.ts), greyed in the switcher, while the
// person sees machines.
export const useAwayProjects = (): readonly AwayRow[] => {
  const away = useWorkspaceState((workspace) => workspace.away)
  const list = useMachines()
  const shown = useMachinesShown()
  return useMemo(
    () =>
      !shown || !away?.length
        ? noAway
        : away.map(({ id, name, machine }) => ({
            id,
            name,
            note: awayNote(list.find((each) => each.id === machine)),
          })),
    [away, list, shown],
  )
}
