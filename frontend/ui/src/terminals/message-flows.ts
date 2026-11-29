import { arrivals, type Arrival } from "@novadeck/core/message-flow"
import type { Messages, MessagesState } from "@novadeck/core/messages"
import type { Store } from "@novadeck/core/store"
import { useSyncExternalStore } from "react"

// The messages flowing now: each one an agent just received, for as long as its pulse runs
// along the wires (FlowPulse.tsx), which the rail, Grid and Canvas draw from the same list.
// It starts from what the messages hold when something first watches, so nothing delivered
// before then plays, and a message delivered while nothing watches plays nowhere: the pulse
// says messages flow now, it keeps no record.

// How long a pulse runs and its landing holds (message-flow.css's --_flow-ms).
export const flowMs = 1100
// The most pulses that run at once: in a burst the oldest give way.
const most = 12

const noFlows: readonly Arrival[] = []

type FlowStore = {
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => readonly Arrival[]
}

// The flows of one backend's messages, while anything watches: the list's subscription to the
// messages ends with its last watcher, and starts afresh, from what they hold then, with the next.
export const createFlows = (
  state: Store<MessagesState>,
  schedule: (run: () => void, ms: number) => unknown = setTimeout,
): FlowStore => {
  let flows = noFlows
  const listeners = new Set<() => void>()
  let stop: (() => void) | undefined
  let last: MessagesState | undefined
  const tell = () => listeners.forEach((listener) => listener())
  const note = () => {
    const now = state.getSnapshot()
    const found = last ? arrivals(last, now) : noFlows
    last = now
    const fresh = found.filter((arrival) => !flows.some((flow) => flow.id === arrival.id))
    if (!fresh.length) return
    flows = [...flows, ...fresh].slice(-most)
    tell()
    schedule(() => {
      const kept = flows.filter((flow) => !fresh.includes(flow))
      if (kept.length === flows.length) return
      flows = kept.length ? kept : noFlows
      tell()
    }, flowMs)
  }
  return {
    subscribe: (listener) => {
      listeners.add(listener)
      if (!stop) {
        last = state.getSnapshot()
        stop = state.subscribe(note)
      }
      return () => {
        listeners.delete(listener)
        if (listeners.size || !stop) return
        stop()
        stop = undefined
        last = undefined
        flows = noFlows
      }
    },
    getSnapshot: () => flows,
  }
}

const stores = new WeakMap<Messages, FlowStore>()
const none: FlowStore = { subscribe: () => () => {}, getSnapshot: () => noFlows }

const flowsOf = (messages: Messages | undefined): FlowStore => {
  if (!messages) return none
  let store = stores.get(messages)
  if (!store) {
    store = createFlows(messages.state)
    stores.set(messages, store)
  }
  return store
}

// The messages flowing now in a backend's messages, every view's from one list.
export const useFlows = (messages: Messages | undefined): readonly Arrival[] => {
  const store = flowsOf(messages)
  return useSyncExternalStore(store.subscribe, store.getSnapshot)
}
