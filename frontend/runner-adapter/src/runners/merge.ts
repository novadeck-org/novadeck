import type { Telemetry } from "@novadeck/core/agents/telemetry"
import type { FilesState } from "@novadeck/core/files"
import type { ClosedTerminal, HistoryState } from "@novadeck/core/history"
import { ordered, type InboxEntry, type InboxState, type InboxTurn } from "@novadeck/core/inbox"
import type { MessagesState } from "@novadeck/core/messages"
import type { Approval, BackendConnectionState, BootProgress, OwedWake } from "@novadeck/core/port"
import type { ProjectSeed, WorkspaceSeed } from "@novadeck/core/seed"
import type { Store } from "@novadeck/core/store"
import type { WorksMade, WorksState } from "@novadeck/core/works"

// Stores merged across the runners' backends (architecture/multi-runner-frontend.md, 3): one view
// over each slice's store of the same thing. Over one store, the merge is that store itself.

// A store whose value is `combine` of every store's value, worked out again only when one of them
// changed, so its snapshot is stable between changes as a store's must be.
export const mergedStore = <Each, Merged>(
  stores: readonly Store<Each>[],
  combine: (values: readonly Each[]) => Merged,
): Store<Merged> => {
  let seen: readonly Each[] | undefined
  let merged: Merged
  const getSnapshot = (): Merged => {
    const values = stores.map((store) => store.getSnapshot())
    if (seen && values.every((value, index) => Object.is(value, seen![index]))) return merged
    seen = values
    merged = combine(values)
    return merged
  }
  return {
    getSnapshot,
    subscribe: (listener) => {
      const stops = stores.map((store) => store.subscribe(listener))
      return () => {
        for (const stop of stops) stop()
      }
    },
  }
}

// Tells its listeners each time a set of stores may have changed: a slice joined or left.
export type Changes = (listener: () => void) => () => void

// A store merged over a set of stores that changes (`sources` names them now; `changes` tells
// when that may have changed): one store's value as it is, several's `combine`d, worked out again
// only when the set or one of its values changed. A listener hears each change of the set too.
export const growingStore = <Value>(
  sources: () => readonly Store<Value>[],
  combine: (values: readonly Value[]) => Value,
  changes: Changes,
): Store<Value> => {
  let seen: readonly Value[] | undefined
  let merged: Value
  const getSnapshot = (): Value => {
    const values = sources().map((store) => store.getSnapshot())
    if (
      seen &&
      values.length === seen.length &&
      values.every((value, index) => Object.is(value, seen![index]))
    )
      return merged
    seen = values
    merged = values.length === 1 ? values[0]! : combine(values)
    return merged
  }
  return {
    getSnapshot,
    subscribe: (listener) => {
      let stops: (() => void)[] = []
      const follow = () => {
        for (const stop of stops) stop()
        stops = sources().map((store) => store.subscribe(listener))
      }
      follow()
      const unchanged = changes(() => {
        follow()
        listener()
      })
      return () => {
        unchanged()
        for (const stop of stops) stop()
      }
    },
  }
}

// The same store over one, or `combine` merged over several.
export const mergeStores = <Value>(
  stores: readonly Store<Value>[],
  combine: (values: readonly Value[]) => Value,
): Store<Value> => (stores.length === 1 ? stores[0]! : mergedStore(stores, combine))

// Lists joined, the first store's first: an item whose key an earlier list has already is the
// earlier one's (the own runner's, listed first), so one id is one item.
export const unionBy =
  <Item>(key: (item: Item) => string) =>
  (lists: readonly (readonly Item[])[]): readonly Item[] => {
    const seen = new Set<string>()
    const out: Item[] = []
    for (const list of lists)
      for (const item of list) {
        const id = key(item)
        if (seen.has(id)) continue
        seen.add(id)
        out.push(item)
      }
    return out
  }

// Records joined key by key, the first record's keys winning.
export const unionRecords = <Value>(
  records: readonly Readonly<Record<string, Value>>[],
): Readonly<Record<string, Value>> => Object.assign({}, ...records.toReversed())

// Each kind's merge, over two or more runners' values; the first is the own runner's.

const connectionRank: Readonly<Record<BackendConnectionState, number>> = {
  connected: 0,
  reconnecting: 1,
  unavailable: 2,
}

// The footer's state: the worst of the runners'.
export const worstConnection = (
  states: readonly BackendConnectionState[],
): BackendConnectionState =>
  states.reduce((worst, state) => (connectionRank[state] > connectionRank[worst] ? state : worst))

export const sum = (counts: readonly number[]): number =>
  counts.reduce((total, count) => total + count, 0)

export const mergeBoot = (boots: readonly BootProgress[]): BootProgress => ({
  attached: sum(boots.map((boot) => boot.attached)),
  total: sum(boots.map((boot) => boot.total)),
  done: boots.every((boot) => boot.done),
})

// Projects by id, the own runner's first; the open project the own runner's.
export const mergeSeeds = (seeds: readonly WorkspaceSeed[]): WorkspaceSeed => ({
  ...seeds[0]!,
  projects: unionBy((project: ProjectSeed) => project.id)(seeds.map((seed) => seed.projects)),
})

export const mergeTelemetry = (telemetries: readonly Telemetry[]): Telemetry =>
  unionRecords(telemetries)

// Paused where every runner is; the runners' terminals, releases and failures side by side.
export const mergeMessages = (states: readonly MessagesState[]): MessagesState => ({
  paused: states.every((state) => state.paused),
  pending: states.some((state) => state.pending),
  error: states.find((state) => state.error !== null)?.error ?? null,
  releasing: unionRecords(states.map((state) => state.releasing)),
  failed: unionRecords(states.map((state) => state.failed)),
  terminals: unionRecords(states.map((state) => state.terminals)),
})

// One Inbox: every runner's entries by id, in the Inbox's own order.
export const mergeInbox = (states: readonly InboxState[]): InboxState => ({
  items: ordered(unionBy((entry: InboxEntry) => entry.id)(states.map((state) => state.items))),
  answering: unionRecords(states.map((state) => state.answering)),
  failed: unionRecords(states.map((state) => state.failed)),
})

// Undefined only while no runner has listed its turns yet.
export const mergeTurns = (
  turns: readonly (readonly InboxTurn[] | undefined)[],
): readonly InboxTurn[] | undefined => {
  const listed = turns.filter((each) => each !== undefined)
  return listed.length ? unionBy((turn: InboxTurn) => turn.id)(listed) : undefined
}

export const mergeOrder = (orders: readonly (readonly string[])[]): readonly string[] =>
  unionBy((key: string) => key)(orders)

// One History, newest first, a tie the own runner's first.
export const mergeHistory = (states: readonly HistoryState[]): HistoryState => ({
  rows: unionBy((row: ClosedTerminal) => row.id)(states.map((state) => state.rows)).toSorted(
    (a, b) => b.closedAt - a.closedAt,
  ),
})

export const mergeApprovals = (pending: readonly (readonly Approval[])[]): readonly Approval[] =>
  unionBy((approval: Approval) => approval.requestId)(pending)

export const mergeWakes = (pending: readonly (readonly OwedWake[])[]): readonly OwedWake[] =>
  unionBy((wake: OwedWake) => wake.terminalId)(pending)

export const mergeFiles = (states: readonly FilesState[]): FilesState => ({
  projects: unionRecords(states.map((state) => state.projects)),
})

// Every runner's works; synced and reported once every runner's are.
export const mergeWorks = (states: readonly WorksState[]): WorksState => ({
  works: states.flatMap((state) => state.works),
  synced: states.every((state) => state.synced),
  reported: states.every((state) => state.reported),
})

export const mergeMade = (made: readonly WorksMade[]): WorksMade => {
  const merged = new Map<string, number>()
  for (const each of made)
    for (const [projectId, count] of each)
      merged.set(projectId, (merged.get(projectId) ?? 0) + count)
  return merged
}

export type Busy = { readonly busy: readonly string[]; readonly unknown: readonly string[] }

// Every runner's busy terminals; undefined where any runner can't say.
export const mergeBusy = (answers: readonly (Busy | undefined)[]): Busy | undefined =>
  answers.every((answer) => answer !== undefined)
    ? {
        busy: answers.flatMap((answer) => answer.busy),
        unknown: answers.flatMap((answer) => answer.unknown),
      }
    : undefined
