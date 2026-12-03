import type { MachineLink, MachineLinks } from "@novadeck/core/machine-links"
import { createStore } from "@novadeck/core/store"
import { inviteCode, readInviteCode, type Machine } from "@novadeck/protocol"
import type { Runner } from "@novadeck/runner-client"

import { consume } from "./streams"

// The runner's linked machines: `machines.watch` followed into a store, and the calls that make
// and end links, an invite read and written as one line (`inviteCode`).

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

export const createRunnerMachineLinks = (
  calls: Runner["machines"],
  // Keeps a call the backend waits for before it stops, as its other calls are.
  track: <T>(work: Promise<T>) => Promise<T> = (work) => work,
): RunnerMachineLinks => {
  const list = createStore<readonly MachineLink[]>([])
  let stream: AsyncIterableIterator<Machine[], undefined> | undefined
  return {
    follow: () => {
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
    },
  }
}
