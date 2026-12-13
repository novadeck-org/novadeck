import type { Queries } from "../workspaces/queries.js"

/** The binding the host witnessed at sign-in. Never taken from the phone's request. */
export type KeyBinding = {
  readonly slot: string
  readonly epoch: string
  readonly pairedBy: string
}

/**
 * A device as the store keeps it: the hash of its credential's secret, never the secret; or, for
 * a phone's key on the tunnel, its public key.
 */
export type DeviceRecord = {
  readonly id: string
  readonly name: string
  /** A credential's device: the hash of its secret. Null for a key's. */
  readonly secretHash: Uint8Array | null
  /** A key's device (on the tunnel only): its P-256 public key, 65 bytes. Null for a credential's. */
  readonly publicKey: Uint8Array | null
  readonly createdAt: number
  readonly lastSeenAt: number | null
  readonly expiresAt: number | null
  readonly revokedAt: number | null
  /**
   * For a device minted at a linked runner's asking (`link.device`): that runner, and the
   * frontend it named (its own device's id, or its desktop app's); null for this runner's own.
   */
  readonly via: Via | null
  /**
   * The web page it signed in from, or a linked runner's page named, as a browser's `Origin`
   * names it: the only origin it is admitted from. Null for one bound to no page.
   */
  readonly origin: string | null
  readonly binding?: KeyBinding
  /** Local cleanup and pre-pool phone keys never produce exportable revokes. */
  readonly localOnly?: true
}

/** A frontend as a linked runner named it: that runner's id, and the frontend's id there. */
export type Via = { readonly runner: string; readonly device: string }

/** A device as listed: all but its hash, with the linked runner that asked for it (`from`). */
export type ListedDevice = Omit<
  DeviceRecord,
  "secretHash" | "publicKey" | "expiresAt" | "revokedAt" | "via" | "binding" | "localOnly"
> & {
  readonly from: string | null
}

/** A sign-in to tell the person of (`devices.signIns`). */
export type SignInNotice = {
  readonly id: string
  readonly device: { readonly id: string; readonly name: string }
  readonly at: number
  readonly read: boolean
}

type DeviceRow = Omit<DeviceRecord, "via" | "binding" | "localOnly"> & {
  readonly keySlot: string | null
  readonly keyEpoch: string | null
  readonly pairedBy: string | null
  readonly keyLocalOnly: number
  readonly viaRunner: string | null
  readonly viaDevice: string | null
}

const recordOf = ({
  viaRunner,
  viaDevice,
  keySlot,
  keyEpoch,
  pairedBy,
  keyLocalOnly,
  ...row
}: DeviceRow): DeviceRecord => ({
  ...row,
  ...(keySlot !== null &&
    keyEpoch !== null &&
    pairedBy !== null && { binding: { slot: keySlot, epoch: keyEpoch, pairedBy } }),
  ...(keyLocalOnly === 1 && { localOnly: true }),
  via: viaRunner !== null && viaDevice !== null ? { runner: viaRunner, device: viaDevice } : null,
})

/** The devices table (`devices` in the workspace schema), over the store's queries. */
export class DeviceRecords {
  constructor(private readonly queries: Queries) {}

  /**
   * Keeps a new device; one with no `expiresAt`, as every device yet, never expires. One `via`
   * a linked runner that has a row for that frontend already throws.
   */
  add(
    device: Pick<DeviceRecord, "id" | "name" | "createdAt"> &
      (
        | { readonly secretHash: Uint8Array }
        | { readonly publicKey: Uint8Array; readonly binding?: KeyBinding }
      ) &
      Partial<Pick<DeviceRecord, "expiresAt" | "via" | "origin" | "localOnly">>,
  ): void {
    const secretHash = "secretHash" in device ? device.secretHash : null
    const publicKey = "publicKey" in device ? device.publicKey : null
    const binding = "binding" in device ? device.binding : undefined
    void this.queries.run`
      INSERT INTO devices (id, name, secret_hash, public_key, created_at, expires_at, via_runner,
        via_device, origin, key_slot, key_epoch, paired_by, key_local_only)
      VALUES (${device.id}, ${device.name}, ${secretHash}, ${publicKey}, ${device.createdAt},
        ${device.expiresAt ?? null}, ${device.via?.runner ?? null}, ${device.via?.device ?? null},
        ${device.origin ?? null}, ${binding?.slot ?? null}, ${binding?.epoch ?? null},
        ${binding?.pairedBy ?? null}, ${device.localOnly === true ? 1 : 0})`
  }

  /** Joins the enclosing workspace transaction, or commits one atomic device change itself. */
  transaction<T>(work: () => T): T {
    void this.queries.run`SAVEPOINT device_keys`
    try {
      const answer = work()
      void this.queries.run`RELEASE device_keys`
      return answer
    } catch (error) {
      try {
        void this.queries.run`ROLLBACK TO device_keys`
        void this.queries.run`RELEASE device_keys`
      } catch {
        // SQLITE_FULL/IOERR may already have rolled back the enclosing transaction.
      }
      throw error
    }
  }

  /** Every key row, including permanent tombstones, in id order for replay. */
  allKeys(): DeviceRecord[] {
    const rows = this.queries
      .all`SELECT id FROM devices WHERE public_key IS NOT NULL ORDER BY id` as { id: string }[]
    return rows.map(({ id }) => this.find(id)!)
  }

  /** The exact local phone set a losing slot will retire, also used by its preview.
   * Unbound legacy keys with no origin belong only to this runner; explicit other
   * slots and origins never become part of a surrender. Real revoke rows survive. */
  surrenderingKeys(
    slot: string,
    origin: string | null,
  ): readonly { id: string; public_key: Uint8Array }[] {
    return this.queries.all`SELECT id, public_key FROM devices
      WHERE public_key IS NOT NULL AND secret_hash IS NULL AND revoked_at IS NULL
        AND via_runner IS NULL AND via_device IS NULL
        AND (key_slot = ${slot} OR (key_slot IS NULL AND (origin IS NULL OR origin = ${origin})))
      ORDER BY id` as { id: string; public_key: Uint8Array }[]
  }

  localKey(id: string, localOnly = true): void {
    void this.queries.run`UPDATE devices SET key_local_only = ${localOnly ? 1 : 0} WHERE id = ${id}`
  }

  pendingKeys(peer?: string): PendingKey[] {
    const rows = this.queries
      .all`SELECT peer, slot, id, kind, payload FROM tunnel_pending ORDER BY kind DESC, slot, id, peer` as PendingKey[]
    return peer === undefined ? rows : rows.filter((row) => row.peer === peer)
  }

  queueKey(row: PendingKey): void {
    // A revoke is terminal, even when a delayed enrolment is rebuilt after restart.
    const prior = this.queries
      .get`SELECT kind FROM tunnel_pending WHERE peer = ${row.peer} AND slot = ${row.slot} AND id = ${row.id}` as
      | { kind: string }
      | undefined
    if (prior?.kind === "revoke" && row.kind === "enrol") return
    void this.queries.run`INSERT INTO tunnel_pending (peer, slot, id, kind, payload)
      VALUES (${row.peer}, ${row.slot}, ${row.id}, ${row.kind}, ${row.payload})
      ON CONFLICT(peer, slot, id) DO UPDATE SET kind = excluded.kind, payload = excluded.payload`
  }

  deliveredKey(row: PendingKey): boolean {
    return (
      Number(
        this.queries.run`DELETE FROM tunnel_pending WHERE peer = ${row.peer} AND slot = ${row.slot}
      AND id = ${row.id} AND kind = ${row.kind} AND payload = ${row.payload}`.changes,
      ) > 0
    )
  }

  clearKeyAdds(slot: string, id?: string): void {
    if (id === undefined)
      void this.queries.run`DELETE FROM tunnel_pending WHERE slot = ${slot} AND kind = 'enrol'`
    else
      void this.queries
        .run`DELETE FROM tunnel_pending WHERE slot = ${slot} AND id = ${id} AND kind = 'enrol'`
  }

  keyAcks(): KeyAck[] {
    return this.queries
      .all`SELECT slot, origin, epoch, id, member, host_key AS hostKey FROM tunnel_acks ORDER BY slot, id, member` as KeyAck[]
  }

  ackKey(ack: KeyAck): boolean {
    return (
      Number(
        this.queries
          .run`INSERT OR IGNORE INTO tunnel_acks (slot, origin, epoch, id, member, host_key)
      VALUES (${ack.slot}, ${ack.origin}, ${ack.epoch}, ${ack.id}, ${ack.member}, ${ack.hostKey})`
          .changes,
      ) > 0
    )
  }

  clearKeyAcks(slot: string, id?: string): void {
    if (id === undefined) void this.queries.run`DELETE FROM tunnel_acks WHERE slot = ${slot}`
    else void this.queries.run`DELETE FROM tunnel_acks WHERE slot = ${slot} AND id = ${id}`
  }

  clearKeyEpoch(slot: string, epoch: string): void {
    void this.queries.run`DELETE FROM tunnel_acks WHERE slot = ${slot} AND epoch = ${epoch}`
    void this.queries.run`DELETE FROM tunnel_pending WHERE slot = ${slot} AND kind = 'enrol'
      AND json_extract(payload, '$.key.epoch') = ${epoch}`
  }

  dropKeyAcks(member: string): void {
    void this.queries.run`DELETE FROM tunnel_acks WHERE member = ${member}`
  }

  retireKeyEpoch(slot: string, epoch: string): boolean {
    return (
      Number(
        this.queries
          .run`INSERT OR IGNORE INTO tunnel_retired (slot, epoch) VALUES (${slot}, ${epoch})`
          .changes,
      ) > 0
    )
  }

  keyEpochRetired(slot: string, epoch: string): boolean {
    return (
      this.queries.get`SELECT 1 FROM tunnel_retired WHERE slot = ${slot} AND epoch = ${epoch}` !==
      undefined
    )
  }

  /** The key devices not revoked, by id, with the slot origin each is bound to. */
  keys(): { readonly id: string; readonly origin: string | null }[] {
    return this.queries.all`
      SELECT id, origin FROM devices
      WHERE public_key IS NOT NULL AND revoked_at IS NULL ORDER BY rowid` as {
      id: string
      origin: string | null
    }[]
  }

  /** The device with `id`, revoked or not. */
  find(id: string): DeviceRecord | undefined {
    const row = this.queries.get`
      SELECT id, name, secret_hash AS secretHash, public_key AS publicKey, created_at AS createdAt,
        last_seen_at AS lastSeenAt, expires_at AS expiresAt, revoked_at AS revokedAt,
        via_runner AS viaRunner, via_device AS viaDevice, origin,
        key_slot AS keySlot, key_epoch AS keyEpoch, paired_by AS pairedBy, key_local_only AS keyLocalOnly
      FROM devices WHERE id = ${id}` as DeviceRow | undefined
    return row && recordOf(row)
  }

  /** The device minted for the frontend `via` names, revoked or not. */
  findVia(via: Via): DeviceRecord | undefined {
    const row = this.queries.get`
      SELECT id, name, secret_hash AS secretHash, public_key AS publicKey, created_at AS createdAt,
        last_seen_at AS lastSeenAt, expires_at AS expiresAt, revoked_at AS revokedAt,
        via_runner AS viaRunner, via_device AS viaDevice, origin,
        key_slot AS keySlot, key_epoch AS keyEpoch, paired_by AS pairedBy, key_local_only AS keyLocalOnly
      FROM devices WHERE via_runner = ${via.runner} AND via_device = ${via.device}` as
      | DeviceRow
      | undefined
    return row && recordOf(row)
  }

  /** The devices minted at the asking of a runner not in `linked`, revoked or not. */
  unlinked(linked: readonly string[]): string[] {
    const rows = this.queries.all`
      SELECT id, via_runner AS viaRunner FROM devices WHERE via_runner IS NOT NULL` as {
      id: string
      viaRunner: string
    }[]
    return rows.filter((row) => !linked.includes(row.viaRunner)).map((row) => row.id)
  }

  /** Forgets the revoked devices minted at a linked runner's asking past its newest `keep`. */
  trimRevokedVia(runner: string, keep: number): void {
    void this.queries.run`
      DELETE FROM devices WHERE id IN (
        SELECT id FROM devices WHERE via_runner = ${runner} AND revoked_at IS NOT NULL
        ORDER BY revoked_at DESC, rowid DESC LIMIT -1 OFFSET ${keep})`
  }

  /** Forgets the device, as a new credential for its frontend replaces it. */
  delete(id: string): void {
    void this.queries.run`DELETE FROM devices WHERE id = ${id}`
  }

  /** The devices not revoked, oldest first. */
  active(): ListedDevice[] {
    return this.queries.all`
      SELECT id, name, created_at AS createdAt, last_seen_at AS lastSeenAt, origin,
        via_runner AS "from"
      FROM devices WHERE revoked_at IS NULL ORDER BY created_at, rowid` as ListedDevice[]
  }

  /** Keeps a sign-in to tell, and forgets the oldest past the newest `keep`. */
  addSignIn(notice: Omit<SignInNotice, "read">, keep: number): void {
    void this.queries.run`
      INSERT INTO device_sign_ins (id, device_id, name, at)
      VALUES (${notice.id}, ${notice.device.id}, ${notice.device.name}, ${notice.at})`
    void this.queries.run`
      DELETE FROM device_sign_ins WHERE id IN (
        SELECT id FROM device_sign_ins ORDER BY at DESC, rowid DESC LIMIT -1 OFFSET ${keep})`
  }

  /** The sign-ins kept, newest first. */
  signIns(): SignInNotice[] {
    const rows = this.queries.all`
      SELECT id, device_id AS deviceId, name, at, read FROM device_sign_ins
      ORDER BY at DESC, rowid DESC` as {
      id: string
      deviceId: string
      name: string
      at: number
      read: number
    }[]
    return rows.map((row) => ({
      id: row.id,
      device: { id: row.deviceId, name: row.name },
      at: row.at,
      read: row.read === 1,
    }))
  }

  /** Marks sign-ins read, by id or by their device; resolves how many changed. */
  readSignIns(by: { readonly ids?: readonly string[]; readonly device?: string }): number {
    let changed = 0
    for (const id of by.ids ?? [])
      changed += Number(
        this.queries.run`UPDATE device_sign_ins SET read = 1 WHERE id = ${id} AND read = 0`.changes,
      )
    if (by.device !== undefined)
      changed += Number(
        this.queries.run`
          UPDATE device_sign_ins SET read = 1 WHERE device_id = ${by.device} AND read = 0`.changes,
      )
    return changed
  }

  /**
   * The pages the credentials' devices not revoked are bound to, each once: a phone's key is
   * bound to its tunnel slot's origin, which is never a page the runner's own listener serves.
   */
  origins(): string[] {
    const rows = this.queries.all`
      SELECT DISTINCT origin FROM devices
      WHERE revoked_at IS NULL AND origin IS NOT NULL AND public_key IS NULL` as {
      origin: string
    }[]
    return rows.map((row) => row.origin)
  }

  /** Names a device not revoked anew; resolves whether there was one. */
  rename(id: string, name: string): boolean {
    const { changes } = this.queries.run`
      UPDATE devices SET name = ${name} WHERE id = ${id} AND revoked_at IS NULL`
    return Number(changes) > 0
  }

  /** How many devices are not revoked. */
  count(): number {
    const row = this.queries.get`SELECT count(*) AS count FROM devices WHERE revoked_at IS NULL`
    return Number((row as { count: number }).count)
  }

  seen(id: string, at: number): void {
    void this.queries.run`UPDATE devices SET last_seen_at = ${at} WHERE id = ${id}`
  }

  /** Revokes the device, keeping its row; resolves whether it was one not revoked yet. */
  revoke(id: string, at: number): boolean {
    const { changes } = this.queries.run`
      UPDATE devices SET revoked_at = ${at} WHERE id = ${id} AND revoked_at IS NULL`
    return Number(changes) > 0
  }
}

/** Durable delivery work; payload is the exact serialized key call. */
export type PendingKey = {
  readonly peer: string
  readonly slot: string
  readonly id: string
  readonly kind: "enrol" | "revoke"
  readonly payload: string
}

export type KeyAck = {
  readonly slot: string
  readonly origin: string
  readonly epoch: string
  readonly id: string
  readonly member: string
  readonly hostKey: Uint8Array
}
