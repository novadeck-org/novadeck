import { machineOf, type Machine } from "@novadeck/core/machines"
import { isWindow } from "@novadeck/core/roster"
import { createStore } from "@novadeck/core/store"
import type { Tile } from "@novadeck/core/types"
import { useSyncExternalStore } from "react"

import { useWorkspaceServices } from "./controller/context"

// No machines, for a backend that lists none, as every runner yet.
const none = createStore<readonly Machine[]>([])

// The other machines the backend lists (machines.ts); none where it lists none.
export const useMachines = (): readonly Machine[] => {
  const list = useWorkspaceServices().backend.machines?.list ?? none
  return useSyncExternalStore(list.subscribe, list.getSnapshot, list.getSnapshot)
}

// The machine a terminal runs on, where that isn't here; never a window's.
export const useMachineOf = (tile: Tile): Machine | undefined => {
  const list = useMachines()
  return isWindow(tile) ? undefined : machineOf(list, tile.machine)
}
