import type { SQLTagStore } from "node:sqlite"

/** A device as the store keeps it: the hash of its secret, never the secret. */
export type DeviceRecord = {
  readonly id: string
  readonly name: string
  readonly secretHash: Uint8Array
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
}

/** A frontend as a linked runner named it: that runner's id, and the frontend's id there. */
export type Via = { readonly runner: string; readonly device: string }

/** A device as listed: all but its hash. */
export type ListedDevice = Omit<
  DeviceRecord,
  "secretHash" | "expiresAt" | "revokedAt" | "via" | "origin"
>

type DeviceRow = Omit<DeviceRecord, "via"> & {
  readonly viaRunner: string | null
  readonly viaDevice: string | null
}

const recordOf = ({ viaRunner, viaDevice, ...row }: DeviceRow): DeviceRecord => ({
  ...row,
  via: viaRunner !== null && viaDevice !== null ? { runner: viaRunner, device: viaDevice } : null,
})

/** The devices table (`devices` in the workspace schema), over the store's queries. */
export class DeviceRecords {
  constructor(private readonly queries: SQLTagStore) {}

  /**
   * Keeps a new device; one with no `expiresAt`, as every device yet, never expires. One `via`
   * a linked runner that has a row for that frontend already throws.
   */
  add(
    device: Pick<DeviceRecord, "id" | "name" | "secretHash" | "createdAt"> &
      Partial<Pick<DeviceRecord, "expiresAt" | "via" | "origin">>,
  ): void {
    void this.queries.run`
      INSERT INTO devices (id, name, secret_hash, created_at, expires_at, via_runner, via_device,
        origin)
      VALUES (${device.id}, ${device.name}, ${device.secretHash}, ${device.createdAt},
        ${device.expiresAt ?? null}, ${device.via?.runner ?? null}, ${device.via?.device ?? null},
        ${device.origin ?? null})`
  }

  /** The device with `id`, revoked or not. */
  find(id: string): DeviceRecord | undefined {
    const row = this.queries.get`
      SELECT id, name, secret_hash AS secretHash, created_at AS createdAt,
        last_seen_at AS lastSeenAt, expires_at AS expiresAt, revoked_at AS revokedAt,
        via_runner AS viaRunner, via_device AS viaDevice, origin
      FROM devices WHERE id = ${id}` as DeviceRow | undefined
    return row && recordOf(row)
  }

  /** The device minted for the frontend `via` names, revoked or not. */
  findVia(via: Via): DeviceRecord | undefined {
    const row = this.queries.get`
      SELECT id, name, secret_hash AS secretHash, created_at AS createdAt,
        last_seen_at AS lastSeenAt, expires_at AS expiresAt, revoked_at AS revokedAt,
        via_runner AS viaRunner, via_device AS viaDevice, origin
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
      SELECT id, name, created_at AS createdAt, last_seen_at AS lastSeenAt
      FROM devices WHERE revoked_at IS NULL ORDER BY created_at, rowid` as ListedDevice[]
  }

  /** The pages the devices not revoked are bound to, each once. */
  origins(): string[] {
    const rows = this.queries.all`
      SELECT DISTINCT origin FROM devices WHERE revoked_at IS NULL AND origin IS NOT NULL` as {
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
