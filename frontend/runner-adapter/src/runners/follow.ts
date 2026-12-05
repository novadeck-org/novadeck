import type { Machine, Machines } from "@novadeck/core/machines"
import type { BackendAction } from "@novadeck/core/port"
import { createStore } from "@novadeck/core/store"
import type { Machine as LinkedMachine } from "@novadeck/protocol"
import type { MachineAccess } from "@novadeck/protocol/bridge"
import { connectRunner, hasCode, type Runner } from "@novadeck/runner-client"
import { incompatibility, refusalOf, WireError } from "@novadeck/wire"
import type { Transport, WireStatus } from "@novadeck/wire/client"

import type { GrowingBackend, RunnerSlice } from "./composite"

// Following other machines (architecture/multi-runner-frontend.md, 1, 4 and 5; step 3.5): the
// machines the own runner lists in `machines.watch` with an address this app can dial, each
// reached over its own connection (the desktop app's main process dials it and holds the
// credential), its runner's backend a slice of the page's composite once it answers. One that
// can't be reached keeps its projects listed from the own runner's roster (`machine/away`); one
// that signed this app out waits for the person to sign in again; one too far apart in versions
// says which side needs the update. Nothing of this runs until the page follows (`follow(true)`),
// which it does only with the Experimental `machines` switch on.

// A machine reached: its runner, what it listed as it was reached, and its word now.
export type Reached<Loaded = unknown> = {
  readonly id: string
  readonly name: string
  readonly word: () => string
  readonly runner: Runner
  readonly loaded: Loaded
}

// How this app's own connection to a machine stands.
type Reach<Loaded = unknown> =
  | { readonly state: "connecting" }
  | { readonly state: "connected"; readonly reached: Reached<Loaded> }
  | { readonly state: "reconnecting"; readonly reached: Reached<Loaded> }
  | { readonly state: "unreachable" }
  | { readonly state: "signed-out" }
  | { readonly state: "incompatible"; readonly update: "app" | "there" }

export type FollowOptions<Loaded> = {
  // The own runner: its id and name, and the machines it links to.
  readonly own: Pick<Runner, "machines" | "identity" | "supports">
  // How a machine is reached, by its runner id and the link address the own runner dials it at
  // (the desktop app's `desktopMachine`, a page's `credentialSocket`).
  readonly transport: (machine: string, url: string) => Transport
  // What the machine's runner holds, as the page lists a runner's (`loadListing`, no Home).
  readonly load: (runner: Runner) => Promise<Loaded>
  readonly connect?: (transport: Transport, options: { signal: AbortSignal }) => Promise<Runner>
  // What the app's main process knows of its credential on each machine (`watchMachineAccess`).
  readonly access?: (
    listener: (access: Readonly<Record<string, MachineAccess>>) => void,
  ) => () => void
  // Asks the app for a new credential where a machine signed it out (`signInMachine`).
  readonly signIn?: (machine: string) => Promise<boolean>
  // Told each time a machine refused this frontend's credential or ticket (UNAUTHORIZED), with the
  // refusal's reason, as `revoked`: where the frontend dials by tickets, as a page does.
  readonly refused?: (machine: string, reason: string | undefined) => void
  // How long it waits before reaching a machine again, after `attempt` failures in a row.
  readonly retryMs?: (attempt: number) => number
  // How long it waits before trying a machine too far apart in versions again.
  readonly incompatibleRetryMs?: number
}

export type Following<Loaded> = {
  readonly machines: Machines
  // Turns following on or off: off, every machine's connection ends and their slices leave.
  readonly follow: (on: boolean) => void
  // Resolves once every machine followed has answered or failed once, or after `ms`.
  readonly settled: (ms: number) => Promise<void>
  // The machines reached now, for a composite being made, its slices from the start.
  readonly reached: () => readonly Reached<Loaded>[]
  // Keeps `composite` in step: a machine reached later joins it (`slice`, made late), one that
  // ends or is unlinked leaves it, and one that can't be reached lists its kept projects.
  readonly attach: (
    composite: GrowingBackend,
    slice: (reached: Reached<Loaded>) => RunnerSlice,
  ) => () => void
  readonly close: () => void
}

// How long a connection must last for the next to start the backoff afresh.
const steadyMs = 10_000

const backoff = (attempt: number): number => Math.min(30_000, 1_000 * 2 ** Math.min(attempt, 5))

const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", done)
      resolve()
    }
    timer = setTimeout(done, ms)
    signal.addEventListener("abort", done, { once: true })
  })

// What a refused or failed connection means for its machine.
const failedReach = (error: unknown): Reach<never> => {
  if (
    error instanceof WireError &&
    hasCode(error, "UNAUTHORIZED") &&
    refusalOf(error) === "revoked"
  )
    return { state: "signed-out" }
  if (error instanceof WireError && hasCode(error, "INCOMPATIBLE_PROTOCOL"))
    return {
      state: "incompatible",
      update: incompatibility(error)?.behind === "client" ? "app" : "there",
    }
  return { state: "unreachable" }
}

// A machine as the page shows it: its link as the own runner sees it, this app's own reach of it,
// and what the app's main process knows of its credential.
export const machineState = (
  linked: LinkedMachine,
  reach: Reach | undefined,
  access: MachineAccess | undefined,
): Pick<Machine, "state" | "update"> => {
  if (linked.url === null) return { state: "not-from-here" }
  if (reach?.state === "connected") return { state: "connected" }
  if (access === "signed-out" || reach?.state === "signed-out") return { state: "signed-out" }
  if (reach?.state === "incompatible") return { state: "incompatible", update: reach.update }
  if (access === "outdated") return { state: "incompatible", update: "there" }
  if (linked.state === "refused") return { state: "refused" }
  if (reach === undefined || reach.state === "connecting") return { state: "connecting" }
  return { state: "unreachable" }
}

// The own machine's word: its runner's name folded as the runner folds a project's ("laptop";
// backend/runner's `projectWord`): lowercase, each run of anything but letters and digits one
// dash, none at either end, at most 64 characters.
export const ownWord = (name: string): string => {
  const lower = name.normalize("NFKC").toLowerCase()
  const word = lower.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "")
  let cut = ""
  for (const character of word) {
    if (cut.length + character.length > 64) break
    cut += character
  }
  return cut.replace(/-+$/, "") || "this-computer"
}

export const followMachines = <Loaded>(options: FollowOptions<Loaded>): Following<Loaded> => {
  const {
    own,
    transport,
    load,
    connect = (each, { signal }) => connectRunner(each, { signal }),
    retryMs = backoff,
    incompatibleRetryMs = 5 * 60_000,
  } = options
  const here = own.identity
  let on = false
  let closed = false
  // The machines the own runner links to, as it last said; each machine's reach; the app's access.
  let linked: readonly LinkedMachine[] = []
  // Whether the own runner has said which machines it links to since following started.
  let listed = false
  const reaches = new Map<string, Reach<Loaded>>()
  let access: Readonly<Record<string, MachineAccess>> = {}
  // Each machine's attempts in flight, stopped when it is no longer followed.
  const runs = new Map<string, AbortController>()
  // Who waits for every machine's first answer.
  const firsts = new Set<() => void>()
  const list = createStore<readonly Machine[]>([])
  const composites = new Set<{
    readonly composite: GrowingBackend
    readonly slice: (reached: Reached<Loaded>) => RunnerSlice
  }>()
  let stopWatch: (() => void) | undefined
  let stopAccess: (() => void) | undefined

  const wordOf = (id: string): string =>
    linked.find((machine) => machine.id === id)?.word ?? "another machine"

  // Every machine followed has answered or failed at least once.
  const allAnswered = (): boolean =>
    listed &&
    linked.every((machine) => {
      const reach = reaches.get(machine.id)
      return machine.url === null || (reach !== undefined && reach.state !== "connecting")
    })

  const publish = (): void => {
    if (!on || !here || linked.length === 0) {
      if (list.getSnapshot().length) list.update(() => [])
    } else {
      const self: Machine = {
        id: here.id,
        word: ownWord(here.name),
        name: here.name,
        state: "connected",
      }
      const others = linked.map((machine): Machine => ({
        id: machine.id,
        word: machine.word,
        name: machine.name,
        ...machineState(machine, reaches.get(machine.id), access[machine.id]),
        ...(machine.waiting !== undefined && { waiting: machine.waiting }),
      }))
      list.update(() => [self, ...others])
    }
    if (allAnswered()) for (const first of Array.from(firsts)) first()
  }

  // Lists a machine that can't be reached by its kept roster in every page, or nothing once it is.
  const tellAway = (machine: LinkedMachine): void => {
    const reach = reaches.get(machine.id)
    const away = reach?.state !== "connected" && reach?.state !== "reconnecting"
    const projects = away ? (machine.projects ?? []) : []
    for (const { composite } of composites) composite.tell([awayAction(machine.id, projects)])
  }

  // Adds the machine's slice to each page, or puts a new connection's in its place.
  const join = (reached: Reached<Loaded>): void => {
    for (const { composite, slice } of composites) composite.add(slice(reached))
  }
  const leave = (id: string): void => {
    for (const { composite } of composites) composite.remove(id)
  }

  const setReach = (id: string, reach: Reach<Loaded>): void => {
    reaches.set(id, reach)
    const machine = linked.find((each) => each.id === id)
    if (machine) tellAway(machine)
    publish()
  }

  // Reaches machine `id` until it is no longer followed: connects, lists, joins the pages, and
  // follows the connection until it ends for good; then tries again as its failure says.
  const reach = async (id: string, signal: AbortSignal): Promise<void> => {
    let attempt = 0
    while (!signal.aborted) {
      if (access[id] === "signed-out") {
        setReach(id, { state: "signed-out" })
        return
      }
      let runner: Runner | undefined
      const each = transport(id, linked.find((machine) => machine.id === id)?.url ?? "")
      try {
        // eslint-disable-next-line no-await-in-loop -- One connection to a machine at a time.
        runner = await connect(each, { signal })
        // eslint-disable-next-line no-await-in-loop -- Listed once reached.
        const loaded = await load(runner)
        if (signal.aborted) {
          runner.close()
          return
        }
        const reached: Reached<Loaded> = {
          id,
          name: runner.identity?.name ?? wordOf(id),
          word: () => wordOf(id),
          runner,
          loaded,
        }
        setReach(id, { state: "connected", reached })
        join(reached)
        const since = Date.now()
        // eslint-disable-next-line no-await-in-loop -- Followed until it ends.
        const end = await followConnection(runner, signal, (connected) =>
          setReach(
            id,
            connected ? { state: "connected", reached } : { state: "reconnecting", reached },
          ),
        )
        runner.close()
        // Stopped here, it already left the pages.
        if (signal.aborted) return
        tellRefused(id, end)
        const failed = failedReach(end)
        setReach(id, failed)
        // Signed out or too far apart in versions, it leaves the pages. A credential refused for
        // another reason (expired, unproved) is made again by the app: the slice stays until the
        // next connection takes its place.
        if (failed.state === "signed-out" || failed.state === "incompatible") leave(id)
        if (failed.state === "signed-out") return
        // A connection that lasted starts the backoff afresh; one ended soon after goes on
        // backing off, so a machine that keeps refusing isn't dialled in a loop.
        attempt = Date.now() - since >= steadyMs ? 0 : attempt + 1
        // eslint-disable-next-line no-await-in-loop -- Waits before trying again.
        await sleep(
          failed.state === "incompatible" ? incompatibleRetryMs : retryMs(attempt),
          signal,
        )
      } catch (error) {
        runner?.close()
        if (signal.aborted) return
        tellRefused(id, error)
        const failed = failedReach(error)
        setReach(id, failed)
        if (failed.state === "signed-out") return
        // eslint-disable-next-line no-await-in-loop -- Backs off between attempts.
        await sleep(
          failed.state === "incompatible" ? incompatibleRetryMs : retryMs(attempt),
          signal,
        )
        attempt += 1
      }
    }
  }

  const tellRefused = (id: string, error: unknown): void => {
    if (error instanceof WireError && hasCode(error, "UNAUTHORIZED"))
      options.refused?.(id, refusalOf(error))
  }

  // Starts or stops reaching each machine as the own runner's list, and following, say.
  const sync = (): void => {
    const wanted = new Set(
      on ? linked.filter((machine) => machine.url !== null).map((machine) => machine.id) : [],
    )
    for (const [id, run] of runs)
      if (!wanted.has(id)) {
        run.abort()
        runs.delete(id)
        reaches.delete(id)
        leave(id)
        for (const { composite } of composites) composite.tell([awayAction(id, [])])
      }
    for (const id of wanted)
      if (!runs.has(id)) {
        const run = new AbortController()
        runs.set(id, run)
        reaches.set(id, { state: "connecting" })
        void reach(id, run.signal)
      }
    if (on) for (const machine of linked) if (!runs.has(machine.id)) tellAway(machine)
    publish()
  }

  // Forgets a run that ended signed out, so `sync` starts another. Its loop already returned, and
  // it left the pages; a run under way is left be: its connection reaches the machine again on
  // its own, with the credential signing in made.
  const reachAgain = (id: string): void => {
    if (reaches.get(id)?.state !== "signed-out") return
    runs.delete(id)
    reaches.delete(id)
  }

  const start = (): void => {
    if (stopWatch || closed) return
    if (!own.supports("machines.watch")) {
      listed = true
      return
    }
    const machines = own.machines.watch()
    let stopped = false
    stopWatch = () => {
      stopped = true
      void machines.return?.()
    }
    void (async () => {
      for await (const each of machines) {
        if (stopped) return
        linked = each
        listed = true
        sync()
      }
    })().catch(() => {})
    stopAccess = options.access?.((next) => {
      access = next
      // A machine signed in again is reached again.
      for (const id of runs.keys()) if (next[id] !== "signed-out") reachAgain(id)
      sync()
    })
  }

  const stop = (): void => {
    stopWatch?.()
    stopWatch = undefined
    stopAccess?.()
    stopAccess = undefined
    linked = []
    listed = false
    sync()
  }

  const machines: Machines = {
    here: here?.id ?? "",
    list,
    follow: (next) => {
      if (next === on || closed) return
      on = next
      if (on) start()
      else stop()
      publish()
    },
    ...(options.signIn && {
      signIn: async (id) => {
        const signedIn = await options.signIn!(id)
        if (signedIn && !closed) {
          reachAgain(id)
          sync()
        }
        return signedIn
      },
    }),
  }

  return {
    machines,
    follow: (next) => machines.follow?.(next),
    settled: (ms) =>
      new Promise<void>((resolve) => {
        if (!on || allAnswered()) {
          resolve()
          return
        }
        const done = () => {
          clearTimeout(timer)
          firsts.delete(done)
          resolve()
        }
        const timer = setTimeout(done, ms)
        firsts.add(done)
      }),
    reached: () =>
      [...reaches.values()].flatMap((each) =>
        each.state === "connected" || each.state === "reconnecting" ? [each.reached] : [],
      ),
    attach: (composite, slice) => {
      const entry = { composite, slice }
      composites.add(entry)
      for (const each of reaches.values())
        if (each.state === "connected" || each.state === "reconnecting") join(each.reached)
      for (const machine of linked) tellAway(machine)
      return () => composites.delete(entry)
    },
    close: () => {
      closed = true
      on = false
      stop()
      composites.clear()
    },
  }
}

const awayAction = (
  machine: string,
  projects: readonly { readonly id: string; readonly name: string }[],
): BackendAction => ({ type: "machine/away", machine, projects })

// Follows a reached runner's connection: says each time it is connected or reconnecting, and
// resolves with why it ended for good (a refusal, an incompatibility), or undefined where it was
// closed here or following stopped.
const followConnection = async (
  runner: Pick<Runner, "watch" | "status">,
  signal: AbortSignal,
  told: (connected: boolean) => void,
): Promise<unknown> => {
  const statuses = runner.watch()
  const stop = () => void statuses.return?.()
  signal.addEventListener("abort", stop, { once: true })
  let last: WireStatus = runner.status
  try {
    for await (const status of statuses) {
      last = status
      if (status.state === "closed") break
      told(status.state === "connected")
    }
  } finally {
    signal.removeEventListener("abort", stop)
  }
  if (signal.aborted) return undefined
  return last.state === "closed"
    ? (last.error ?? new WireError("CLOSED", "The machine closed."))
    : undefined
}
