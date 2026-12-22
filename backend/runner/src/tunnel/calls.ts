import type { TunnelChange, TunnelInvite, TunnelSettings, TunnelStatus } from "@novadeck/protocol"
import type { Session } from "@novadeck/wire/server"

import { DomainError } from "../errors.js"

/**
 * What the tunnel answers its owner's calls with (`tunnel.*`, revisions 46 and 47; the router's
 * `tunnel` option): architecture/tunnel-design.md, §5.
 */
export type TunnelCalls = {
  /** Automatic relay access held by an owner session while pairing (revision 60). */
  pairing?(session: Session, active: boolean): void
  /** What the person set. */
  settings(): TunnelSettings
  /** Changes what the person sets; answers the settings as they then are. */
  set(change: TunnelChange): TunnelSettings | Promise<TunnelSettings>
  /** A pairing link: one use, ten minutes, this slot and relay; a new one ends the one before it. */
  invite(caller?: Session): TunnelInvite | Promise<TunnelInvite>
  /** "Forget every phone": new keys, a new slot; resolves how many phones were signed out. */
  forget(): number | Promise<number>
  /** How the tunnel stands now. */
  status(): TunnelStatus
  /** How it stands now, then again on each change, until `signal` aborts (revision 47). */
  watch(signal: AbortSignal): AsyncGenerator<TunnelStatus>
}

const none = (): never => {
  throw new DomainError("CONFLICT", "This runner has no tunnel.")
}

/** A runner with no tunnel: every call is a CONFLICT. */
export const noTunnel: TunnelCalls = {
  pairing(): void {
    none()
  },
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
  // eslint-disable-next-line require-yield -- Refuses before its first status.
  async *watch(): AsyncGenerator<TunnelStatus> {
    return none()
  },
}
