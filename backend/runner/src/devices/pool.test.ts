import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { maxDevices, type PoolDeviceInput, type PoolDeviceRevoke } from "@novadeck/protocol"
import type { Session } from "@novadeck/wire/server"
import { vi } from "vitest"

import { describe, expect, it } from "../test.js"
import type { Resources } from "../testing/resources.js"
import { WorkspaceStore } from "../workspaces/store.js"
import { Devices, type DevicePool, type DevicePoolMember } from "./devices.js"
import { keyId } from "./key.js"
import { SignIns } from "./sign-in.js"

const owner = { principal: { owner: true } } as Session
const id = () => randomBytes(16).toString("base64url")
const newKey = () => {
  const key = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ format: "jwk" })
  return Buffer.concat([
    Buffer.from([4]),
    Buffer.from(key.x!, "base64url"),
    Buffer.from(key.y!, "base64url"),
  ])
}
const member = (): DevicePoolMember => ({
  runnerId: randomUUID(),
  member: id(),
  hostKey: Buffer.from(
    generateKeyPairSync("x25519").publicKey.export({ format: "jwk" }).x!,
    "base64url",
  ),
})

const setup = (resources: Resources, database?: string) => {
  const store = new WorkspaceStore(database)
  resources.defer(() => store.close())
  const self = member()
  const other = member()
  const third = member()
  let pool: DevicePool = {
    slot: "a".repeat(26),
    origin: `https://${"a".repeat(26)}.example`,
    epoch: id(),
    self,
    members: [self, other, third],
    neighbours: [other.runnerId, third.runnerId],
    drops: [],
  }
  let failJournal = false
  const ended: string[] = []
  const changed: (string | undefined)[] = []
  const devices = new Devices(store.devices, {
    now: () => 1_000,
    machines: () => true,
    pool: {
      current: () => pool,
      changed: (device) => {
        changed.push(device)
      },
      recordRevoke: (input) => {
        if (failJournal) throw new Error("Journal unavailable")
        void store.queries
          .run`INSERT OR IGNORE INTO tunnel_revokes (slot,id,payload) VALUES (${input.key.slot}, ${input.device.id}, ${JSON.stringify(input)})`
      },
    },
  })
  devices.serve({
    revoke: (device) => {
      ended.push(device)
    },
    connected: () => false,
  })
  const codes = new SignIns(() => 1_000)
  const signIn = (
    publicKey = newKey(),
    replaces?: string,
    code = codes.make(pool.origin).code,
  ) => ({
    publicKey,
    code,
    id: keyId(publicKey),
    answer: devices.signInKey(
      {
        publicKey,
        code,
        name: "Phone",
        deviceId: keyId(publicKey),
        ...(replaces !== undefined && {
          replaces: { deviceId: replaces, checkReplaces: () => true },
        }),
      },
      pool.origin,
      codes,
      { slot: pool.slot, epoch: pool.epoch, pairedBy: self.runnerId },
    ),
  })
  const input = (kind: "enrol" | "revoke" = "enrol", publicKey = newKey()): PoolDeviceInput => ({
    device: { id: keyId(publicKey), name: "Phone" },
    revoke: true,
    key: {
      kind,
      slot: pool.slot,
      origin: pool.origin,
      epoch: pool.epoch,
      pairedBy: other.runnerId,
      publicKey: publicKey.toString("base64url"),
    },
  })
  const journal = () => store.queries.all`SELECT payload FROM tunnel_revokes`
  return {
    store,
    devices,
    self,
    other,
    third,
    codes,
    signIn,
    input,
    ended,
    changed,
    journal,
    get pool() {
      return pool
    },
    setPool: (next: DevicePool) => {
      pool = next
    },
    failJournal: () => {
      failJournal = true
    },
  }
}

describe("durable pool device keys", () => {
  it("commits a sign-in and every neighbour's work together, before spending its code", ({
    resources,
  }) => {
    const test = setup(resources)
    const { devices, store, codes } = test
    const pending = vi.spyOn(store.devices, "queueKey").mockImplementationOnce(() => {
      throw new Error("Disk unavailable")
    })
    const publicKey = newKey()
    const code = codes.make(test.pool.origin).code
    expect(() => test.signIn(publicKey, undefined, code)).toThrow("Disk unavailable")
    expect(store.devices.find(keyId(publicKey))).toBeUndefined()
    expect(devices.pendingKeys()).toEqual([])
    expect(codes.find(code)).toBeDefined()
    pending.mockRestore()
    expect(test.signIn(publicKey, undefined, code).answer).toEqual({ device: keyId(publicKey) })
    expect(
      devices
        .pendingKeys()
        .map((row) => row.peer)
        .toSorted(),
    ).toEqual(test.pool.neighbours.toSorted())
    expect(codes.find(code)).toBeUndefined()
    expect(devices.keyAcks()).toMatchObject([
      { id: keyId(publicKey), runnerId: test.self.runnerId },
    ])
  })

  it("rolls a replacement and its revoke journal back together on failure", ({ resources }) => {
    const test = setup(resources)
    const first = test.signIn()
    test.failJournal()
    const key = newKey()
    const code = test.codes.make(test.pool.origin).code
    expect(() => test.signIn(key, first.id, code)).toThrow("Journal unavailable")
    expect(test.store.devices.find(first.id)?.revokedAt).toBeNull()
    expect(test.store.devices.find(keyId(key))).toBeUndefined()
    expect(test.ended).toEqual([])
    expect(test.journal()).toEqual([])
    expect(test.codes.find(code)).toBeDefined()
  })

  it("queues replacement revokes and clears acks before closing the earlier phone", ({
    resources,
  }) => {
    const test = setup(resources)
    const first = test.signIn()
    const seen: string[] = []
    test.devices.onEnded((device, why) => {
      expect(
        test.devices
          .pendingKeys()
          .filter((row) => row.input.device.id === first.id)
          .every((row) => row.input.key.kind === "revoke"),
      ).toBe(true)
      expect(test.devices.keyAcks().some((ack) => ack.id === first.id)).toBe(false)
      seen.push(`${device}:${why}`)
    })
    const second = test.signIn(newKey(), first.id)
    expect(second.answer).toEqual({ device: second.id })
    expect(seen).toEqual([`${first.id}:replaced`])
    expect(test.journal()).toHaveLength(1)
    expect(test.devices.revokedKey(first.id, first.publicKey)).toBe(true)
    expect(test.devices.revokedKey(first.id, newKey())).toBe(false)
  })

  it("imports real rows without a bearer, ticket, seen time or a second sign-in notice", ({
    resources,
  }) => {
    const test = setup(resources)
    const input = test.input()
    expect(test.devices.importKey(input, test.other)).toBe("enrolled")
    expect(test.store.devices.find(input.device.id)).toMatchObject({
      secretHash: null,
      via: null,
      lastSeenAt: null,
      origin: input.key.origin,
      binding: { slot: input.key.slot, epoch: input.key.epoch, pairedBy: input.key.pairedBy },
    })
    expect(test.devices.signInNotices()).toEqual([])
    expect(test.devices.pendingKeys().map((row) => row.peer)).toEqual([test.third.runnerId])
    expect(test.devices.deliveredKey(test.third.runnerId, input)).toBe(true)
    expect(test.devices.importKey(input, test.other)).toBe("enrolled")
    expect(test.devices.pendingKeys()).toEqual([])
    expect(
      test.devices.importKey(
        { ...input, key: { ...input.key, pairedBy: randomUUID() } },
        test.other,
      ),
    ).toBe("conflict")
    expect(
      test.devices.importKey(
        { ...input, key: { ...input.key, origin: "https://elsewhere.example" } },
        test.other,
      ),
    ).toBe("wrong-pool")
  })

  it("validates actual P-256 points and ids even on duplicates or credential collisions", ({
    resources,
  }) => {
    const test = setup(resources)
    const input = test.input()
    const bad = Buffer.concat([Buffer.from([4]), Buffer.alloc(64)])
    expect(() =>
      test.devices.importKey(
        { ...input, key: { ...input.key, publicKey: bad.toString("base64url") } },
        test.other,
      ),
    ).toThrow(expect.objectContaining({ code: "BAD_REQUEST" }))
    expect(() =>
      test.devices.importKey({ ...input, device: { ...input.device, id: id() } }, test.other),
    ).toThrow(expect.objectContaining({ code: "BAD_REQUEST" }))
    test.store.devices.add({
      id: input.device.id,
      name: "Credential",
      secretHash: randomBytes(32),
      createdAt: 1,
    })
    expect(test.devices.importKey(input, test.other)).toBe("conflict")
    expect(test.store.devices.find(input.device.id)?.publicKey).toBeNull()
  })

  it("keeps revoke-before-enrol tombstones outside capacity and ignores historical origin/epoch", ({
    resources,
  }) => {
    const test = setup(resources)
    for (let index = 0; index < maxDevices; index += 1) test.devices.mint(`D${index}`, owner)
    const enrol = test.input()
    const revoke: PoolDeviceRevoke = {
      ...enrol,
      key: { ...enrol.key, kind: "revoke", origin: "https://old.example", epoch: id() },
    }
    expect(test.devices.importKey(revoke, test.other)).toBe("revoked")
    expect(test.devices.importKey(enrol, test.other)).toBe("revoked")
    expect(test.store.devices.count()).toBe(maxDevices)
    expect(test.devices.pendingKeys().every((row) => row.input.key.kind === "revoke")).toBe(true)
    expect(test.journal()).toHaveLength(1)
  })

  it("persists capacity waits, forwards them once and retries when a device is revoked", ({
    resources,
  }) => {
    const test = setup(resources)
    const credentials = Array.from({ length: maxDevices }, (_, index) =>
      test.devices.mint(`D${index}`, owner),
    )
    const input = test.input()
    expect(test.devices.importKey(input, test.other)).toBe("full")
    expect(
      test.devices
        .pendingKeys()
        .map((row) => row.peer)
        .toSorted(),
    ).toEqual([test.self.runnerId, test.third.runnerId].toSorted())
    expect(test.devices.deliveredKey(test.third.runnerId, input)).toBe(true)
    expect(test.devices.importKey(input, test.other)).toBe("full")
    expect(test.devices.pendingKeys()).toHaveLength(1)
    test.devices.revoke(credentials[0]!.device.id, owner)
    expect(test.store.devices.find(input.device.id)?.revokedAt).toBeNull()
    expect(test.devices.pendingKeys(test.self.runnerId)).toEqual([])
  })

  it("never clears a later revoke with an older enrolment receipt and keeps more than 256 revokes", ({
    resources,
  }) => {
    const test = setup(resources)
    const enrol = test.input()
    test.devices.importKey(enrol, test.other)
    const revoke: PoolDeviceRevoke = { ...enrol, key: { ...enrol.key, kind: "revoke" } }
    test.devices.importKey(revoke, test.other)
    expect(test.devices.deliveredKey(test.third.runnerId, enrol)).toBe(false)
    for (let index = 0; index < 257; index += 1)
      test.devices.importKey(test.input("revoke"), test.other)
    expect(test.devices.pendingKeys(test.third.runnerId)).toHaveLength(258)
    expect(test.store.devices.count()).toBe(0)
  })

  it("defers early acks and exposes only exact live pins, with self first and durable drops", ({
    resources,
  }) => {
    const test = setup(resources)
    const input = test.input()
    const ack = {
      slot: input.key.slot,
      origin: input.key.origin,
      epoch: input.key.epoch,
      id: input.device.id,
      runnerId: test.other.runnerId,
      member: test.other.member,
      hostKey: Buffer.from(test.other.hostKey).toString("base64url"),
    }
    expect(test.devices.acknowledgeKey(ack)).toBe(true)
    expect(test.devices.pins(input.device.id).add).toEqual([])
    expect(test.devices.keyAcks()).toEqual([])
    test.devices.importKey(input, test.third)
    expect(test.devices.pins(input.device.id).add.map((pin) => pin.runnerId)).toEqual([
      test.self.runnerId,
      test.other.runnerId,
    ])
    expect(test.devices.acknowledgeKey(ack)).toBe(false)
    expect(test.devices.acknowledgeKey({ ...ack, epoch: id() })).toBe(false)
    test.devices.dropKeyAcks(test.other.member)
    test.setPool({ ...test.pool, drops: [test.other.hostKey] })
    expect(test.devices.pins(input.device.id).add.map((pin) => pin.runnerId)).toEqual([
      test.self.runnerId,
    ])
    expect(test.devices.pins(input.device.id).drop).toEqual([Uint8Array.from(test.other.hostKey)])
  })

  it("retires an epoch permanently and keeps local cleanup out of export replay", ({
    resources,
  }) => {
    const test = setup(resources)
    const retired = test.signIn()
    expect(test.devices.retireKeys(test.pool.slot, test.pool.epoch)).toBe(1)
    const late = test.input()
    expect(test.devices.importKey(late, test.other)).toBe("revoked")
    const next = { ...test.pool, epoch: id() }
    test.setPool(next)
    const cleaned = test.signIn()
    expect(test.devices.cleanupKeys(next.slot)).toBe(1)
    expect(test.store.devices.find(cleaned.id)?.localOnly).toBe(true)
    test.devices.rebuildKeys(test.third.runnerId)
    const work = test.devices.pendingKeys(test.third.runnerId)
    expect(
      work.some((row) => row.input.device.id === retired.id && row.input.key.kind === "revoke"),
    ).toBe(true)
    expect(work.some((row) => row.input.device.id === cleaned.id)).toBe(false)
    expect(test.journal()).toHaveLength(2)
  })

  it("authenticates current sources for enrol and limits retained sources to real revokes", ({
    resources,
  }) => {
    const test = setup(resources)
    const input = test.input()
    expect(() => test.devices.importKey(input, { runnerId: randomUUID() })).toThrow(
      expect.objectContaining({ code: "FORBIDDEN" }),
    )
    const source = { runnerId: randomUUID(), retained: true as const }
    expect(() => test.devices.importKey(input, source)).toThrow(
      expect.objectContaining({ code: "FORBIDDEN" }),
    )
    expect(
      test.devices.importKey({ ...input, key: { ...input.key, kind: "revoke" } }, source),
    ).toBe("revoked")
  })

  it("applies every valid handoff revoke while reporting and forwarding cross-slot conflicts", ({
    resources,
  }) => {
    const test = setup(resources)
    const local = test.signIn()
    const existing = test.store.devices.find(local.id)!
    const first = test.input("revoke") as PoolDeviceRevoke
    const last = test.input("revoke") as PoolDeviceRevoke
    const collision: PoolDeviceRevoke = {
      device: { id: local.id, name: "Another slot" },
      revoke: true,
      key: {
        ...first.key,
        slot: "b".repeat(26),
        origin: "https://another.example",
        publicKey: local.publicKey.toString("base64url"),
      },
    }
    expect(test.devices.applyRevokes([first, collision, last], [test.third.runnerId])).toEqual({
      revoked: [first.device.id, last.device.id],
      conflicts: [local.id],
    })
    expect(test.store.devices.find(local.id)).toEqual(existing)
    expect(test.store.devices.find(first.device.id)?.revokedAt).not.toBeNull()
    expect(test.store.devices.find(last.device.id)?.revokedAt).not.toBeNull()
    expect(test.journal()).toHaveLength(3)
    const forwarded = test.devices
      .pendingKeys(test.third.runnerId)
      .filter((row) => row.input.key.kind === "revoke")
    expect(forwarded.map((row) => row.input.device.id).toSorted()).toEqual(
      [first.device.id, local.id, last.device.id].toSorted(),
    )
    expect(
      test.devices.applyRevokes([first, collision, last], [test.third.runnerId]).conflicts,
    ).toEqual([local.id])
    expect(test.journal()).toHaveLength(3)
  })

  it("preserves the original SQLite failure when the transaction was already rolled back", ({
    resources,
  }) => {
    const test = setup(resources)
    const failure = Object.assign(new Error("Original disk failure"), { code: "SQLITE_FULL" })
    let received: unknown
    try {
      test.store.devices.transaction(() => {
        void test.store.queries.run`ROLLBACK`
        throw failure
      })
    } catch (error) {
      received = error
    }
    expect(received).toBe(failure)
    expect(test.signIn().answer).toHaveProperty("device")
  })

  it("uses the committed device pool consistently to identify pool keys", ({ resources }) => {
    const test = setup(resources)
    const phone = test.signIn()
    const ordinary = new Devices(test.store.devices)
    expect(ordinary.isPoolKey(phone.id)).toBe(false)
    expect(ordinary.names().some((device) => device.id === phone.id)).toBe(true)
    expect(test.devices.isPoolKey(phone.id)).toBe(true)
    expect(test.devices.names().some((device) => device.id === phone.id)).toBe(false)
    const credential = test.devices.mint("Bearer", owner)
    expect(test.devices.isPoolKey(credential.device.id)).toBe(false)
    expect(test.devices.isPoolKey(id())).toBe(false)
  })

  it("applies historical handoff revokes and queues the exact survivor routes atomically", ({
    resources,
  }) => {
    const test = setup(resources)
    const input = test.input("revoke") as PoolDeviceRevoke
    test.setPool({ ...test.pool, slot: "b".repeat(26), epoch: id() })
    test.devices.applyRevokes([input], [test.third.runnerId])
    expect(test.store.devices.find(input.device.id)?.revokedAt).not.toBeNull()
    expect(test.devices.pendingKeys(test.third.runnerId)).toEqual([
      { peer: test.third.runnerId, input },
    ])
    expect(test.journal()).toHaveLength(1)
  })

  it("replays committed work and acks after reopening, preserving cleanup and retired epochs", async ({
    resources,
  }) => {
    const directory = await mkdtemp(join(tmpdir(), "novadeck-pool-devices-"))
    resources.defer(() => rm(directory, { recursive: true, force: true }))
    const database = join(directory, "workspace.sqlite")
    const test = setup(resources, database)
    const live = test.signIn()
    const before = test.devices.pendingKeys()
    const acks = test.devices.keyAcks()
    test.store.close()
    const reopened = new WorkspaceStore(database)
    resources.defer(() => reopened.close())
    const devices = new Devices(reopened.devices, { pool: { current: () => test.pool } })
    expect(devices.pendingKeys()).toEqual(before)
    expect(devices.keyAcks()).toEqual(acks)
    expect(devices.pins(live.id).add.map((pin) => pin.runnerId)).toEqual([test.self.runnerId])
    expect(devices.cleanupKeys(test.pool.slot)).toBe(1)
    reopened.close()
    const final = new WorkspaceStore(database)
    resources.defer(() => final.close())
    const recovery = new Devices(final.devices, { pool: { current: () => test.pool } })
    recovery.rebuildKeys(test.third.runnerId)
    expect(recovery.pendingKeys()).toEqual([])
    expect(final.devices.find(live.id)?.localOnly).toBe(true)
  })

  it("keeps pool keys out of legacy names and tickets while still retiring old tickets on revoke", ({
    resources,
  }) => {
    const test = setup(resources)
    const key = test.signIn()
    const names: string[] = []
    const revokes: string[] = []
    test.devices.onRenamed((device) => {
      names.push(device.id)
    })
    test.devices.onRevoked((device) => {
      revokes.push(device.id)
    })
    expect(test.devices.names()).toEqual([])
    expect(
      test.devices.mintFor({ runner: test.other.runnerId, device: key.id }, "Phone", true),
    ).toBeNull()
    expect(
      test.devices.ticketFor(
        { runner: test.other.runnerId, device: key.id },
        "Phone",
        true,
        test.pool.origin,
      ),
    ).toBeNull()
    test.devices.rename(key.id, "New phone", owner)
    expect(names).toEqual([])
    test.devices.revoke(key.id, owner)
    expect(revokes).toEqual([key.id])
    expect(test.ended).toEqual([key.id])
  })

  it("authorizes approval only from a direct live proof or the authenticated owner", ({
    resources,
  }) => {
    const test = setup(resources)
    const credential = test.devices.mint("Direct", owner)
    const principal = test.devices.verify(credential.credential) as NonNullable<
      Session["principal"]
    >
    const session = { authenticated: true, closed: false, principal } as Session
    expect(test.devices.approvalEligible(session)).toBe(true)
    expect(
      test.devices.approvalEligible({
        ...session,
        principal: { device: { id: credential.device.id, name: "Direct" } },
      }),
    ).toBe(false)
    const via = { runner: test.other.runnerId, device: id() }
    const ticket = test.devices.ticketFor(via, "Via", false, "https://page.example")!
    const ticketPrincipal = test.devices.verify(ticket.ticket, {
      origin: "https://page.example",
    }) as Session["principal"]
    expect(test.devices.approvalEligible({ ...session, principal: ticketPrincipal })).toBe(false)
    test.devices.revoke(credential.device.id, owner)
    expect(test.devices.approvalEligible(session)).toBe(false)
    expect(test.devices.approvalEligible({ ...session, principal: { owner: true } })).toBe(true)
    expect(
      test.devices.approvalEligible({ ...session, closed: true, principal: { owner: true } }),
    ).toBe(false)
  })
})
