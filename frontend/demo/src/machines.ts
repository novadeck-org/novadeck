import type { Machine, Machines } from "@novadeck/core/machines"
import { createStore } from "@novadeck/core/store"

// The demo's other machines (machines.ts in core): none, as on every runner yet, until the debug
// panel's Machines group lists some. This computer goes by "laptop".
export type DemoMachines = Machines & {
  readonly set: (list: readonly Machine[]) => void
}

export const createDemoMachines = (): DemoMachines => {
  const list = createStore<readonly Machine[]>([])
  return { here: "laptop", list, set: (next) => list.update(() => next) }
}

export const isDemoMachines = (machines: Machines | undefined): machines is DemoMachines =>
  machines !== undefined && "set" in machines
