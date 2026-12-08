import type { Browsers, Door, SignedInBrowser, SignInLink } from "@novadeck/core/page"
import type { Store } from "@novadeck/core/store"
import type { Device, Door as WireDoor } from "@novadeck/protocol"
import type { Runner } from "@novadeck/runner-client"
import { WireError } from "@novadeck/wire"

// The browsers' side of the machines followed (architecture/multi-runner-3b-ui.md, "The seam"):
// every browser signed in through a machine, listed once by the row on that machine; each
// machine's door; and a sign-in link on one. Read over this frontend's own connection to each
// machine (the own runner's, or the one following made), again every few seconds while anything
// subscribes, and at once after a change made here.

// A device as a machine lists it: `origin` is the page it signed in from (none for a desktop
// app), `from` the runner that asked for the row (none where it signed in there).
export type DeviceRow = Pick<Device, "id" | "name" | "createdAt" | "lastSeenAt" | "connected"> & {
  readonly origin?: string | null | undefined
  readonly from?: string | null | undefined
}

// A door as the contract carries it (`{url}` or `{reason}`), as the seam's.
export const doorOf = (door: WireDoor): Door =>
  door.url !== undefined ? { url: door.url } : { reason: door.reason ?? "no-page" }

// What the store asks of one machine.
export type BrowserCalls = {
  readonly list: () => Promise<readonly DeviceRow[]>
  readonly door: () => Promise<Door>
  readonly invite: () => Promise<SignInLink>
  readonly rename: (id: string, name: string) => Promise<unknown>
  readonly revoke: (id: string) => Promise<unknown>
}

// The calls over a runner client. A runner from before pages were served has no door to tell.
export const runnerCalls = (runner: Runner): BrowserCalls => ({
  list: () => runner.devices.list(),
  door: async () =>
    runner.supports("devices.door") ? doorOf(await runner.devices.door()) : { reason: "no-page" },
  invite: () => runner.devices.invite(),
  rename: (id, name) => runner.devices.rename(id, name),
  revoke: (id) => runner.devices.revoke(id),
})

export type BrowsersOptions = {
  // Every machine followed, by its runner's id, the own one first.
  readonly machines: () => readonly string[]
  // The calls to each machine reached now; undefined where none reaches it.
  readonly callsOf: (machine: string) => BrowserCalls | undefined
  // This browser's device id on the machine it signed in through, where this frontend is one.
  readonly thisOne?: () => { readonly machine: string; readonly device: string } | undefined
  // Signs this browser itself out, as the page does (`Page.signOut`), where this frontend is one.
  readonly signOutHere?: () => Promise<void>
  // What the own machine is called while no other is followed (`Browsers.ownWord`).
  readonly ownWord?: string
  // How often what is subscribed to is read again.
  readonly everyMs?: number
}

const unreached = (): WireError =>
  new WireError("DISCONNECTED", "This app can't reach that machine now.")

// A browser that signed in on this machine itself: one a desktop app isn't, nor a row another
// runner asked for (a pass for a browser that signed in elsewhere).
const signedInHere = (row: DeviceRow): boolean =>
  row.origin !== undefined && row.origin !== null && (row.from ?? null) === null

const sameDoors = (a: Readonly<Record<string, Door>>, b: Readonly<Record<string, Door>>): boolean =>
  JSON.stringify(a) === JSON.stringify(b)

export const machineBrowsers = (
  options: BrowsersOptions,
): Browsers & { close: () => void; readAgain: () => Promise<void> } => {
  const { machines, callsOf, thisOne = () => undefined, signOutHere, everyMs = 5_000 } = options
  let list: readonly SignedInBrowser[] | null = null
  let doors: Readonly<Record<string, Door>> = {}
  const listListeners = new Set<() => void>()
  const doorListeners = new Set<() => void>()
  let timer: ReturnType<typeof setInterval> | undefined
  let reading: Promise<void> | undefined
  let closed = false

  const calls = (machine: string): BrowserCalls => {
    const each = callsOf(machine)
    if (!each) throw unreached()
    return each
  }

  const browser = (machine: string, row: DeviceRow): SignedInBrowser => {
    const here = thisOne()
    const self = here?.machine === machine && here.device === row.id
    return {
      id: row.id,
      name: row.name,
      through: machine,
      lastSeenAt: row.lastSeenAt,
      connected: row.connected,
      thisOne: self,
      origin: row.origin ?? null,
      rename: async (name) => {
        await calls(machine).rename(row.id, name)
        await readAgain()
      },
      signOut: async () => {
        if (self && signOutHere) return signOutHere()
        await calls(machine).revoke(row.id)
        await readAgain()
      },
    }
  }

  const readOnce = async (): Promise<void> => {
    const ids = machines()
    const answers = await Promise.all(
      ids.map(async (machine) => {
        const each = callsOf(machine)
        if (!each) return { machine, rows: undefined, door: { reason: "unreachable" } as Door }
        const [rows, door] = await Promise.allSettled([each.list(), each.door()])
        return {
          machine,
          rows: rows.status === "fulfilled" ? rows.value : undefined,
          door: door.status === "fulfilled" ? door.value : ({ reason: "unreachable" } as Door),
        }
      }),
    )
    if (closed) return
    const nextDoors = Object.fromEntries(answers.map(({ machine, door }) => [machine, door]))
    if (!sameDoors(doors, nextDoors)) {
      doors = nextDoors
      for (const listener of doorListeners) listener()
    }
    const listed = answers.filter((each) => each.rows !== undefined)
    // None answered: what was listed stays until one does.
    if (listed.length === 0 && list === null) return
    list = listed
      .flatMap(({ machine, rows }) =>
        rows!.filter(signedInHere).map((row) => ({ row, browser: browser(machine, row) })),
      )
      .toSorted((a, b) => a.row.createdAt - b.row.createdAt)
      .map(({ browser: each }) => each)
    for (const listener of listListeners) listener()
  }

  const read = (): Promise<void> => {
    reading ??= readOnce()
      .catch(() => {})
      .finally(() => {
        reading = undefined
      })
    return reading
  }

  // Read after a change made here: a read already under way may have started before it.
  const readAgain = async (): Promise<void> => {
    await reading
    await read()
  }

  const watched = (): boolean => listListeners.size + doorListeners.size > 0
  const start = (): void => {
    if (timer !== undefined || closed) return
    void read()
    timer = setInterval(() => void read(), everyMs)
  }
  const stop = (): void => {
    if (watched()) return
    clearInterval(timer)
    timer = undefined
  }
  const store = <T>(listeners: Set<() => void>, snapshot: () => T): Store<T> => ({
    getSnapshot: snapshot,
    subscribe: (listener) => {
      listeners.add(listener)
      start()
      return () => {
        listeners.delete(listener)
        stop()
      }
    },
  })

  return {
    list: store(listListeners, () => list),
    doors: store(doorListeners, () => doors),
    signInLink: async (machine) => calls(machine).invite(),
    ...(options.ownWord !== undefined && { ownWord: options.ownWord }),
    // Read again after a change made elsewhere in this frontend, as a door opened.
    readAgain,
    close: () => {
      closed = true
      clearInterval(timer)
      listListeners.clear()
      doorListeners.clear()
    },
  }
}
