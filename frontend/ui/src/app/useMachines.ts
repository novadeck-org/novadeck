import {
  awayNote,
  machineOf,
  otherMachines,
  reachable,
  type Machine,
} from "@novadeck/core/machines"
import { isWindow } from "@novadeck/core/roster"
import { createStore } from "@novadeck/core/store"
import type { Tile } from "@novadeck/core/types"
import { useMemo, useSyncExternalStore } from "react"

import type { OpenOn } from "../projects/OpenOnMachineDialog"
import type { AwayRow } from "../projects/WorkspaceSwitcher"
import { useUiState, useWorkspaceServices, useWorkspaceState } from "./controller/context"
import { machinesShownIn } from "./ui-store"

// No machines, for a backend that lists none, as every runner yet.
const none = createStore<readonly Machine[]>([])

// Whether the person sees machines (machinesShownIn).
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

const noOthers: readonly OpenOn[] = []

// The other machines things can be put on now (a project, an agent's install): those reached,
// while the person sees machines and the backend can place things there.
export const useMachinesToPlaceOn = (): readonly OpenOn[] => {
  const { machines } = useWorkspaceServices().backend
  const list = useMachines()
  const here = machines?.here
  const placing = machines?.placing !== undefined
  return useMemo(
    () =>
      !placing || here === undefined
        ? noOthers
        : otherMachines(list, here)
            .filter(reachable)
            .map(({ id, word }) => ({ id, word })),
    [list, here, placing],
  )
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
