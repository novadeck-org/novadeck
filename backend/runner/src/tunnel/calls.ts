import type { TunnelChange, TunnelInvite, TunnelSettings, TunnelStatus } from "@novadeck/protocol"

import { DomainError } from "../errors.js"

/**
 * What the tunnel answers its owner's calls with (`tunnel.*`, revision 46; the router's
 * `tunnel` option): architecture/tunnel-design.md, §5.
 */
export type TunnelCalls = {
  /** What the person set. */
  settings(): TunnelSettings
  /** Changes what the person sets; answers the settings as they then are. */
  set(change: TunnelChange): TunnelSettings | Promise<TunnelSettings>
  /** A pairing link: one use, ten minutes, this slot and relay. */
  invite(): TunnelInvite | Promise<TunnelInvite>
  /** "Forget every phone": new keys, a new slot; resolves how many phones were signed out. */
  forget(): number | Promise<number>
  /** How the tunnel stands now. */
  status(): TunnelStatus
}

const none = (): never => {
  throw new DomainError("CONFLICT", "This runner has no tunnel.")
}

/** A runner with no tunnel: every call is a CONFLICT. */
export const noTunnel: TunnelCalls = {
  settings(): TunnelSettings {
    return none()
  },
  set(): TunnelSettings {
    return none()
  },
  invite(): TunnelInvite {
    return none()
  },
  forget(): number {
    return none()
  },
  status(): TunnelStatus {
    return none()
  },
}
