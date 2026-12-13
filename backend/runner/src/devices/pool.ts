import {
  maxDevices,
  poolDeviceInput,
  type LinkTunnelEnrolled,
  type PoolDeviceInput,
  type PoolDeviceRevoke,
  type PoolKeyResult,
} from "@novadeck/protocol"
import { ORPCError } from "@orpc/server"

import { DomainError } from "../errors.js"
import { keyId, keyShaped } from "./key.js"
import type { DeviceRecord, DeviceRecords } from "./records.js"

export type { PoolDeviceInput, PoolDeviceRevoke, PoolKeyResult } from "@novadeck/protocol"

export type DevicePoolMember = {
  readonly runnerId: string
  readonly member: string
  readonly hostKey: Uint8Array
}

/** One committed pool snapshot. Pending membership and relay edits must not appear here. */
export type DevicePool = {
  readonly slot: string
  readonly origin: string
  readonly epoch: string
  readonly self: DevicePoolMember
  readonly members: readonly DevicePoolMember[]
  readonly neighbours: readonly string[]
  readonly drops: readonly Uint8Array[]
}

export type DevicePoolOptions = {
  readonly current: () => DevicePool | undefined
  /** Synchronous durable journal write in the same transaction as the real revoke. */
  readonly recordRevoke?: (input: PoolDeviceRevoke) => void
  /** Defer until an enclosing transaction commits, when the integrator owns one. */
  readonly afterCommit?: (effect: () => void) => void
  readonly changed?: (id?: string) => void
}

export type PendingDeviceKey = { readonly peer: string; readonly input: PoolDeviceInput }
export type DeviceKeyAck = Omit<LinkTunnelEnrolled, "kind" | "tx">
export type KeySource = { readonly runnerId: string; readonly retained?: true }
export type DeviceRevokeBatch = {
  readonly revoked: readonly string[]
  readonly conflicts: readonly string[]
}

const same = (left: Uint8Array, right: Uint8Array) => Buffer.from(left).equals(right)
const encoded = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url")
const keyPayload = ({ device, key }: PoolDeviceInput): string =>
  JSON.stringify({
    device: { id: device.id, name: device.name },
    revoke: true,
    key: {
      kind: key.kind,
      slot: key.slot,
      origin: key.origin,
      epoch: key.epoch,
      publicKey: key.publicKey,
      pairedBy: key.pairedBy,
    },
  })
/** Recheck full keys even for duplicate ids; schema readers alone cannot establish identity. */
export const readPoolDevice = (input: PoolDeviceInput): Uint8Array => {
  const parsed = poolDeviceInput.safeParse(input)
  if (!parsed.success) throw new ORPCError("BAD_REQUEST", { message: "Invalid pool device key." })
  const bytes = Buffer.from(parsed.data.key.publicKey, "base64url")
  if (!keyShaped(bytes) || keyId(bytes) !== parsed.data.device.id)
    throw new ORPCError("BAD_REQUEST", { message: "Invalid pool device key." })
  return bytes
}

export const deviceKeyInput = (
  record: DeviceRecord,
  kind: "enrol" | "revoke",
): PoolDeviceInput | undefined => {
  if (
    record.publicKey === null ||
    record.secretHash !== null ||
    record.via !== null ||
    record.binding === undefined ||
    record.origin === null ||
    record.localOnly === true
  )
    return undefined
  const input: PoolDeviceInput = {
    device: { id: record.id, name: record.name },
    revoke: true,
    key: { kind, ...record.binding, origin: record.origin, publicKey: encoded(record.publicKey) },
  }
  readPoolDevice(input)
  return input
}

/** Durable key import, propagation and public pin views; never chooses or adopts a slot. */
export class PoolDeviceKeys {
  constructor(
    private readonly records: DeviceRecords,
    private readonly options: DevicePoolOptions | undefined,
    private readonly now: () => number,
    private readonly ended: (record: DeviceRecord, why?: "moved") => void,
  ) {}

  isPoolKey(record: DeviceRecord): boolean {
    const pool = this.options?.current()
    return (
      pool !== undefined &&
      record.publicKey !== null &&
      record.via === null &&
      record.binding?.slot === pool.slot &&
      record.localOnly !== true
    )
  }

  /** Records the first local enrol/revoke inside its caller's device transaction. */
  stored(
    record: DeviceRecord,
    kind: "enrol" | "revoke",
    peers?: readonly string[],
    source?: string,
  ): void {
    const input = deviceKeyInput(record, kind)
    if (input === undefined) return
    const pool = this.options?.current()
    if (kind === "revoke") {
      this.records.clearKeyAdds(input.key.slot, record.id)
      this.records.clearKeyAcks(input.key.slot, record.id)
      this.options?.recordRevoke?.(input as PoolDeviceRevoke)
    } else if (pool !== undefined && this.matches(record, pool)) {
      this.records.ackKey({
        slot: pool.slot,
        origin: pool.origin,
        epoch: pool.epoch,
        id: record.id,
        member: pool.self.member,
        hostKey: pool.self.hostKey,
      })
    }
    this.queue(input, peers ?? (pool?.slot === input.key.slot ? pool.neighbours : []), source)
  }

  private queue(input: PoolDeviceInput, peers: readonly string[], source?: string): void {
    const payload = keyPayload(input)
    for (const peer of new Set(peers)) {
      if (peer === source) continue
      this.records.queueKey({
        peer,
        slot: input.key.slot,
        id: input.device.id,
        kind: input.key.kind,
        payload,
      })
    }
  }

  changed(id?: string): void {
    this.committed(() => this.options?.changed?.(id))
  }

  committed(effect: () => void): void {
    if (this.options?.afterCommit !== undefined) this.options.afterCommit(effect)
    else effect()
  }

  importKey(input: PoolDeviceInput, source: KeySource): PoolKeyResult {
    const bytes = readPoolDevice(input)
    const pool = this.options?.current()
    if (pool === undefined || pool.slot !== input.key.slot) return "wrong-pool"
    const current =
      pool.members.some((member) => member.runnerId === source.runnerId) ||
      pool.self.runnerId === source.runnerId
    if (!current && !(input.key.kind === "revoke" && source.retained === true))
      throw new DomainError("FORBIDDEN", "That machine cannot import a device key.")
    let ended: DeviceRecord | undefined
    let changed = false
    const result = this.records.transaction(() => {
      const answer = this.merge(input, bytes, pool, pool.neighbours, source.runnerId)
      ended = answer.ended
      changed = answer.changed
      return answer.result
    })
    if (ended !== undefined) this.committed(() => this.ended(ended!))
    if (changed) this.changed(input.device.id)
    return result
  }

  private merge(
    input: PoolDeviceInput,
    bytes: Uint8Array,
    pool: DevicePool | undefined,
    peers: readonly string[],
    source?: string,
  ): { result: PoolKeyResult; ended?: DeviceRecord; changed: boolean } {
    const { key, device } = input
    const prior = this.records.find(device.id)
    if (
      prior !== undefined &&
      (prior.publicKey === null ||
        prior.secretHash !== null ||
        prior.via !== null ||
        !same(prior.publicKey, bytes) ||
        prior.binding?.slot !== key.slot)
    )
      return { result: "conflict", changed: false }
    const retired = this.records.keyEpochRetired(key.slot, key.epoch)
    const revoke =
      key.kind === "revoke" || retired || (prior?.revokedAt !== null && prior !== undefined)
    if (revoke) {
      // Cleanup is not evidence that the continuing pool revoked this key.
      if (key.kind === "enrol" && prior?.revokedAt != null && prior.localOnly === true)
        return { result: "wrong-pool", changed: false }
      if (prior?.revokedAt != null && prior.localOnly !== true) {
        const real = deviceKeyInput(prior, "revoke")
        if (real !== undefined) this.options?.recordRevoke?.(real as PoolDeviceRevoke)
        return { result: "revoked", changed: false }
      }
      if (prior === undefined)
        this.records.add({
          id: device.id,
          name: device.name,
          publicKey: bytes,
          createdAt: this.now(),
          origin: key.origin,
          binding: { slot: key.slot, epoch: key.epoch, pairedBy: key.pairedBy },
        })
      this.records.revoke(device.id, this.now())
      this.records.localKey(device.id, false)
      this.stored(this.records.find(device.id)!, "revoke", peers, source)
      return {
        result: "revoked",
        changed: true,
        ...(prior?.revokedAt === null && { ended: prior }),
      }
    }
    if (
      pool === undefined ||
      key.slot !== pool.slot ||
      key.origin !== pool.origin ||
      key.epoch !== pool.epoch
    )
      return { result: "wrong-pool", changed: false }
    if (prior !== undefined) {
      if (
        prior.origin !== key.origin ||
        prior.binding?.epoch !== key.epoch ||
        prior.binding.pairedBy !== key.pairedBy ||
        prior.localOnly === true
      )
        return { result: "conflict", changed: false }
      return { result: "enrolled", changed: false }
    }
    const local = this.records
      .pendingKeys(pool.self.runnerId)
      .find((row) => row.slot === key.slot && row.id === device.id)
    if (local !== undefined && local.payload !== keyPayload(input))
      return { result: "conflict", changed: false }
    if (this.records.count() >= maxDevices) {
      if (local === undefined) this.queue(input, [pool.self.runnerId, ...peers], source)
      return { result: "full", changed: local === undefined }
    }
    this.records.add({
      id: device.id,
      name: device.name,
      publicKey: bytes,
      createdAt: this.now(),
      origin: key.origin,
      binding: { slot: key.slot, epoch: key.epoch, pairedBy: key.pairedBy },
    })
    if (local !== undefined) this.records.deliveredKey(local)
    this.stored(this.records.find(device.id)!, "enrol", peers, source)
    return { result: "enrolled", changed: true }
  }

  /** Handoff applies historical real revokes even after this host has left that slot. */
  applyRevokes(items: readonly PoolDeviceRevoke[], peers: readonly string[]): DeviceRevokeBatch {
    const validated = items.map((input) => ({ input, bytes: readPoolDevice(input) }))
    const ended: DeviceRecord[] = []
    const revoked: string[] = []
    const conflicts: string[] = []
    this.records.transaction(() => {
      for (const { input, bytes } of validated) {
        if (input.key.kind !== "revoke")
          throw new ORPCError("BAD_REQUEST", { message: "A handoff contains only revokes." })
        const answer = this.merge(input, bytes, undefined, peers)
        if (answer.result !== "revoked") {
          conflicts.push(input.device.id)
          // Preserve this slot's real revoke without overwriting an unrelated device row.
          this.options?.recordRevoke?.(input)
          this.records.clearKeyAdds(input.key.slot, input.device.id)
          this.records.clearKeyAcks(input.key.slot, input.device.id)
        } else revoked.push(input.device.id)
        // Forward even a known tombstone: this handoff may have a different surviving route.
        this.queue(input, peers)
        if (answer.ended !== undefined) ended.push(answer.ended)
      }
    })
    this.committed(() => {
      for (const record of ended) this.ended(record)
    })
    this.changed()
    return { revoked, conflicts }
  }

  pendingKeys(peer?: string): PendingDeviceKey[] {
    return this.records.pendingKeys(peer).map((row) => {
      const input = JSON.parse(row.payload) as PoolDeviceInput
      readPoolDevice(input)
      if (input.key.slot !== row.slot || input.device.id !== row.id || input.key.kind !== row.kind)
        throw new DomainError("CONFLICT", "Stored key delivery is inconsistent.")
      return { peer: row.peer, input }
    })
  }

  deliveredKey(peer: string, input: PoolDeviceInput): boolean {
    readPoolDevice(input)
    return this.records.deliveredKey({
      peer,
      slot: input.key.slot,
      id: input.device.id,
      kind: input.key.kind,
      payload: keyPayload(input),
    })
  }

  rebuildKeys(peer: string): void {
    const pool = this.options?.current()
    if (pool === undefined) return
    this.records.transaction(() => {
      for (const record of this.records.allKeys()) {
        const kind = record.revokedAt === null ? "enrol" : "revoke"
        const input = deviceKeyInput(record, kind)
        if (
          input === undefined ||
          input.key.slot !== pool.slot ||
          (kind === "enrol" &&
            (!this.matches(record, pool) || this.records.keyEpochRetired(pool.slot, pool.epoch)))
        )
          continue
        if (kind === "revoke") this.options?.recordRevoke?.(input as PoolDeviceRevoke)
        this.queue(input, [peer])
      }
      for (const { peer: pendingPeer, input } of this.pendingKeys(pool.self.runnerId))
        if (pendingPeer !== peer && input.key.slot === pool.slot) this.queue(input, [peer])
    })
    this.changed()
  }

  retryKeys(): number {
    const pool = this.options?.current()
    if (pool === undefined) return 0
    let added = 0
    for (const { input } of this.pendingKeys(pool.self.runnerId)) {
      if (input.key.kind !== "enrol") continue
      const result = this.importKey(input, { runnerId: pool.self.runnerId })
      if (result === "enrolled") added += 1
    }
    return added
  }

  acknowledgeKey(input: DeviceKeyAck): boolean {
    const pool = this.options?.current()
    const member =
      pool?.members.find((entry) => entry.runnerId === input.runnerId) ??
      (pool?.self.runnerId === input.runnerId ? pool.self : undefined)
    const hostKey = Buffer.from(input.hostKey, "base64url")
    const record = this.records.find(input.id)
    if (
      pool === undefined ||
      input.slot !== pool.slot ||
      input.origin !== pool.origin ||
      input.epoch !== pool.epoch ||
      member === undefined ||
      member.member !== input.member ||
      encoded(hostKey) !== input.hostKey ||
      !same(hostKey, member.hostKey) ||
      this.records.keyEpochRetired(input.slot, input.epoch) ||
      (record !== undefined && (!this.matches(record, pool) || record.revokedAt !== null))
    )
      return false
    // Early acks are durable, but pins/replay only expose them after the matching device arrives.
    const fresh = this.records.ackKey({ ...input, hostKey })
    if (fresh && record !== undefined) this.changed(input.id)
    return fresh
  }

  keyAcks(): DeviceKeyAck[] {
    const pool = this.options?.current()
    if (pool === undefined) return []
    return this.records.keyAcks().flatMap((ack) => {
      const member = [...pool.members, pool.self].find(
        (entry) => entry.member === ack.member && same(entry.hostKey, ack.hostKey),
      )
      const record = this.records.find(ack.id)
      if (
        member === undefined ||
        record === undefined ||
        !this.matches(record, pool) ||
        record.revokedAt !== null ||
        ack.slot !== pool.slot ||
        ack.origin !== pool.origin ||
        ack.epoch !== pool.epoch ||
        this.records.keyEpochRetired(ack.slot, ack.epoch)
      )
        return []
      return [{ ...ack, runnerId: member.runnerId, hostKey: encoded(ack.hostKey) }]
    })
  }

  pins(id: string): { add: { runnerId: string; hostKey: Uint8Array }[]; drop: Uint8Array[] } {
    const pool = this.options?.current()
    if (pool === undefined) return { add: [], drop: [] }
    const record = this.records.find(id)
    const add: { runnerId: string; hostKey: Uint8Array }[] = []
    if (
      record !== undefined &&
      record.revokedAt === null &&
      this.matches(record, pool) &&
      !this.records.keyEpochRetired(pool.slot, pool.epoch)
    ) {
      add.push({ runnerId: pool.self.runnerId, hostKey: Uint8Array.from(pool.self.hostKey) })
      const acks = this.keyAcks().filter((ack) => ack.id === id)
      for (const member of pool.members
        .filter((entry) => entry.runnerId !== pool.self.runnerId)
        .toSorted((a, b) => Buffer.compare(Buffer.from(a.hostKey), Buffer.from(b.hostKey))))
        if (acks.some((ack) => ack.runnerId === member.runnerId))
          add.push({ runnerId: member.runnerId, hostKey: Uint8Array.from(member.hostKey) })
    }
    return {
      add,
      drop: pool.drops
        .map((bytes) => Uint8Array.from(bytes))
        .toSorted((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))),
    }
  }

  private matches(record: DeviceRecord, pool: DevicePool): boolean {
    return (
      record.publicKey !== null &&
      record.secretHash === null &&
      record.via === null &&
      record.localOnly !== true &&
      (record.expiresAt === null || record.expiresAt > this.now()) &&
      record.binding?.slot === pool.slot &&
      record.binding.epoch === pool.epoch &&
      record.origin === pool.origin
    )
  }

  clearKeyBinding(slot: string): void {
    this.records.transaction(() => {
      this.records.clearKeyAcks(slot)
      this.records.clearKeyAdds(slot)
    })
    this.changed()
  }

  dropKeyAcks(member: string): void {
    this.records.dropKeyAcks(member)
    this.changed()
  }

  retireKeys(slot: string, epoch: string): number {
    const ended: DeviceRecord[] = []
    this.records.transaction(() => {
      this.records.retireKeyEpoch(slot, epoch)
      this.records.clearKeyEpoch(slot, epoch)
      for (const record of this.records.allKeys()) {
        if (
          record.binding?.slot !== slot ||
          record.binding.epoch !== epoch ||
          record.localOnly === true
        )
          continue
        this.records.clearKeyAcks(slot, record.id)
        this.records.clearKeyAdds(slot, record.id)
        if (this.records.revoke(record.id, this.now())) {
          this.stored(this.records.find(record.id)!, "revoke")
          ended.push(record)
        }
      }
    })
    this.committed(() => {
      for (const record of ended) this.ended(record)
    })
    this.changed()
    return ended.length
  }

  /** Retire only the losing host's rows. This never records or queues a real revoke. */
  surrenderKeys(slot: string, origin: string | null): number {
    const ended: DeviceRecord[] = []
    this.records.transaction(() => {
      this.records.clearKeyAcks(slot)
      this.records.clearKeyAdds(slot)
      for (const { id } of this.records.surrenderingKeys(slot, origin)) {
        const record = this.records.find(id)!
        this.records.localKey(id)
        if (this.records.revoke(id, this.now())) ended.push(record)
      }
    })
    this.committed(() => {
      for (const record of ended) this.ended(record, "moved")
    })
    this.changed()
    return ended.length
  }

  cleanupKeys(slot: string): number {
    const ended: DeviceRecord[] = []
    this.records.transaction(() => {
      this.records.clearKeyAcks(slot)
      this.records.clearKeyAdds(slot)
      for (const record of this.records.allKeys()) {
        if (record.binding !== undefined && record.binding.slot !== slot) continue
        if (this.records.revoke(record.id, this.now())) {
          this.records.localKey(record.id)
          ended.push(record)
        }
      }
    })
    this.committed(() => {
      for (const record of ended) this.ended(record)
    })
    this.changed()
    return ended.length
  }
}
