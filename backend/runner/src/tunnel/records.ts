import { randomBytes } from "node:crypto"

import { maxStamp } from "@novadeck/protocol"

import type { Queries } from "../workspaces/queries.js"

/** The tunnel as the store keeps it (`tunnel`): its two host keys, its relay, and whether it's on. */
export type TunnelRecord = {
  readonly founder: string | null
  readonly origin: string | null
  readonly epoch: string | null
  /** The slot key's Ed25519 seed (32 bytes): its public key names the slot. */
  readonly slotKey: Uint8Array
  /** The host key's X25519 private key (32 bytes): what a phone's channel checks. */
  readonly hostKey: Uint8Array
  /** The relay's address, or null for Novadeck's own. */
  readonly relay: string | null
  /** An owner-mode relay's admission secret; null for none (an open relay). */
  readonly secret: string | null
  /** The relay's address the secret was set for, which alone it's sent to; null with none. */
  readonly secretRelay: string | null
  readonly enabled: boolean
  /**
   * A rebind not yet admitted, on a relay that serves one computer at a time: from `from`, this
   * computer's earlier slot, or null for whichever the relay says it serves. Null for none.
   */
  readonly rebind: { readonly from: string | null } | null
  readonly createdAt: number
}

type TunnelRow = Omit<TunnelRecord, "enabled" | "rebind"> & {
  readonly enabled: number
  readonly rebinding: number
  readonly rebindFrom: string | null
}

/** The tunnel's one row, over the store's queries. Keys never leave the runner. */
export class TunnelRecords {
  constructor(private readonly queries: Queries) {}

  /** The tunnel, or none before it was first turned on. */
  get(): TunnelRecord | undefined {
    const row = this.queries.get`
      SELECT slot_key AS slotKey, host_key AS hostKey, relay, secret, secret_relay AS secretRelay, founder, origin, epoch,
        enabled, rebinding, rebind_from AS rebindFrom, created_at AS createdAt
      FROM tunnel WHERE id = 1` as TunnelRow | undefined
    if (row === undefined) return undefined
    const { rebinding, rebindFrom, ...rest } = row
    return {
      ...rest,
      enabled: row.enabled === 1,
      rebind: rebinding === 1 ? { from: rebindFrom } : null,
    }
  }

  /**
   * Keeps new host keys, as the tunnel is first turned on or "Forget every phone" makes a new
   * slot; its relay, secret and switch stay as they were.
   */
  keys(
    keys: { readonly slotKey: Uint8Array; readonly hostKey: Uint8Array },
    at: number,
    founder?: string,
  ): void {
    void this.queries.run`
      INSERT INTO tunnel (id, slot_key, host_key, created_at, born, founder)
      VALUES (1, ${keys.slotKey}, ${keys.hostKey}, ${at}, ${founder === undefined ? null : at}, ${founder ?? null})
      ON CONFLICT (id) DO UPDATE SET slot_key = excluded.slot_key, host_key = excluded.host_key,
        created_at = excluded.created_at, born = excluded.born, founder = excluded.founder,
        origin = NULL, epoch = NULL, next_epoch = NULL, retired = NULL, legacy_issuer = NULL,
        roster_version = NULL`
  }

  /** A legacy slot may already have been switched off. A live local pairing on the slot's
   * own hostname proves it was enabled. A single relay's bare origin cannot prove that. */
  started(runner: string, wildcardOrigin?: string): void {
    void this.queries.run`
      UPDATE tunnel SET born = min(${maxStamp}, max(0, CAST(created_at AS INTEGER))), founder = ${runner}
      WHERE id = 1 AND born IS NULL AND (enabled = 1 OR (
        legacy_issuer IS NOT NULL AND EXISTS (
          SELECT 1 FROM devices WHERE public_key IS NOT NULL AND revoked_at IS NULL
            AND via_runner IS NULL AND origin = ${wildcardOrigin ?? null}
        )
      ))`
  }

  /** Existing local pairings work on an old relay before the slot has an epoch.
   * This is never proof of their issuer or permission to export them. */
  hasLocalPhone(origin: string): boolean {
    return (
      this.queries.get`
      SELECT 1 FROM devices WHERE public_key IS NOT NULL AND revoked_at IS NULL
      AND via_runner IS NULL AND key_slot IS NULL AND origin = ${origin} LIMIT 1` !== undefined
    )
  }

  /** One identity per admitted binding. A reconnect keeps it, even across a restart. */
  admitted(origin: string): string {
    const binding = this.queries.get`
      SELECT epoch FROM tunnel WHERE id = 1 AND origin = ${origin} AND epoch IS NOT NULL`
    if (typeof binding?.epoch === "string") return binding.epoch
    const epoch = randomBytes(16).toString("base64url")
    void this.queries.run`
      UPDATE tunnel SET origin = ${origin}, retired = epoch, epoch = ${epoch} WHERE id = 1`
    return epoch
  }

  /**
   * Changes what the person sets, the relay (null for Novadeck's), its secret and the relay it's
   * for, and the switch, and the rebind to ask for (null once the relay admitted it).
   */
  set(
    change: Partial<Pick<TunnelRecord, "relay" | "secret" | "secretRelay" | "enabled" | "rebind">>,
    firstEnable?: { readonly at: number; readonly runner: string },
  ): void {
    const now = this.get()
    if (now === undefined) throw new Error("The tunnel has no keys yet.")
    const relay = change.relay === undefined ? now.relay : change.relay
    const secret = change.secret === undefined ? now.secret : change.secret
    const secretRelay = change.secretRelay === undefined ? now.secretRelay : change.secretRelay
    const enabled = (change.enabled ?? now.enabled) ? 1 : 0
    const rebind = change.rebind === undefined ? now.rebind : change.rebind
    void this.queries.run`
      UPDATE tunnel SET relay = ${relay}, secret = ${secret}, secret_relay = ${secretRelay},
        enabled = ${enabled},
        born = coalesce(born, ${firstEnable?.at ?? null}),
        founder = coalesce(founder, ${firstEnable?.runner ?? null}),
        rebinding = ${rebind === null ? 0 : 1}, rebind_from = ${rebind?.from ?? null}
      WHERE id = 1`
  }
}
