import type { MachineTunnel, TunnelChange, TunnelView } from "@novadeck/core/machine-links"
import { createStore } from "@novadeck/core/store"

// The demo's tunnel (Preferences > Machines > Connect a device, Experimental): off until turned on,
// then connected to Novadeck's relay at once. A code is a made-up link; the debug panel sets how
// it stands, pairs a phone, and makes the next call fail.

export type DemoTunnel = MachineTunnel & {
  // Sets how it stands, as the runner's watch would tell it.
  readonly setTunnel: (view: TunnelView) => void
  // A phone pairs, as on the code shown now.
  readonly pairPhone: () => void
  // Makes the next call fail with `failure`, as an unreachable relay's does; null lets it work.
  readonly setTunnelFailure: (failure: string | null) => void
}

export const demoNovadeckRelay = "https://novadeck.link"

// A slot's address on a relay: 26 letters of base32, then the relay's host.
const slotOrigin = (relay: string, slot: string): string => `https://${slot}.${new URL(relay).host}`

const firstSlot = "k3vq7mxd2pbn4ryt6wfh5jcg2a"
const nextSlot = "u7zt2nqe4xkd6mbr3vfa5hyp4c"

// How it stands before the person ever turned it on.
export const demoTunnelOff: TunnelView = {
  enabled: false,
  relay: null,
  relayAddress: demoNovadeckRelay,
  secret: false,
  connected: false,
  relayState: "unknown",
  mode: null,
  binding: null,
  library: "present",
  phones: 0,
  origin: null,
}

// On, connected to Novadeck's relay, with two phones paired.
export const demoTunnelOn: TunnelView = {
  ...demoTunnelOff,
  enabled: true,
  connected: true,
  relayState: "ok",
  relayProtocol: "v1",
  mode: "open",
  phones: 2,
  origin: slotOrigin(demoNovadeckRelay, firstSlot),
}

export const createDemoTunnel = (): DemoTunnel => {
  const view = createStore<TunnelView | "none" | null>(demoTunnelOff)
  let failure: string | null = null
  let slot = firstSlot
  let pairing = false
  const now = (): TunnelView => {
    const shown = view.getSnapshot()
    return shown === null || shown === "none" ? demoTunnelOff : shown
  }
  const failing = (): void => {
    if (failure === null) return
    const failed = failure
    failure = null
    throw new Error(failed)
  }
  const show = (next: TunnelView): void => void view.update(() => next)
  const change = (current: TunnelView, { enabled, relay, secret, rebind }: TunnelChange) => {
    let next = current
    if (relay !== undefined && relay !== current.relay) {
      if (relay !== null && URL.parse(relay)?.protocol !== "https:")
        throw new Error("A relay's address starts with https://.")
      const address = relay ?? demoNovadeckRelay
      // The old relay's phones go once the new one takes this computer.
      next = {
        ...next,
        relay,
        relayAddress: address,
        mode: relay === null ? "open" : "owner",
        binding: relay === null ? null : "this",
        phones: 0,
        origin: relay === null ? slotOrigin(address, slot) : address,
      }
    }
    if (secret !== undefined) next = { ...next, secret: secret !== null }
    if (enabled !== undefined) next = { ...next, enabled }
    if (rebind) {
      if (!next.enabled) throw new Error("Turn the tunnel on to take a relay over.")
      next = { ...next, binding: "this" }
    }
    const owner = next.relay !== null
    const ready = next.enabled && (!owner || next.secret)
    const { reason: _reason, problem: _problem, ...rest } = next
    return ready
      ? {
          ...rest,
          connected: true,
          relayState: "ok" as const,
          relayProtocol: "v1" as const,
          origin: next.origin ?? slotOrigin(next.relay ?? demoNovadeckRelay, slot),
        }
      : next.enabled
        ? {
            ...rest,
            connected: false,
            relayState: "unconfigured" as const,
            reason: "unconfigured" as const,
          }
        : { ...rest, connected: false }
  }
  return {
    view,
    follow: () => () => {},
    set: async (next) => {
      failing()
      show(change(now(), next))
    },
    pairing: async (active) => {
      if (active) failing()
      pairing = active
      const current = now()
      if (active && !current.enabled) show(change(current, { enabled: true }))
      else if (!active && !current.phones) show(change(current, { enabled: false }))
    },
    invite: async () => {
      failing()
      const current = now()
      if (!current.connected || current.origin === null)
        throw new Error("The relay doesn't admit this computer now. Try again once it's connected.")
      if (
        current.reason !== undefined ||
        current.relayState === "paused" ||
        current.relayProtocol === "unknown"
      )
        throw new Error("The relay takes no new phones now.")
      return {
        url: `${current.origin}/#t1.Xq3vR8kP2mN7wJ5tL9cB4hF6gD1sA0zY8uE3iO7pQ2w.K7QM-2D9X-PR4T-HV8N`,
        expiresAt: Date.now() + 10 * 60_000,
      }
    },
    forget: async () => {
      failing()
      const current = now()
      slot = slot === firstSlot ? nextSlot : firstSlot
      show({
        ...current,
        phones: 0,
        enabled: pairing,
        connected: pairing && current.connected,
        origin: current.relay === null ? slotOrigin(demoNovadeckRelay, slot) : current.origin,
      })
      return { phones: current.phones }
    },
    setTunnel: show,
    pairPhone: () => show({ ...now(), phones: now().phones + 1 }),
    setTunnelFailure: (next) => {
      failure = next
    },
  }
}
