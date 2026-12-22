import { randomBytes } from "node:crypto"

import {
  poolRecoverySince,
  type LinkTunnelPayload,
  type PoolMember,
  type RunnerRef,
} from "@novadeck/protocol"

import type { DevicePool } from "../devices/pool.js"
import { stamped } from "../workspaces/settings.js"
import type { WorkspaceStore } from "../workspaces/store.js"
import { dropHash, snapshotOf, type PoolSnapshot } from "./graph.js"
import type { PoolJournal } from "./journal.js"
import { hostKeyOf, newKeys, slotKeyOf, slotOf, slotPlace } from "./keys.js"
import { edgesOf, memberOf } from "./transition.js"

export const poolNonce = () => randomBytes(16).toString("base64url")
export const poolChangeId = () => {
  const bytes = randomBytes(16)
  bytes.writeBigUInt64BE(BigInt(Date.now()))
  return bytes.toString("base64url")
}
const encode = (value: Uint8Array) => Buffer.from(value).toString("base64url")
const decode = (value: string) => Buffer.from(value, "base64url")
const publicHost = (key: Uint8Array) => encode(hostKeyOf(key).publicKey)
const slot = (key: Uint8Array) => slotOf(slotKeyOf(key).publicKey)
const mismatch = (): never => {
  throw new Error("The shared slot, host or binding changed.")
}
type State = LinkTunnelPayload<"state">
type Switch = LinkTunnelPayload<"switch">
type PrivateCandidate = {
  tx: string
  member: string
  slot: string | null
  seed: Uint8Array | null
  host: Uint8Array
}

export const unconfigured = (runner: RunnerRef, version: string): PoolSnapshot =>
  snapshotOf({
    head: null,
    version,
    members: [
      {
        runnerId: runner.id,
        name: runner.name,
        member: version,
        revision: poolRecoverySince,
        hostKey: null,
      },
    ],
    edges: [],
    drops: 0,
    dropHash: dropHash([]),
  })

/** Durable local keys and committed slot settings. Only an authenticated, synchronized
 * edge may reach receive(). Private host keys never go into the shared snapshot. */
export class PoolState {
  constructor(
    private readonly store: WorkspaceStore,
    private readonly journal: PoolJournal,
    private readonly self: RunnerRef,
    private readonly fallback: string,
  ) {}

  singleton(): PoolSnapshot {
    const record = this.store.tunnel.get()
    const version = poolNonce()
    const born = this.store.tunnel.metadata()?.born
    if (!record?.founder || born == null) return unconfigured(this.self, version)
    return snapshotOf({
      head: { slot: slot(record.slotKey), born, founder: record.founder },
      version,
      members: [
        {
          runnerId: this.self.id,
          member: poolNonce(),
          name: this.self.name,
          revision: poolRecoverySince,
          hostKey: publicHost(record.hostKey),
        },
      ],
      edges: [],
      drops: 0,
      dropHash: dropHash([]),
    })
  }

  current(): PoolSnapshot {
    const held = this.journal.current()
    if (held) return held
    const initial = this.singleton()
    this.journal.install(initial)
    return initial
  }

  private privateCandidate(id: string): PrivateCandidate | undefined {
    return this.store.queries
      .get`SELECT tx, member, slot, slot_key AS seed, host_key AS host FROM tunnel_candidates WHERE tx=${id}` as
      | PrivateCandidate
      | undefined
  }

  candidate(id: string, newSlot = false): { member: PoolMember; slot: string | null } {
    let kept = this.privateCandidate(id)
    if (!kept) {
      const keys = newKeys()
      const seed = newSlot ? keys.slotKey : null
      const member = poolNonce()
      const head = seed ? slot(seed) : null
      void this.store.queries
        .run`INSERT INTO tunnel_candidates(tx,member,slot,slot_key,host_key,payload)
        VALUES(${id},${member},${head},${seed},${keys.hostKey},'{}')`
      kept = this.privateCandidate(id)!
    }
    if (newSlot !== (kept.seed !== null)) return mismatch()
    return {
      slot: kept.slot,
      member: {
        member: kept.member,
        runnerId: this.self.id,
        name: this.self.name,
        revision: poolRecoverySince,
        hostKey: publicHost(kept.host),
      },
    }
  }

  matches(member: PoolMember): boolean {
    const row = this.store.queries
      .get`SELECT host_key AS host FROM tunnel_candidates WHERE member=${member.member}`
    return row?.host instanceof Uint8Array && publicHost(row.host) === member.hostKey
  }

  /** New members may be committed without knowing the seed yet. Stay fenced until receipt. */
  local(snapshot: PoolSnapshot): boolean {
    const record = this.store.tunnel.get()
    const member = memberOf(snapshot, this.self.id)
    return (
      !!record &&
      !!member &&
      snapshot.roster.head?.slot === slot(record.slotKey) &&
      member.hostKey === publicHost(record.hostKey)
    )
  }

  install(snapshot: PoolSnapshot, seed?: Uint8Array): boolean {
    const member = memberOf(snapshot, this.self.id) ?? mismatch()
    const head = snapshot.roster.head ?? mismatch()
    if (!this.local(snapshot)) {
      const row = this.store.queries
        .get`SELECT slot_key AS seed,host_key AS host FROM tunnel_candidates WHERE member=${member.member}`
      if (!row || !(row.host instanceof Uint8Array) || publicHost(row.host) !== member.hostKey)
        return mismatch()
      const key = seed ?? row.seed
      if (key === null) return false
      if (!(key instanceof Uint8Array) || key.length !== 32 || slot(key) !== head.slot)
        return mismatch()
      this.store.tunnel.keys({ hostKey: row.host, slotKey: key }, head.born, head.founder)
      void this.store.queries.run`DELETE FROM tunnel_candidates WHERE member=${member.member}`
    }
    void this.store.queries
      .run`UPDATE tunnel SET roster_version=${snapshot.roster.version} WHERE id=1`
    return true
  }

  devicePool(): DevicePool | undefined {
    const snapshot = this.journal.current()
    const record = this.store.tunnel.get()
    if (
      !snapshot ||
      !snapshot.roster.head ||
      !record?.origin ||
      !record.epoch ||
      !this.local(snapshot) ||
      this.store.tunnel.metadata()?.nextEpoch ||
      this.retired(snapshot.roster.head.slot, record.epoch)
    )
      return undefined
    const members = snapshot.roster.members.flatMap((m) =>
      m.hostKey ? [{ runnerId: m.runnerId, member: m.member, hostKey: decode(m.hostKey) }] : [],
    )
    const self = members.find((m) => m.runnerId === this.self.id)
    if (!self || members.length !== snapshot.roster.members.length) return undefined
    const neighbours = edgesOf(snapshot.roster).flatMap(({ a, b }) =>
      a === this.self.id ? [b] : b === this.self.id ? [a] : [],
    )
    return {
      slot: snapshot.roster.head.slot,
      origin: record.origin,
      epoch: record.epoch,
      members,
      self,
      neighbours,
      drops: snapshot.drops.flatMap((d) => (d.hostKey ? [decode(d.hostKey)] : [])),
    }
  }

  retired(id: string, epoch: string): boolean {
    return (
      this.store.queries.get`SELECT 1 FROM tunnel_retired WHERE slot=${id} AND epoch=${epoch}` !==
      undefined
    )
  }

  state(tx: string): State | undefined {
    const snapshot = this.journal.current()
    const record = this.store.tunnel.get()
    const meta = this.store.tunnel.metadata()
    if (
      !snapshot?.roster.head ||
      !this.local(snapshot) ||
      !record ||
      !meta ||
      this.store.tunnel.rotation()
    )
      return undefined
    const relay = record.relay ?? this.fallback
    return {
      kind: "state",
      tx,
      head: snapshot.roster.head,
      version: snapshot.roster.version,
      seed: encode(record.slotKey),
      enabled: record.enabled,
      enabledAt: meta.enabledAt,
      relay,
      secret: record.secretRelay === relay ? record.secret : null,
      relayAt: meta.relayAt,
      origin: record.origin,
      epoch: record.epoch,
      nextEpoch: meta.nextEpoch,
      retired: meta.retired,
    }
  }

  receive(input: State | Switch): boolean {
    const snapshot = this.journal.current()
    if (!snapshot?.roster.head || snapshot.roster.version !== input.version) return mismatch()
    const head = snapshot.roster.head
    let adopt = false
    if (input.kind === "switch") {
      if (input.slot !== head.slot || !this.local(snapshot)) return mismatch()
    } else {
      const seed = decode(input.seed)
      if (
        input.head.slot !== head.slot ||
        input.head.born !== head.born ||
        input.head.founder !== head.founder ||
        seed.length !== 32 ||
        slot(seed) !== head.slot ||
        encode(seed) !== input.seed ||
        (input.origin === null) !== (input.epoch === null) ||
        (input.epoch !== null && this.retired(head.slot, input.epoch))
      )
        return mismatch()
      if (
        input.origin !== null &&
        input.nextEpoch === null &&
        ![
          slotPlace(input.relay, head.slot, "single"),
          slotPlace(input.relay, head.slot, "wildcard"),
        ].some((place) => place?.origin === input.origin)
      )
        return mismatch()
      adopt = !this.local(snapshot)
      if (adopt) this.install(snapshot, seed)
    }
    const record = this.store.tunnel.get()!
    const meta = this.store.tunnel.metadata()!
    const wins = (at: number, heldAt: number, value: unknown, held: unknown) =>
      adopt ||
      stamped(
        { at, carried: true, now: 0 },
        { at: heldAt, value: JSON.stringify(held) },
        JSON.stringify(value),
      ) !== undefined
    const enabled = wins(input.enabledAt, meta.enabledAt, input.enabled, record.enabled)
    // A new shared enable does not create permanent local background access. A local
    // CLI decision and an existing enabled installation keep their manual ownership.
    if (enabled && input.enabled && !record.enabled && !this.store.tunnel.manual())
      this.store.tunnel.manage(true)
    if (enabled)
      void this.store.queries
        .run`UPDATE tunnel SET enabled=${Number(input.enabled)},enabled_at=${input.enabledAt} WHERE id=1`
    if (input.kind === "switch") return enabled
    const pair = [input.relay, input.secret]
    const held = [record.relay ?? this.fallback, record.secret]
    const relay = wins(input.relayAt, meta.relayAt, pair, held)
    const same = input.relayAt === meta.relayAt && JSON.stringify(pair) === JSON.stringify(held)
    const resolved =
      same &&
      input.nextEpoch === null &&
      input.epoch !== null &&
      (input.epoch === meta.nextEpoch ||
        record.epoch === null ||
        (input.retired === record.epoch && input.epoch !== record.epoch))
    if (relay || resolved) {
      void this.store.queries.run`UPDATE tunnel SET relay=${input.relay},secret=${input.secret},
        secret_relay=${input.secret === null ? null : input.relay},relay_at=${input.relayAt},
        origin=${input.origin},epoch=${input.epoch},next_epoch=${input.nextEpoch},retired=${input.retired},
        rebinding=0,rebind_from=NULL WHERE id=1`
    }
    return relay || resolved || enabled
  }
}
