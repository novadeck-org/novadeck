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
  /**
   * The relay's address the secret was set for, which alone it's sent to; null for a secret kept
   * from before this was known (schema 32), until the tunnel next starts and binds it.
   */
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
      SELECT slot_key AS slotKey, host_key AS hostKey, relay, secret, secret_relay AS secretRelay,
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
  keys(keys: { readonly slotKey: Uint8Array; readonly hostKey: Uint8Array }, at: number): void {
    void this.queries.run`
      INSERT INTO tunnel (id, slot_key, host_key, created_at)
      VALUES (1, ${keys.slotKey}, ${keys.hostKey}, ${at})
      ON CONFLICT (id) DO UPDATE SET slot_key = excluded.slot_key, host_key = excluded.host_key,
        created_at = excluded.created_at`
  }

  /**
   * Changes what the person sets, the relay (null for Novadeck's), its secret and the relay it's
   * for, and the switch, and the rebind to ask for (null once the relay admitted it).
   */
  set(
    change: Partial<Pick<TunnelRecord, "relay" | "secret" | "secretRelay" | "enabled" | "rebind">>,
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
        rebinding = ${rebind === null ? 0 : 1}, rebind_from = ${rebind?.from ?? null}
      WHERE id = 1`
  }
}
