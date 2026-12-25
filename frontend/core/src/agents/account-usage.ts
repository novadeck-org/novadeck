import { farClock } from "../far-clock"
import { harnesses } from "../harnesses"
import type { AgentUsage, Workspace } from "../types"
import { day, hour, minute } from "../units"
import type { Telemetry } from "./telemetry"

const minutesPerHour = hour / minute
const minutesPerDay = day / minute

// A window's length as people say it: "5h", "7d", or minutes when neither fits.
const windowName = (minutes: number | null): string => {
  if (minutes === null) return "limit"
  if (minutes % minutesPerDay === 0) return `${minutes / minutesPerDay}d`
  if (minutes % minutesPerHour === 0) return `${minutes / minutesPerHour}h`
  return `${minutes}m`
}

// The agents whose subscriptions Novadeck hears of, by program name, as people call them.
const agentNames: Readonly<Record<string, string>> = Object.fromEntries(
  harnesses.map(({ id, name }) => [id, name]),
)

// One of a subscription's limit windows: its length as people say it ("5h", "7d"), the
// models it covers where it doesn't cover them all (`scope`, "Fable"), its `label`, as it is
// shown: its length, or for a model's the models alone ("Fable"), with its length before
// them only where the same models have windows of more than one length ("5h Spark"), how
// much of it is used, as a fraction, and when it resets, where its agent says.
export type UsageWindow = {
  // Which of its agent's windows it is, as two of the same length share a name.
  readonly key: string
  readonly name: string
  readonly scope?: string
  readonly label: string
  readonly minutes: number | null
  readonly used: number
  readonly resetsAt: number | null
}

// Shortest first; of one length, the account's own before a scoped one, then by scope.
const windowOrder = (a: UsageWindow, b: UsageWindow): number =>
  (a.minutes ?? Infinity) - (b.minutes ?? Infinity) ||
  Number(a.scope !== undefined) - Number(b.scope !== undefined) ||
  (a.scope ?? "").localeCompare(b.scope ?? "")

// An agent's account limits as its program told the runner, whichever terminals run: the
// windows a terminal's telemetry would hold, and when they were read, in epoch milliseconds.
export type AccountReading = {
  readonly program: string
  // As AgentAccount's.
  readonly machine?: string
  readonly limits: AgentUsage["limits"]
  readonly at: number
}

// How far apart two readings may tell one window's reset: the status line tells it to the
// second, the account's own answer to the microsecond, each a little off the other.
const sameReset = minute

// The least used of a window that shows as used at all: less rounds to 0%.
const leastShown = 0.005

// How old the reading of an account with no running terminal gets before it is stale.
export const staleAfter = 15 * minute

// What one agent's subscription has left. Its kind says how it's limited: by windows of
// time, each used up to a share and reset, as every agent that reports limits does now.
// One paid by credits, with a balance and no windows, would be another kind. A windowed
// one has its windows, shortest first, and the one most used of those that limit the work
// under way, which says it at a glance.
export type AgentAccount = {
  readonly kind: "windows"
  readonly program: string
  // The machine whose account it is, by its runner's id; absent for the own machine's, so one
  // machine's accounts are as they ever were.
  readonly machine?: string
  readonly name: string
  readonly windows: readonly UsageWindow[]
  readonly busiest: UsageWindow
  // For an account with no running terminal: when its limits were read, and whether that is
  // too long ago to be current. Absent while a terminal of it runs, whose own reports the
  // pill follows.
  readonly reading?: { readonly at: number; readonly stale: boolean }
}

// A running terminal's place in the telemetry: the session that holds it
// (`${projectId}/${workspaceSessionId}`), its id, and the program it runs.
export type AgentSeat = {
  readonly context: string
  readonly id: string
  readonly program: string
  // The machine it runs on, by its runner's id, where that isn't the own one (as the
  // roster's terminal says it).
  readonly machine?: string
}

// Where the machines are named: the own runner's id, whose terminals run here, and each
// machine's word by its id, as the footer says "on vps".
export type MachineWords = {
  readonly here?: string
  readonly words: Readonly<Record<string, string>>
}

// What an account is kept by in the order: its program alone on the own machine, as it was
// before machines, so a saved order still applies; another machine's adds its id.
export const accountKey = (account: { program: string; machine?: string }): string =>
  account.machine === undefined ? account.program : `${account.program}@${account.machine}`

// Every running terminal in every session: subscriptions are the account's, whichever
// reports them.
export const runningSeats = (workspace: Workspace): readonly AgentSeat[] =>
  workspace.projects.flatMap((project) =>
    project.history.flatMap((session) =>
      session.state.roster.terminals.flatMap((terminal) =>
        // Nova runs on Novadeck's model: nothing of it is the person's pi account.
        terminal.state === "running" && !terminal.nova
          ? [
              {
                context: `${project.id}/${session.id}`,
                id: terminal.id,
                program: terminal.process,
                ...(terminal.machine !== undefined && { machine: terminal.machine }),
              },
            ]
          : [],
      ),
    ),
  )

export const sameSeats = (a: readonly AgentSeat[], b: readonly AgentSeat[]): boolean =>
  a.length === b.length &&
  a.every(
    (seat, index) =>
      seat.context === b[index]!.context &&
      seat.id === b[index]!.id &&
      seat.program === b[index]!.program &&
      seat.machine === b[index]!.machine,
  )

// Where an agent's subscription stands among the others until the person moves it: in
// this order, then any other agent after them.
const defaultOrder: readonly string[] = harnesses.map(({ id }) => id)

const rank = (account: AgentAccount, order: readonly string[]): number => {
  const { program } = account
  // Another machine's account the person never moved takes its agent's place.
  const own = order.indexOf(accountKey(account))
  const placed = own >= 0 ? own : order.indexOf(program)
  if (placed >= 0) return placed
  const known = defaultOrder.indexOf(program)
  return order.length + (known >= 0 ? known : defaultOrder.length)
}

// Each agent's subscription, as its running terminals (`seats`) report it in `telemetry`
// and as the runner last read it from the agent's program (`readings`), in the order the
// person left them (`order`, by program), then the default one; never by how much is used,
// so a subscription stays where it was looked for. A subscription is the account's, so
// every terminal of an agent reports the same windows; of two readings of a window the one
// resetting later is the newer, and of two resetting together, within a minute, the one
// used more. A window
// whose reset has passed says nothing until its agent reports again. An account with no
// running terminal shows while something of it is used, as much as rounds to 1%, from its
// reading alone. Terminals
// that report no limits, as an API-key account's don't, leave their agent out where the
// runner read none. A window is matched across terminals by its length and scope; two of
// the same length and scope in one reading are two quotas all the same, so they stay apart,
// matched by order.
export const accountUsage = (
  seats: readonly AgentSeat[],
  telemetry: Telemetry,
  now = Date.now(),
  order: readonly string[] = [],
  machines: MachineWords = { words: {} },
  readings: readonly AccountReading[] = [],
): readonly AgentAccount[] => {
  // An agent signed in on each machine has an account on each; a machine's own is what says
  // no machine, or this one's.
  const byAgent = new Map<string, Map<string, UsageWindow>>()
  const places = new Map<string, { program: string; machine?: string }>()
  const placeOf = (program: string, from: string | undefined) => {
    const machine = from === machines.here ? undefined : from
    const where = { program, ...(machine !== undefined && { machine }) }
    return { place: accountKey(where), where }
  }
  // Merges one report's windows into the account's.
  const add = (
    { place, where }: ReturnType<typeof placeOf>,
    limits: AgentUsage["limits"],
  ): void => {
    const seen = new Map<string, number>()
    for (const limit of limits) {
      const name = windowName(limit.minutes)
      const label = limit.scope === undefined ? name : `${name} ${limit.scope}`
      const nth = seen.get(label) ?? 0
      seen.set(label, nth + 1)
      if (limit.resetsAt !== null && limit.resetsAt <= now) continue
      const key = `${label}#${nth}`
      const windows = byAgent.get(place) ?? new Map<string, UsageWindow>()
      byAgent.set(place, windows)
      places.set(place, where)
      const known = windows.get(key)
      // Two sources tell one reset some milliseconds or a second apart, which is no later
      // window: only a reset well past the known one is.
      const later = (limit.resetsAt ?? 0) - (known?.resetsAt ?? 0)
      const same = Math.abs(later) < sameReset
      if (!known || (!same && later > 0) || (same && limit.used > known.used))
        windows.set(key, {
          key,
          name,
          ...(limit.scope !== undefined && { scope: limit.scope }),
          label,
          minutes: limit.minutes,
          used: limit.used,
          resetsAt: limit.resetsAt,
        })
    }
  }
  // The accounts with a running terminal, and the models each one's terminals run, as their
  // records name them.
  const running = new Set<string>()
  const models = new Map<string, string[]>()
  for (const seat of seats) {
    const { context, id, program } = seat
    if (!agentNames[program]) continue
    const at = placeOf(program, seat.machine)
    running.add(at.place)
    const model = telemetry[context]?.[id]?.model
    if (model) models.set(at.place, [...(models.get(at.place) ?? []), model.toLowerCase()])
    add(at, telemetry[context]?.[id]?.limits ?? [])
  }
  const readAt = new Map<string, number>()
  for (const reading of readings) {
    if (!agentNames[reading.program]) continue
    const at = placeOf(reading.program, reading.machine)
    readAt.set(at.place, reading.at)
    add(at, reading.limits)
  }
  for (const [place, windows] of byAgent)
    if (!running.has(place) && ![...windows.values()].some(({ used }) => used >= leastShown)) {
      byAgent.delete(place)
      places.delete(place)
    }
  // Of each agent, how many machines have an account: the machine is named only where that
  // tells two of one agent apart; the own machine's stays plain.
  const machinesOf = new Map<string, number>()
  for (const { program } of places.values())
    machinesOf.set(program, (machinesOf.get(program) ?? 0) + 1)
  return [...byAgent]
    .map(([place, windows]): AgentAccount => {
      const { program, machine } = places.get(place)!
      const scopes = new Map<string, Set<number | null>>()
      for (const { scope, minutes } of windows.values())
        if (scope !== undefined) scopes.set(scope, (scopes.get(scope) ?? new Set()).add(minutes))
      const sorted = [...windows.values()]
        .map((window) =>
          window.scope !== undefined && scopes.get(window.scope)!.size === 1
            ? { ...window, label: window.scope }
            : window,
        )
        .toSorted(windowOrder)
      // At a glance, what limits the work under way: the account's own windows and those of
      // the models its terminals run, not a model's used up that none runs now. Where none is
      // so, as Antigravity's quotas each cover some models, any.
      const used = models.get(place) ?? []
      const limiting = sorted.filter(
        ({ scope }) =>
          scope === undefined || used.some((model) => model.includes(scope.toLowerCase())),
      )
      const at = running.has(place) ? undefined : readAt.get(place)
      return {
        kind: "windows",
        program,
        ...(machine !== undefined && { machine }),
        name:
          machine !== undefined && machinesOf.get(program)! > 1
            ? `${agentNames[program]!} on ${machines.words[machine] ?? "another machine"}`
            : agentNames[program]!,
        windows: sorted,
        busiest: (limiting.length > 0 ? limiting : sorted).toSorted((a, b) => b.used - a.used)[0]!,
        ...(at !== undefined && { reading: { at, stale: now - at > staleAfter } }),
      }
    })
    .toSorted((a, b) => rank(a, order) - rank(b, order))
}

// Whether two readings of the accounts say the same, so a report that moves nothing the
// footer shows leaves it as it was.
export const sameAccounts = (a: readonly AgentAccount[], b: readonly AgentAccount[]): boolean =>
  JSON.stringify(a) === JSON.stringify(b)

// The order after the person moves the subscription shown `from` to `to`: the ones shown,
// as they now stand, then those not shown now, as they were left.
export const movedOrder = (
  accounts: readonly AgentAccount[],
  order: readonly string[],
  from: number,
  to: number,
): readonly string[] => {
  const shown = accounts.map(accountKey)
  const [moved] = shown.splice(from, 1)
  if (moved === undefined) return order
  shown.splice(to, 0, moved)
  return [...shown, ...order.filter((program) => !shown.includes(program))]
}

// When the accounts next change with nothing new reported: the soonest window resets, or a
// reading turns stale; undefined where neither will.
export const nextAccountChange = (accounts: readonly AgentAccount[]): number | undefined => {
  const times = accounts.flatMap(({ windows, reading }) => [
    ...windows.flatMap((window) => (window.resetsAt === null ? [] : [window.resetsAt])),
    ...(reading && !reading.stale ? [reading.at + staleAfter] : []),
  ])
  return times.length > 0 ? Math.min(...times) : undefined
}

const clock = (at: number): string =>
  new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })

// When a window resets, as people say it: how long from now with the time, within a day,
// "in 2h 14m · 16:30"; the weekday and time on another day, "Thu 09:00".
export const resetText = (at: number, now = Date.now()): string => {
  const minutes = Math.max(0, Math.ceil((at - now) / minute))
  // From a day on it says the day. Within one it counts the time left, whatever day that is.
  const far = minutes >= minutesPerDay ? farClock(at, now, clock) : undefined
  if (far !== undefined) return far
  const hours = Math.floor(minutes / minutesPerHour)
  const left = hours > 0 ? `${hours}h ${minutes % minutesPerHour}m` : `${minutes}m`
  return `in ${left} · ${clock(at)}`
}
