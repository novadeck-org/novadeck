import type { Queries } from "../workspaces/queries.js"

/** The tunnel as the store keeps it (`tunnel`): its two host keys, its relay, and whether it's on. */
export type TunnelRecord = {
  /** The slot key's Ed25519 seed (32 bytes): its public key names the slot. */
  readonly slotKey: Uint8Array
  /** The host key's X25519 private key (32 bytes): what a phone's channel checks. */
  readonly hostKey: Uint8Array
  /** The relay's address, or null for Novadeck's own. */
  readonly relay: string | null
  /** An owner-mode relay's admission secret; null for none (an open relay). */
  readonly secret: string | null
  readonly enabled: boolean
  readonly createdAt: number
}

type TunnelRow = Omit<TunnelRecord, "enabled"> & { readonly enabled: number }

/** The tunnel's one row, over the store's queries. Keys never leave the runner. */
export class TunnelRecords {
  constructor(private readonly queries: Queries) {}

  /** The tunnel, or none before it was first turned on. */
  get(): TunnelRecord | undefined {
    const row = this.queries.get`
      SELECT slot_key AS slotKey, host_key AS hostKey, relay, secret, enabled,
        created_at AS createdAt
      FROM tunnel WHERE id = 1` as TunnelRow | undefined
    return row && { ...row, enabled: row.enabled === 1 }
  }

  /**
   * Keeps new host keys, as the tunnel is first turned on or "Forget every phone" makes a new
   * slot; its relay, secret and switch stay as they were.
   */
  keys(keys: { readonly slotKey: Uint8Array; readonly hostKey: Uint8Array }, at: number): void {
    void this.queries.run`
      INSERT INTO tunnel (id, slot_key, host_key, created_at)
      VALUES (1, ${keys.slotKey}, ${keys.hostKey}, ${at})
      ON CONFLICT (id) DO UPDATE SET slot_key = excluded.slot_key, host_key = excluded.host_key,
        created_at = excluded.created_at`
  }

  /** Changes what the person sets: the relay (null for Novadeck's), its secret, the switch. */
  set(change: Partial<Pick<TunnelRecord, "relay" | "secret" | "enabled">>): void {
    const now = this.get()
    if (now === undefined) throw new Error("The tunnel has no keys yet.")
    const relay = change.relay === undefined ? now.relay : change.relay
    const secret = change.secret === undefined ? now.secret : change.secret
    const enabled = (change.enabled ?? now.enabled) ? 1 : 0
    void this.queries.run`
      UPDATE tunnel SET relay = ${relay}, secret = ${secret}, enabled = ${enabled} WHERE id = 1`
  }
}
