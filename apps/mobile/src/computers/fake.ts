import type { AddResult, ComputerEvents, ComputerViewPlugin, Pool, Rect, Registry } from "./plugin"

// A browser-only stand-in. It handles no pairing codes.
type Listener = (event: never) => void
export type FakeOptions = Partial<Registry> & { told?: boolean }
export type Fake = ComputerViewPlugin & {
  calls: string[]
  pasteRect(): Rect | null
  backIsShells(): boolean
  endNextAdd(result: AddResult): void
  raise<Name extends keyof ComputerEvents>(name: Name, event: ComputerEvents[Name]): void
}

export const fake = (options: FakeOptions = {}): Fake => {
  let pool: Pool | undefined = options.pool
  let unconfirmed = options.unconfirmed ?? false
  let next: AddResult | undefined
  let pasteRect: Rect | null = null
  let over = false
  const calls: string[] = []
  const listeners = new Map<keyof ComputerEvents, Set<Listener>>()
  const openNew = (): AddResult => {
    pool = { id: "demo-pool", state: "paired" }
    return { outcome: "opened", id: pool.id }
  }
  const add = async (method: string, given: unknown[]): Promise<AddResult> => {
    calls.push(given.length ? method + " with arguments" : method)
    const result = next
    next = undefined
    return result ?? (pool ? { outcome: "replace", id: pool.id } : openNew())
  }
  return {
    calls,
    pasteRect: () => pasteRect,
    backIsShells: () => over,
    endNextAdd: (result) => {
      next = result
    },
    raise(name, event) {
      for (const listener of listeners.get(name) ?? []) listener(event as never)
    },
    scan: (...args: unknown[]) => add("scan", args),
    paste: (...args: unknown[]) => add("paste", args),
    async pasteControl({ rect }) {
      pasteRect = rect
    },
    async overList({ over: active }) {
      over = active
    },
    async openInBrowser() {
      calls.push("browser")
    },
    async open({ id }) {
      calls.push("open " + id)
    },
    async cancelReplacement() {
      calls.push("cancel")
    },
    async unpair({ id, replace }) {
      if (id !== pool?.id) throw new Error("stale")
      calls.push((replace ? "replace " : "unpair ") + id)
      pool = undefined
      unconfirmed = options.told === false
      return { told: !unconfirmed }
    },
    async finish({ replace }) {
      calls.push("finish")
      unconfirmed = false
      return replace ? openNew() : { outcome: "cancelled" }
    },
    async list() {
      calls.push("list")
      return {
        unconfirmed,
        ...(pool && { pool }),
        ...(options.blocked && { blocked: options.blocked }),
      }
    },
    async stores() {
      return { stores: [] }
    },
    async addListener(name, listener) {
      const held = listeners.get(name) ?? new Set<Listener>()
      listeners.set(name, held)
      held.add(listener)
      return {
        remove: async () => {
          held.delete(listener)
        },
      }
    },
  }
}

export const demo = (): ComputerViewPlugin => {
  const scenario = new URLSearchParams(location.search).get("demo")
  if (scenario === "locked" || scenario === "updateWebView") return fake({ blocked: scenario })
  if (scenario === "warning") return fake({ unconfirmed: true })
  if (scenario === "restore") return fake({ pool: { id: "demo-pool", state: "pairAgain" } })
  if (!scenario) return fake()
  const plugin = fake({ pool: { id: "demo-pool", state: "paired" }, told: scenario !== "offline" })
  if (scenario === "process" || scenario === "load")
    plugin.open = async ({ id }) => plugin.raise("failed", { id, kind: scenario })
  return plugin
}
