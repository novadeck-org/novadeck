import type {
  ListenerView,
  MachineLink,
  MachineLinks,
  MachineListener,
} from "@novadeck/core/machine-links"
import { createStore } from "@novadeck/core/store"
import { inviteCode, readInviteCode, type Listener, type Machine } from "@novadeck/protocol"
import type { Runner } from "@novadeck/runner-client"

import { consume } from "./streams"

// The runner's linked machines: `machines.watch` followed into a store, and the calls that make
// and end links, an invite read and written as one line (`inviteCode`). Beside them, where the
// runner has one (revision 42), this computer's listener for other devices: read as the links
// are followed, and again after each change made here.

export type RunnerMachineLinks = {
  readonly links: MachineLinks
  // Follows the machines; once started it goes on across reconnections.
  readonly follow: () => void
  readonly stop: () => void
}

const linkOf = ({ id, name, word, url, state, since, waiting }: Machine): MachineLink => ({
  id,
  name,
  word,
  url,
  state,
  since,
  ...(waiting !== undefined && { waiting }),
})

const viewOf = ({ settable, settings, state, failure }: Listener): ListenerView => ({
  settable,
  settings,
  // A state a later runner adds reads as off, as the contract's fallback says.
  state: state === "on" || state === "failed" ? state : "off",
  ...(failure !== undefined && { failure }),
})

const runnerListener = (
  calls: Runner["listener"],
  track: <T>(work: Promise<T>) => Promise<T>,
): MachineListener => {
  const view = createStore<ListenerView | null>(null)
  const told = (listener: Listener): ListenerView => {
    const next = viewOf(listener)
    view.update(() => next)
    return next
  }
  return {
    view,
    // A read that fails leaves what was read before.
    refresh: () => void calls.get().then(told, () => {}),
    set: async (settings) => told(await track(calls.set(settings))),
  }
}

export const createRunnerMachineLinks = (
  calls: Runner["machines"],
  // Keeps a call the backend waits for before it stops, as its other calls are.
  track: <T>(work: Promise<T>) => Promise<T> = (work) => work,
  // This computer's listener, where the runner has one (revision 42).
  listenerCalls?: Runner["listener"],
): RunnerMachineLinks => {
  const list = createStore<readonly MachineLink[]>([])
  const listener = listenerCalls && runnerListener(listenerCalls, track)
  let stream: AsyncIterableIterator<Machine[], undefined> | undefined
  return {
    follow: () => {
      listener?.refresh()
      if (stream) return
      const changes = calls.watch()
      stream = changes
      void consume(changes, (machines) => {
        if (stream === changes) list.update(() => machines.map(linkOf))
      })
    },
    stop: () => {
      void stream?.return?.()
      stream = undefined
    },
    links: {
      list,
      invite: async () => {
        const invite = await track(calls.invite())
        return {
          code: inviteCode(invite),
          runnerName: invite.runner.name,
          expiresAt: invite.expiresAt,
        }
      },
      join: async (code) => {
        const read = readInviteCode(code)
        if (read === undefined)
          throw new Error("That isn't an invite code: copy it whole from the other runner.")
        return linkOf(await track(calls.join(read.url, read.invite)))
      },
      remove: (id) => track(calls.remove(id)),
      rename: async (id, word) => linkOf(await track(calls.rename(id, word))),
      ...(listener && { listener }),
    },
  }
}
