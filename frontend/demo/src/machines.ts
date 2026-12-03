import type { MachineLink, MachineLinks } from "@novadeck/core/machine-links"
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

// The demo's linked machines (Preferences > Machines, Experimental): none until the debug panel
// links some. An invite is one made-up line; a join links "vps" whatever the code.
export type DemoMachineLinks = MachineLinks & {
  readonly set: (list: readonly MachineLink[]) => void
}

export const demoVps: MachineLink = {
  id: "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a",
  name: "vps",
  word: "vps",
  url: "wss://vps.example/api/link",
  state: "connected",
  since: Date.UTC(2026, 11, 1),
}

export const createDemoMachineLinks = (): DemoMachineLinks => {
  const list = createStore<readonly MachineLink[]>([])
  const find = (id: string) => {
    const found = list.getSnapshot().find((each) => each.id === id)
    if (!found) throw new Error("That machine isn't linked.")
    return found
  }
  return {
    list,
    set: (next) => list.update(() => next),
    invite: async () => ({
      code: "wss://laptop.example/api/link#ndi_demo",
      runnerName: "laptop",
      expiresAt: Date.now() + 10 * 60_000,
    }),
    join: async () => {
      list.update((links) => [...links.filter((each) => each.id !== demoVps.id), demoVps])
      return demoVps
    },
    remove: async (id) => {
      list.update((links) => links.filter((each) => each.id !== id))
    },
    rename: async (id, word) => {
      const renamed = { ...find(id), word }
      list.update((links) => links.map((each) => (each.id === id ? renamed : each)))
      return renamed
    },
  }
}

export const isDemoMachineLinks = (links: MachineLinks | undefined): links is DemoMachineLinks =>
  links !== undefined && "set" in links
