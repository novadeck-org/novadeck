import type {
  ListenerView,
  MachineLink,
  MachineLinks,
  MachineListener,
  MachinePoolView,
  MachineTunnel,
  TunnelReason,
  TunnelView,
} from "@novadeck/core/machine-links"
import type { ServerUpdate } from "@novadeck/core/server-update"
import { createStore, type Store } from "@novadeck/core/store"
import {
  readInviteCode,
  tunnelReasons,
  type Listener,
  type Machine,
  type TunnelSettings,
  type TunnelStatus,
} from "@novadeck/protocol"
import type { Runner } from "@novadeck/runner-client"

import { serverUpdateOf } from "./server-updates"
import { consume } from "./streams"

// The runner's linked machines: `machines.watch` followed into a store, and the calls that make
// and end links, reading a pasted invite with `readInviteCode`. Beside them, where the
// runner has one (revision 42), this computer's listener for other devices: read as the links
// are followed, and again after each change made here. And where the runner knows of it
// (revision 46), the tunnel: followed while its setting shows.

export type RunnerMachineLinks = {
  readonly links: MachineLinks
  // The linked machines that are servers, by link id, as each last told this runner (revision 49).
  readonly servers: Store<Readonly<Record<string, ServerUpdate>>>
  // Follows the machines; once started it goes on across reconnections.
  readonly follow: () => void
  readonly stop: () => void
}

const linkOf = ({
  id,
  name,
  word,
  url,
  state,
  since,
  waiting,
  pool,
  poolProblem,
  machinesOff,
  blocking,
}: Machine): MachineLink => ({
  id,
  name,
  word,
  url,
  state,
  since,
  ...(waiting !== undefined && { waiting }),
  ...(pool !== undefined && { pool: machinesOff ? "machines-off" : (poolProblem ?? pool) }),
  ...(blocking !== undefined && { blocking }),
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

// How often a runner at 46, which has no `tunnel.watch`, is read while the tunnel is followed.
export const tunnelPollMs = 2_000

const reasons: ReadonlySet<string> = new Set(tunnelReasons)

/** The tunnel's view: what the person set (`tunnel.get`) with how it stands (`tunnel.status`). */
export const tunnelViewOf = (settings: TunnelSettings, status: TunnelStatus): TunnelView => ({
  // As set, so a switch never snaps back while the status catches up.
  enabled: settings.enabled,
  relay: settings.relay,
  relayAddress: status.relay,
  secret: settings.secret,
  connected: status.connected,
  relayState: status.relayState,
  ...(status.relayVersion !== undefined && {
    relayProtocol: status.relayVersion === "v1" ? status.relayVersion : "unknown",
  }),
  mode: status.mode,
  binding: status.binding,
  library: status.library ?? "unknown",
  ...(status.capacity === "slot-full"
    ? { reason: "slot-full" as const }
    : (status.reason !== undefined || status.capacity !== undefined) && {
        // A kind a later runner adds reads as a refusal, as the contract's fallback says.
        reason:
          status.reason !== undefined && reasons.has(status.reason)
            ? status.reason
            : ("refused" satisfies TunnelReason),
      }),
  ...(status.problem !== undefined && { problem: status.problem }),
  phones: status.phones,
  origin: status.origin,
  ...(status.recovery !== undefined && {
    recovery: status.recovery === "change-secret" ? "change-secret" : "unknown",
  }),
  ...(status.removal !== undefined && { removal: status.removal }),
})

/**
 * Whether a call failed as one with no tunnel to show: a runner without one (CONFLICT), or a
 * connection that isn't its owner's, such as a device's (FORBIDDEN).
 */
const noTunnel = (error: unknown): boolean => {
  const code = typeof error === "object" && error !== null && (error as { code?: unknown }).code
  return code === "CONFLICT" || code === "FORBIDDEN"
}

/**
 * Keeps only the newest of calls that may answer out of order: each answer is taken unless a
 * later call's was taken first.
 */
const newestOf = () => {
  let asked = 0
  let taken = 0
  return <T>(call: () => Promise<T>, then: (answer: T) => void): Promise<T> => {
    const at = ++asked
    return call().then((answer) => {
      if (at > taken) {
        taken = at
        then(answer)
      }
      return answer
    })
  }
}

/**
 * The tunnel: what the person set with its status, both read again on each change of the status
 * while anyone follows it (`tunnel.watch`, or every `tunnelPollMs` from a runner at 46), and on
 * each change made here.
 */
export const runnerTunnel = (
  calls: Runner["tunnel"],
  track: <T>(work: Promise<T>) => Promise<T>,
  watches: boolean,
  every: (then: () => void, ms: number) => () => void = (then, ms) => {
    const timer = setInterval(then, ms)
    return () => clearInterval(timer)
  },
  supports?: Runner["supports"],
): MachineTunnel => {
  const view = createStore<TunnelView | "none" | null>(null)
  let settings: TunnelSettings | undefined
  let status: TunnelStatus | undefined
  let shown = ""
  const show = (): void => {
    if (settings === undefined || status === undefined) return
    const next = tunnelViewOf(settings, status)
    const text = JSON.stringify(next)
    if (text === shown) return
    shown = text
    view.update(() => next)
  }
  let followers = 0
  let end: (() => void) | undefined
  // No tunnel to show: said so, and nothing more is asked until it's followed again. Any other
  // failure (a reconnection) leaves the view as it was, for the next read to bring up to date.
  const none = (error: unknown): void => {
    if (!noTunnel(error)) return
    shown = ""
    view.update(() => "none")
    end?.()
    end = undefined
  }
  const settingsRead = newestOf()
  const statusRead = newestOf()
  const readSettings = (): Promise<void> =>
    settingsRead(
      () => calls.get(),
      (answer) => {
        settings = answer
        show()
      },
    ).then(() => {}, none)
  // Each status read or told brings what the person set with it, as another window or the
  // server's CLI may have changed it, and a read that failed is made again.
  const take = (next: TunnelStatus): void => {
    status = next
    show()
    void readSettings()
  }
  const read = (): Promise<void> => statusRead(() => calls.status(), take).then(() => {}, none)
  const start = (): void => {
    if (!watches) {
      void read()
      end = every(() => void read(), tunnelPollMs)
      return
    }
    void readSettings()
    const changes = calls.watch()
    let open = true
    void consume(changes, (next) => {
      if (open) take(next)
    })
    end = () => {
      open = false
      void changes.return?.()?.catch(() => {})
    }
  }
  // Opening and closing a dialog can race a response, especially over a remote connection.
  // Serialize those requests and refresh before an invite can use a previous relay's status.
  let pending = Promise.resolve()
  const pairing = async (active: boolean): Promise<void> => {
    if (calls.pairing && supports?.("tunnel.pairing")) {
      await calls.pairing(active)
    } else {
      // A manual switch belongs to the whole runner. Older runners can't tell whether
      // another window still needs it. Keep serving their existing, manually enabled relay.
      if (!active) return
      if (!(await calls.status()).enabled)
        throw new Error("Update Novadeck on this machine to start pairing automatically.")
    }
    await Promise.all([read(), readSettings()])
  }
  return {
    view,
    follow: () => {
      followers += 1
      if (followers === 1) start()
      let followed = true
      return () => {
        if (!followed) return
        followed = false
        followers -= 1
        if (followers > 0) return
        end?.()
        end = undefined
      }
    },
    set: async (change) => {
      await settingsRead(
        () => track(calls.set(change)),
        (answer) => {
          settings = answer
          show()
        },
      )
      // Read at once where no watch tells it, so the view doesn't wait for the next poll.
      if (followers === 0 || !watches) await read()
    },
    pairing: (active) => {
      const next = track(pending.then(() => pairing(active)))
      pending = next.catch(() => {})
      return next
    },
    invite: () => track(calls.invite()),
    forget: () => track(calls.forget()),
    ...(supports?.("tunnel.forgetPlan") &&
      supports("tunnel.forgetPool") && {
        forgetPlan: (exclude: readonly string[]) => track(calls.forgetPlan(exclude)),
        forgetPool: (tx: string) => track(calls.forgetPool(tx)),
      }),
  }
}

export const createRunnerMachineLinks = (
  calls: Runner["machines"],
  // Keeps a call the backend waits for before it stops, as its other calls are.
  track: <T>(work: Promise<T>) => Promise<T> = (work) => work,
  // This computer's listener, where the runner has one (revision 42).
  listenerCalls?: Runner["listener"],
  // The tunnel, where the runner knows of it (revision 46), and whether it tells its changes
  // (`tunnel.watch`, revision 47).
  tunnelCalls?: { readonly calls: Runner["tunnel"]; readonly watches: boolean },
  supports?: Runner["supports"],
): RunnerMachineLinks => {
  const list = createStore<readonly MachineLink[]>([])
  const servers = createStore<Readonly<Record<string, ServerUpdate>>>({})
  let poolFollowers = 0
  const pool = supports?.("machines.watchPool")
    ? {
        ...createStore<MachinePoolView | null>(null),
        follow: (): (() => void) => {
          poolFollowers += 1
          if (poolFollowers === 1) followPool()
          let active = true
          return () => {
            if (!active) return
            active = false
            poolFollowers -= 1
            if (poolFollowers === 0) stopPool()
          }
        },
      }
    : undefined
  const listener = listenerCalls && runnerListener(listenerCalls, track)
  const tunnel = tunnelCalls && {
    ...runnerTunnel(tunnelCalls.calls, track, tunnelCalls.watches, undefined, supports),
    ...(pool && { pool }),
  }
  let following = false
  let poolStream: ReturnType<Runner["machines"]["watchPool"]> | undefined
  let poolRetry: ReturnType<typeof setTimeout> | undefined
  let poolFailures = 0
  const retryPool = (): void => {
    if (!following || !pool || !poolFollowers || poolRetry !== undefined) return
    const delay = Math.min(1_000 * 2 ** poolFailures, 30_000)
    poolFailures = Math.min(poolFailures + 1, 5)
    poolRetry = setTimeout(() => {
      poolRetry = undefined
      followPool()
    }, delay)
  }
  const followPool = (): void => {
    if (!following || !pool || !poolFollowers || poolStream || poolRetry !== undefined) return
    let changes: ReturnType<Runner["machines"]["watchPool"]>
    try {
      changes = calls.watchPool()
    } catch {
      pool.update(() => null)
      retryPool()
      return
    }
    poolStream = changes
    void consume(changes, (next) => {
      if (poolStream !== changes) return
      poolFailures = 0
      pool.update(() => ({
        self: next.self,
        members: next.members.map(({ runner, direct, through, away, pool: state, blocking }) => ({
          runner,
          direct,
          pool: state,
          ...(through !== undefined && { through }),
          ...(away && { away }),
          ...(blocking !== undefined && { blocking }),
        })),
        confirmations: next.confirmations ?? [],
      }))
    }).finally(() => {
      if (poolStream !== changes) return
      poolStream = undefined
      pool.update(() => null)
      retryPool()
    })
  }
  const stopPool = (): void => {
    clearTimeout(poolRetry)
    poolRetry = undefined
    poolFailures = 0
    const previous = poolStream
    poolStream = undefined
    pool?.update(() => null)
    void previous?.return?.()?.catch(() => {})
  }
  let stream: AsyncIterableIterator<Machine[], undefined> | undefined
  return {
    follow: () => {
      following = true
      listener?.refresh()
      followPool()
      if (stream) return
      const changes = calls.watch()
      stream = changes
      void consume(changes, (machines) => {
        if (stream !== changes) return
        list.update(() => machines.map(linkOf))
        servers.update(() =>
          Object.fromEntries(
            machines.flatMap(({ id, server }) => (server ? [[id, serverUpdateOf(server)]] : [])),
          ),
        )
      })
    },
    stop: () => {
      following = false
      stopPool()
      const previous = stream
      stream = undefined
      void previous?.return?.()?.catch(() => {})
    },
    servers,
    links: {
      list,
      ...(pool && { pool }),
      join: async (code) => {
        const read = readInviteCode(code)
        if (read === undefined)
          throw new Error("That isn't an invite code: copy it whole from the other runner.")
        return linkOf(await track(calls.join(read.url, read.invite)))
      },
      remove: (id) => track(calls.remove(id)),
      ...(supports?.("machines.removePlan") &&
        supports("machines.removePool") && {
          removePlan: async (id: string) => {
            const { tx, cut, away, keep, phones } = await track(calls.removePlan(id))
            return { tx, cut, away, ...(keep && { keep }), ...(phones !== undefined && { phones }) }
          },
          removePool: (id: string, tx: string) => track(calls.removePool(id, tx)),
        }),
      ...(supports?.("machines.linkPlan") &&
        supports("machines.confirmLink") && {
          linkPlan: async (id: string) => {
            const { request, phones } = await track(calls.linkPlan(id))
            return {
              request: {
                tx: request.tx,
                digest: request.digest,
                issuer: request.issuer,
                joining: request.joining,
                roster: request.roster,
              },
              phones,
            }
          },
          confirmLink: (tx: string, digest: string) => track(calls.confirmLink(tx, digest)),
        }),
      ...(supports?.("machines.joinPlan") &&
        supports("machines.joinPool") && {
          joinPlan: (id: string) => track(calls.joinPlan(id)),
          joinPool: (tx: string) => track(calls.joinPool(tx)),
        }),
      ...(supports?.("machines.admissions") &&
        supports("machines.approve") && {
          admissions: () => track(calls.admissions()),
          approve: (tx: string, digest: string, allow: boolean) =>
            track(calls.approve(tx, digest, allow)),
        }),
      rename: async (id, word) => linkOf(await track(calls.rename(id, word))),
      ...(listener && { listener }),
      ...(tunnel && { tunnel }),
    },
  }
}
