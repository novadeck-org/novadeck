import type { ServerUpdate, ServerUpdates, ServerUpdateStep } from "@novadeck/core/server-update"
import { createStore, type Store } from "@novadeck/core/store"
import type { ServerState, ServerUpdateAnswer } from "@novadeck/protocol"
import type { Runner } from "@novadeck/runner-client"

import { consume } from "./streams"

// A server's updates as the seam has them (server-update.ts in core, architecture/server-update.md):
// this frontend's own runner's, followed with `server.watch` where it's a server (revision 49),
// and each linked server's, as the own runner last heard it from that machine (`machine.server`).
// Update now on a linked one asks that machine itself, over this frontend's own connection there.

// The seam's update from the contract's state. A failed check leaves no newest release, only
// why; whether an update is available is the server's own word.
export const serverUpdateOf = (state: ServerState): ServerUpdate => {
  const { phase, to } = state.update
  const running =
    phase === "idle" || phase === "failed"
      ? null
      : { step: phase satisfies ServerUpdateStep, to: to ?? null }
  return {
    version: state.version,
    channel: state.channel,
    blocked: state.blocked !== null,
    newest: state.newest?.version ?? null,
    available: state.available,
    checkedAt: state.newest?.checkedAt ?? null,
    checkFailed: state.newest?.failed?.words ?? null,
    running,
    last:
      state.last === undefined
        ? null
        : state.last.ok
          ? { ok: true, from: state.last.from, to: state.last.to, at: state.last.at }
          : {
              ok: false,
              from: state.last.from,
              to: state.last.to,
              why: state.last.words ?? "The update failed.",
              at: state.last.at,
            },
  }
}

// What a refused `server.update` tells the person: the server's own words, else the refusal's.
const refusalText: Record<Extract<ServerUpdateAnswer, { ok: false }>["refused"], string> = {
  "not-a-server": "It isn't a Novadeck server.",
  "no-service": "It doesn't run as its service, so update it there with novadeck-server update.",
  updating: "An update is already running there.",
  "up-to-date": "It already runs the newest release on its channel.",
  unreachable: "It can't reach GitHub to fetch the release. Try again later.",
  "no-server": "The newest release on its channel shipped without the server. Try again later.",
  other: "It couldn't start the update.",
}

// Starts the update on one runner: resolves once it started, else rejects with words to show.
export const startServerUpdate = async (server: Runner["server"]): Promise<void> => {
  const answer = await server.update()
  if (!answer.ok) throw new Error(answer.words.trim() || refusalText[answer.refused])
}

export type RunnerServerUpdates = {
  readonly updates: ServerUpdates
  // Follows the own runner's state; once started it goes on across reconnections.
  readonly follow: () => void
  readonly stop: () => void
}

export const createRunnerServerUpdates = ({
  own,
  linked,
}: {
  // The own runner's calls, where it tells them (revision 49).
  readonly own: Runner["server"] | undefined
  // The linked servers, by link id, as the own runner heard them.
  readonly linked: Store<Readonly<Record<string, ServerUpdate>>>
}): RunnerServerUpdates => {
  const here = createStore<ServerUpdate | null>(null)
  let stream: AsyncIterableIterator<ServerState | null, undefined> | undefined
  return {
    follow: () => {
      if (!own || stream) return
      const changes = own.watch()
      stream = changes
      void consume(changes, (state) => {
        if (stream === changes) here.update(() => (state === null ? null : serverUpdateOf(state)))
      })
    },
    stop: () => {
      void stream?.return?.()
      stream = undefined
    },
    updates: {
      here,
      linked,
      update: async (id) => {
        if (id === undefined) {
          if (!own) throw new Error("This Novadeck can't update itself from here.")
          return startServerUpdate(own)
        }
        // Without following the machines, this frontend reaches none but its own.
        throw new Error(
          "This app can't reach it now. Turn on Machines in this window to update it.",
        )
      },
    },
  }
}

// The seam with Update now on a linked server going to that machine itself, over this frontend's
// connection there (one following the machines made); the own runner's stays as it was.
export const withLinkedRunners = (
  updates: ServerUpdates,
  runnerOf: (id: string) => Runner | undefined,
): ServerUpdates => ({
  ...updates,
  update: async (id) => {
    if (id === undefined) return updates.update()
    const there = runnerOf(id)
    if (!there?.supports("server.state"))
      throw new Error("This app can't reach it now. Try again once it's connected.")
    return startServerUpdate(there.server)
  },
})

// Tells `told` each version the own runner, a server, says it runs.
export const followServedVersion = (
  here: Store<ServerUpdate | null>,
  told: (version: string) => void,
): (() => void) => {
  const check = (): void => {
    const version = here.getSnapshot()?.version
    if (version !== undefined) told(version)
  }
  check()
  return here.subscribe(check)
}

// A page's watch of its server's version: the first one told is the page's own, and `reload` runs
// once another comes, for that version's page. Made once per page, not per connection, so a
// restart long enough to have the app reconnect from scratch still reloads.
export const reloadOnNewVersion = (reload: () => void): ((version: string) => void) => {
  let first: string | undefined
  return (version) => {
    first ??= version
    if (version !== first) reload()
  }
}
