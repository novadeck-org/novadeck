import type { Store } from "./store"

// Machines: other computers whose runners this one is linked to, so a project's terminals can run
// on them too while the person works from here (design/explorations/machines in the workspace).
// No runner links to another yet, so no runner offers them: only the demo does, from its debug
// panel. Until a backend lists a machine, nothing of this shows.

// Another machine, by its hostname, and whether its runner can be reached now. Its terminals
// keep running there while it can't be.
export type Machine = {
  readonly name: string
  readonly reachable: boolean
}

export type Machines = {
  // This computer's hostname, as its runner names itself.
  readonly here: string
  // The other machines, in the order the backend lists them; empty while there are none.
  readonly list: Store<readonly Machine[]>
}

// Where a new terminal opens unless the person picks a machine: beside the selected one, on its
// machine, while that machine can be reached; here otherwise (undefined).
export const defaultMachine = (
  list: readonly Machine[],
  selected: string | undefined,
): string | undefined =>
  list.some((machine) => machine.name === selected && machine.reachable) ? selected : undefined

// The machine a terminal runs on, as the backend lists it; undefined for one that runs here.
// One the backend no longer lists reads as unreachable: its terminal still says where it is.
export const machineOf = (
  list: readonly Machine[],
  name: string | undefined,
): Machine | undefined =>
  name === undefined
    ? undefined
    : (list.find((machine) => machine.name === name) ?? { name, reachable: false })
