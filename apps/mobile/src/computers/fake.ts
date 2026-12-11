import type {
  AddResult,
  Blocked,
  Computer,
  ComputerEvents,
  ComputerViewPlugin,
  Rect,
  Store,
} from "./plugin"

// `ComputerView` without a phone: a list kept in memory, for the shell's tests and for
// `pnpm dev` in a browser. It opens nothing. A test says how the next Add ends and raises the
// events native code would.

type Listener = (event: never) => void

export type Fake = ComputerViewPlugin & {
  /**
   * Each call the shell made, as `name` or `name id`, in order. A call that should carry nothing
   * (the link is native code's alone) is recorded as `name with arguments` if it carried any.
   */
  readonly calls: readonly string[]
  /** The rect of the system's Paste button, where the shell has placed one. */
  readonly pasteRect: () => Rect | null
  /** Whether the shell last said a screen is over the list. */
  readonly backIsShells: () => boolean
  /** How the next `scan` or `paste` ends, in place of adding a computer. */
  readonly endNextAdd: (result: AddResult) => void
  /** Raises an event, as native code does. */
  readonly raise: <Name extends keyof ComputerEvents>(
    name: Name,
    event: ComputerEvents[Name],
  ) => void
  /** Puts a computer in the list, or replaces the one with its id, as a pairing does. */
  readonly put: (computer: Computer) => void
}

export type FakeOptions = {
  readonly computers?: readonly Computer[]
  readonly blocked?: Blocked
  /** Whether a removed computer's store is deleted at once (Android, mostly) or later (iOS). */
  readonly gone?: boolean
}

/** A row as native code lists a computer it has just added. */
export const computer = (number: number, fields: Partial<Computer> = {}): Computer => ({
  id: `computer-${number}`,
  origin: `https://${"abcdefghijklmnopqrstuvwxyz".at(number % 26)!.repeat(26)}.novadeck.link`,
  name: `Computer ${number}`,
  added: Date.UTC(2026, 11, number),
  state: "paired",
  ...fields,
})

const bare = (name: string, given: readonly unknown[]): string =>
  given.length === 0 ? name : `${name} with arguments`

export const fake = (options: FakeOptions = {}): Fake => {
  let computers = [...(options.computers ?? [])]
  let stores: Store[] = computers.map(({ id }) => ({ id: `store-of-${id}`, state: "kept" }))
  let next: AddResult | undefined
  let pasteRect: Rect | null = null
  let over = false
  let count = computers.length
  const calls: string[] = []
  const listeners = new Map<keyof ComputerEvents, Listener[]>()

  const add = async (): Promise<AddResult> => {
    if (next) {
      const result = next
      next = undefined
      return result
    }
    count += 1
    const added = computer(count, { state: "notFinished", added: Date.now() })
    computers = [...computers, added]
    stores = [...stores, { id: `store-of-${added.id}`, state: "kept" }]
    return { outcome: "opened", id: added.id, origin: added.origin, already: false }
  }

  return {
    calls,
    pasteRect: () => pasteRect,
    backIsShells: () => over,
    endNextAdd: (result) => {
      next = result
    },
    raise: (name, event) => {
      for (const listener of listeners.get(name) ?? []) listener(event as never)
    },
    put: (each) => {
      computers = computers.some(({ id }) => id === each.id)
        ? computers.map((existing) => (existing.id === each.id ? each : existing))
        : [...computers, each]
    },
    scan: (...given: unknown[]) => {
      calls.push(bare("scan", given))
      return add()
    },
    paste: (...given: unknown[]) => {
      calls.push(bare("paste", given))
      return add()
    },
    pasteControl: async ({ rect }) => {
      calls.push(rect ? "pasteControl" : "pasteControl null")
      pasteRect = rect
    },
    overList: async (said) => {
      over = said.over
    },
    openInBrowser: async (...given: unknown[]) => {
      calls.push(bare("openInBrowser", given))
    },
    open: async ({ id }) => {
      calls.push(`open ${id}`)
    },
    close: async ({ id }) => {
      calls.push(`close ${id}`)
    },
    clear: async ({ id }) => {
      calls.push(`clear ${id}`)
      const gone = options.gone ?? true
      computers = computers.filter((each) => each.id !== id)
      stores = stores.flatMap((store) =>
        store.id !== `store-of-${id}` ? [store] : gone ? [] : [{ ...store, state: "removing" }],
      )
      return { gone }
    },
    list: async () => {
      calls.push("list")
      return options.blocked ? { computers, blocked: options.blocked } : { computers }
    },
    rename: async ({ id, name }) => {
      calls.push(`rename ${id}`)
      computers = computers.map((each) => (each.id === id ? { ...each, name } : each))
    },
    stores: async () => ({ stores }),
    addListener: async (name, listener) => {
      const held = listeners.get(name) ?? []
      listeners.set(name, held)
      held.push(listener)
      return {
        remove: async () => {
          const at = held.indexOf(listener)
          if (at !== -1) held.splice(at, 1)
        },
      }
    },
  }
}

/** The list `pnpm dev` shows in a browser: one of each kind of row. */
export const demo = (): ComputerViewPlugin =>
  fake({
    computers: [
      computer(1, { name: "Studio" }),
      computer(2, { name: "Laptop", state: "notFinished" }),
      computer(3, { name: "Old desktop", state: "pairAgain" }),
    ],
    gone: false,
  })
