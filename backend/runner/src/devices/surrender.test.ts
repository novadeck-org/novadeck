import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto"

import { vi } from "vitest"

import { describe, expect, it } from "../test.js"
import { PoolJournal } from "../tunnel/journal.js"
import { WorkspaceStore } from "../workspaces/store.js"
import { Devices } from "./devices.js"
import { keyId } from "./key.js"
import { deviceKeyInput } from "./pool.js"
import type { KeyBinding } from "./records.js"

const slot = "a".repeat(26)
const otherSlot = "b".repeat(26)
const origin = `https://${slot}.example`
const binding = (): KeyBinding => ({
  slot,
  epoch: randomBytes(16).toString("base64url"),
  pairedBy: randomUUID(),
})
const publicKey = () => {
  const key = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ format: "jwk" })
  return Buffer.concat([
    Buffer.from([4]),
    Buffer.from(key.x!, "base64url"),
    Buffer.from(key.y!, "base64url"),
  ])
}
const fixture = () => {
  const store = new WorkspaceStore()
  const journal = new PoolJournal(store.queries)
  const effects: string[] = []
  const devices = new Devices(store.devices, {
    now: () => 1_000,
    pool: {
      current: () => undefined,
      afterCommit: (effect) => journal.afterCommit(effect),
      changed: () => effects.push("changed"),
    },
  })
  devices.serve({ revoke: (id) => effects.push(`session:${id}`), connected: () => false })
  devices.onEnded((id, why) => effects.push(`${why}:${id}`))
  devices.onRevoked((device) => effects.push(`export:${device.id}`))
  const add = (
    options: {
      origin?: string | null
      binding?: KeyBinding
      via?: { runner: string; device: string }
    } = {},
  ) => {
    const key = publicKey()
    const id = keyId(key)
    store.devices.add({ id, name: "Phone", publicKey: key, createdAt: 1, ...options })
    return id
  }
  return { store, journal, effects, devices, add }
}

describe("a host surrendering its local phone keys", () => {
  it("uses the exact preview set, cleans only its slot, and preserves real revoke deliveries", ({
    resources,
  }) => {
    const test = fixture()
    resources.defer(() => test.store.close())
    const { store, devices } = test
    const own = test.add({ origin, binding: binding() })
    const imported = test.add({ origin, binding: binding() })
    const legacy = test.add({ origin })
    const unknownOrigin = test.add()
    const another = test.add({ origin, binding: { ...binding(), slot: otherSlot } })
    const foreign = test.add({ origin: "https://different.example" })
    const via = test.add({
      origin,
      binding: binding(),
      via: { runner: randomUUID(), device: randomBytes(16).toString("base64url") },
    })
    const credential = randomBytes(16).toString("base64url")
    store.devices.add({
      id: credential,
      name: "Desktop",
      secretHash: randomBytes(32),
      createdAt: 1,
    })
    const real = test.add({ origin, binding: binding() })
    store.devices.revoke(real, 100)
    const payload = JSON.stringify(deviceKeyInput(store.devices.find(real)!, "revoke"))
    void store.queries
      .run`INSERT INTO tunnel_revokes(slot,id,payload) VALUES (${slot},${real},${payload})`
    const peer = randomUUID()
    for (const [id, keySlot, kind] of [
      [own, slot, "enrol"],
      [real, slot, "revoke"],
      [another, otherSlot, "enrol"],
    ] as const)
      store.devices.queueKey({ peer, slot: keySlot, id, kind, payload })
    for (const keySlot of [slot, otherSlot])
      store.devices.ackKey({
        slot: keySlot,
        origin,
        epoch: binding().epoch,
        id: own,
        member: randomBytes(16).toString("base64url"),
        hostKey: randomBytes(32),
      })
    const preview = devices.surrenderingKeys(slot, origin)
    const expected = [own, imported, legacy, unknownOrigin].toSorted()
    expect(preview.map((key) => key.id)).toEqual(expected)
    for (const key of preview) expect(key.public_key).toEqual(store.devices.find(key.id)?.publicKey)
    test.journal.atomic(() => {
      expect(devices.surrenderKeys(slot, origin)).toBe(expected.length)
      expect(test.effects).toEqual([])
    })
    for (const id of expected) {
      expect(store.devices.find(id)).toMatchObject({ revokedAt: 1_000, localOnly: true })
      const moved = test.effects.indexOf(`moved:${id}`)
      expect(moved).toBeGreaterThanOrEqual(0)
      expect(test.effects.indexOf(`session:${id}`)).toBeGreaterThan(moved)
    }
    expect(devices.surrenderingKeys(slot, origin)).toEqual([])
    for (const id of [another, foreign, via, credential])
      expect(store.devices.find(id)?.revokedAt).toBeNull()
    expect(store.devices.find(real)).toMatchObject({ revokedAt: 100 })
    expect(store.devices.find(real)?.localOnly).toBeUndefined()
    expect(
      store.devices
        .pendingKeys()
        .map(({ slot: keySlot, id, kind }) => ({ slot: keySlot, id, kind })),
    ).toEqual([
      { slot, id: real, kind: "revoke" },
      { slot: otherSlot, id: another, kind: "enrol" },
    ])
    expect(store.devices.keyAcks().map((ack) => ack.slot)).toEqual([otherSlot])
    expect(store.queries.all`SELECT payload FROM tunnel_revokes`).toEqual([{ payload }])
    expect(test.effects.some((effect) => effect.startsWith("export:"))).toBe(false)
    expect(devices.surrenderKeys(slot, origin)).toBe(0)
  })

  it("handles a missing local binding without taking keys from a known other origin", ({
    resources,
  }) => {
    const test = fixture()
    resources.defer(() => test.store.close())
    const local = test.add()
    const bound = test.add({ binding: binding(), origin })
    const foreign = test.add({ origin: "https://different.example" })
    expect(test.devices.surrenderingKeys(slot, null).map((key) => key.id)).toEqual(
      [local, bound].toSorted(),
    )
    expect(test.devices.surrenderKeys(slot, null)).toBe(2)
    expect(test.store.devices.find(foreign)?.revokedAt).toBeNull()
  })

  it("rolls back cleanup and its effects with either a storage or outer decision failure", ({
    resources,
  }) => {
    const test = fixture()
    resources.defer(() => test.store.close())
    const id = test.add({ origin, binding: binding() })
    const peer = randomUUID()
    test.store.devices.queueKey({ peer, slot, id, kind: "enrol", payload: "{}" })
    const before = test.store.devices.pendingKeys()
    const fail = vi.spyOn(test.store.devices, "revoke").mockImplementationOnce(() => {
      throw new Error("disk failure")
    })
    expect(() => test.devices.surrenderKeys(slot, origin)).toThrow("disk failure")
    fail.mockRestore()
    expect(test.store.devices.find(id)).toMatchObject({ revokedAt: null })
    expect(test.store.devices.find(id)?.localOnly).toBeUndefined()
    expect(test.store.devices.pendingKeys()).toEqual(before)
    expect(() =>
      test.journal.atomic(() => {
        test.devices.surrenderKeys(slot, origin)
        throw new Error("decision failure")
      }),
    ).toThrow("decision failure")
    expect(test.store.devices.find(id)?.revokedAt).toBeNull()
    expect(test.store.devices.find(id)?.localOnly).toBeUndefined()
    expect(test.store.devices.pendingKeys()).toEqual(before)
    expect(test.effects).toEqual([])
  })
})
