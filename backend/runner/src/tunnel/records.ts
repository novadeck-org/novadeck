import { createHash, randomBytes } from "node:crypto"

import { maxStamp } from "@novadeck/protocol"

import type { Queries } from "../workspaces/queries.js"
import { stamped } from "../workspaces/settings.js"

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

  /** Local pairing ownership, kept across crashes without changing shared pool settings. */
  automatic(): boolean {
    return this.queries.get`SELECT value FROM settings WHERE key='tunnel.automatic'`?.value === "1"
  }

  manual(): boolean {
    return this.queries.get`SELECT value FROM settings WHERE key='tunnel.automatic'`?.value === "0"
  }

  control(): void {
    void this.queries.run`INSERT INTO settings(key,value) VALUES ('tunnel.automatic','0')
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`
  }

  manage(automatic: boolean): void {
    if (automatic)
      void this.queries.run`INSERT INTO settings(key,value) VALUES ('tunnel.automatic','1')
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`
    else void this.queries.run`DELETE FROM settings WHERE key='tunnel.automatic'`
  }

  /** The machines that link to this one through the relay, which its connection is kept on for. */
  relays(): string[] {
    const row = this.queries.get`SELECT value FROM settings WHERE key='tunnel.links'`
    try {
      const ids: unknown = JSON.parse(String(row?.value ?? "[]"))
      return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : []
    } catch {
      return []
    }
  }

  /** Keeps whether the machine `runnerId` links to this one through the relay. */
  relayed(runnerId: string, through: boolean): void {
    const ids = this.relays()
    if (ids.includes(runnerId) === through) return
    const kept = JSON.stringify(through ? [...ids, runnerId] : ids.filter((id) => id !== runnerId))
    void this.queries.run`INSERT INTO settings(key,value) VALUES ('tunnel.links',${kept})
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`
  }

  private readonly subscribers = new Set<() => void>()

  onSettings(listener: () => void): () => void {
    this.subscribers.add(listener)
    return () => {
      this.subscribers.delete(listener)
    }
  }

  notify(): void {
    for (const listener of this.subscribers) listener()
  }

  /** Keep only a digest of the superseded secret. Until a new secret is explicitly
   * admitted, a surviving member cannot receive the replacement seed or settings. */
  rotate(owner: boolean, epoch: string): void {
    const previous = this.get()?.secret
    const hash = previous ? createHash("sha256").update(previous).digest("hex") : ""
    void this.queries.run`INSERT INTO settings (key,value) VALUES ('tunnel.rotated',${hash})
      ON CONFLICT(key) DO UPDATE SET value=excluded.value`
    void this.queries
      .run`UPDATE tunnel SET next_epoch=${epoch},rotation_pending=1,secret=NULL,secret_relay=NULL WHERE id=1`
    if (!owner) void this.queries.run`DELETE FROM settings WHERE key='tunnel.rotated'`
  }

  rotation(): "pending" | "change-secret" | "retry" | undefined {
    const row = this.queries.get`SELECT secret FROM tunnel WHERE id=1 AND rotation_pending=1`
    if (!row) return undefined
    const old = this.queries.get`SELECT value FROM settings WHERE key='tunnel.rotated'`
    if (
      typeof row.secret === "string" &&
      createHash("sha256").update(row.secret).digest("hex") !== old?.value
    )
      return "retry"
    return old ? "change-secret" : "pending"
  }

  finishRotation(): void {
    void this.queries.run`UPDATE tunnel SET rotation_pending=0 WHERE id=1`
    void this.queries.run`DELETE FROM settings WHERE key='tunnel.rotated'`
  }

  metadata() {
    return this.queries.get`SELECT enabled_at AS enabledAt, relay_at AS relayAt,
      next_epoch AS nextEpoch, retired, legacy_issuer AS legacyIssuer, born FROM tunnel WHERE id=1` as
      | {
          enabledAt: number
          relayAt: number
          nextEpoch: string | null
          retired: string | null
          legacyIssuer: string | null
          born: number | null
        }
      | undefined
  }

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

  /** One identity per admitted binding. A reconnect keeps it, even across a restart. */
  admitted(origin: string): string {
    const binding = this.queries.get`
      SELECT epoch, origin, next_epoch AS proposed FROM tunnel WHERE id = 1`
    if (binding?.origin === origin && typeof binding.epoch === "string") {
      if (binding.proposed !== null)
        void this.queries.run`UPDATE tunnel SET next_epoch=NULL WHERE id=1`
      return binding.epoch
    }
    const epoch =
      typeof binding?.proposed === "string"
        ? binding.proposed
        : randomBytes(16).toString("base64url")
    void this.queries.run`
      UPDATE tunnel SET origin = ${origin}, retired = epoch, epoch = ${epoch}, next_epoch = NULL WHERE id = 1`
    return epoch
  }

  /**
   * Changes what the person sets, the relay (null for Novadeck's), its secret and the relay it's
   * for, and the switch, and the rebind to ask for (null once the relay admitted it).
   */
  set(
    change: Partial<Pick<TunnelRecord, "relay" | "secret" | "secretRelay" | "enabled" | "rebind">>,
    firstEnable?: { readonly at: number; readonly runner: string },
    edit?: { readonly now: number; readonly relayChanged: boolean },
  ): void {
    const now = this.get()
    if (now === undefined) throw new Error("The tunnel has no keys yet.")
    const relay = change.relay === undefined ? now.relay : change.relay
    const secret = change.secret === undefined ? now.secret : change.secret
    const secretRelay = change.secretRelay === undefined ? now.secretRelay : change.secretRelay
    const enabled = (change.enabled ?? now.enabled) ? 1 : 0
    const held = this.metadata()!
    const stamp = (at: number) => stamped({ now: edit!.now }, { at, value: null }, null)!
    const enabledAt = edit && change.enabled !== undefined ? stamp(held.enabledAt) : held.enabledAt
    const relayAt =
      edit && (change.relay !== undefined || change.secret !== undefined)
        ? stamp(held.relayAt)
        : held.relayAt
    const next = edit?.relayChanged ? randomBytes(16).toString("base64url") : held.nextEpoch
    const rebind = change.rebind === undefined ? now.rebind : change.rebind
    void this.queries.run`
      UPDATE tunnel SET relay = ${relay}, secret = ${secret}, secret_relay = ${secretRelay},
        enabled = ${enabled}, enabled_at = ${enabledAt}, relay_at = ${relayAt}, next_epoch = ${next},
        born = coalesce(born, ${firstEnable?.at ?? null}),
        founder = coalesce(founder, ${firstEnable?.runner ?? null}),
        rebinding = ${rebind === null ? 0 : 1}, rebind_from = ${rebind?.from ?? null}
      WHERE id = 1`
    if (edit) this.notify()
  }
}
