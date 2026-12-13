import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto"

import { maxDevices, type LinkTunnelEnrolled, type PoolDeviceInput } from "@novadeck/protocol"
import type { Session } from "@novadeck/wire/server"
import { vi } from "vitest"

import { Devices, type DevicePool, type DevicePoolMember } from "../devices/devices.js"
import { keyId } from "../devices/key.js"
import { SignIns } from "../devices/sign-in.js"
import type { LinkSession } from "../links/links.js"
import { describe, expect, it } from "../test.js"
import type { Resources } from "../testing/resources.js"
import { WorkspaceStore } from "../workspaces/store.js"
import { PoolDelivery } from "./delivery.js"

const identity = () => randomBytes(16).toString("base64url")
const member = (): DevicePoolMember => ({
  runnerId: randomUUID(),
  member: identity(),
  hostKey: Buffer.from(
    generateKeyPairSync("x25519").publicKey.export({ format: "jwk" }).x!,
    "base64url",
  ),
})
const newKey = () => {
  const key = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey.export({ format: "jwk" })
  return Buffer.concat([
    Buffer.from([4]),
    Buffer.from(key.x!, "base64url"),
    Buffer.from(key.y!, "base64url"),
  ])
}
const owner = { principal: { owner: true } } as Session

type KeyAnswer = { credential: string | null; keyResult?: string; expiresAt?: number }
const setup = (resources: Resources) => {
  const a = member()
  const b = member()
  const slot = "a".repeat(26)
  const epoch = identity()
  const origin = `https://${slot}.example`
  const base = { slot, epoch, origin, members: [a, b], drops: [] }
  const poolA: DevicePool = { ...base, self: a, neighbours: [b.runnerId] }
  const poolB: DevicePool = { ...base, self: b, neighbours: [a.runnerId] }
  const storeA = new WorkspaceStore()
  const storeB = new WorkspaceStore()
  resources.defer(() => storeA.close())
  resources.defer(() => storeB.close())
  const devicesA = new Devices(storeA.devices, { pool: { current: () => poolA } })
  const devicesB = new Devices(storeB.devices, { pool: { current: () => poolB } })
  let fenceA = false
  let fenceB = false
  let readyA = true
  let readyB = true
  let availableA = true
  const sent: { direction: string; input: PoolDeviceInput | LinkTunnelEnrolled }[] = []
  let hook: ((input: PoolDeviceInput) => Promise<KeyAnswer>) | undefined
  let inFlight = 0
  let maxInFlight = 0
  let deliveryA: PoolDelivery
  let deliveryB: PoolDelivery
  const fakeSession = (direction: "A" | "B"): LinkSession =>
    ({
      revision: 52,
      epoch: identity(),
      channel: { open: true, closed: new Promise(() => {}) },
      client: {
        link: {
          device: async (input: PoolDeviceInput) => {
            sent.push({ direction, input })
            inFlight += 1
            maxInFlight = Math.max(maxInFlight, inFlight)
            try {
              return direction === "A" && hook !== undefined
                ? await hook(input)
                : direction === "A"
                  ? deliveryB.receive(a.runnerId, input)
                  : deliveryA.receive(b.runnerId, input)
            } finally {
              inFlight -= 1
            }
          },
          tunnel: async (input: LinkTunnelEnrolled) => {
            sent.push({ direction, input })
            return direction === "A"
              ? deliveryB.enrolled(a.runnerId, input)
              : deliveryA.enrolled(b.runnerId, input)
          },
        },
      },
    }) as unknown as LinkSession
  let sessionA = fakeSession("A")
  const sessionB = fakeSession("B")
  deliveryA = new PoolDelivery({
    devices: devicesA,
    current: () => poolA,
    session: () => (availableA ? sessionA : undefined),
    fenced: () => fenceA,
    ready: () => readyA,
    changed: () => {},
  })
  deliveryB = new PoolDelivery({
    devices: devicesB,
    current: () => poolB,
    session: () => sessionB,
    fenced: () => fenceB,
    ready: () => readyB,
    changed: () => {},
  })
  resources.defer(() => deliveryA.close())
  resources.defer(() => deliveryB.close())
  const signIn = () => {
    const publicKey = newKey()
    const codes = new SignIns()
    const code = codes.make(origin).code
    const id = keyId(publicKey)
    expect(
      devicesA.signInKey({ code, name: "Phone", publicKey, deviceId: id }, origin, codes, {
        slot,
        epoch,
        pairedBy: a.runnerId,
      }),
    ).toEqual({ device: id })
    return id
  }
  const flush = async () => {
    await deliveryA.flush()
    await deliveryB.flush()
    await deliveryA.flush()
  }
  return {
    a,
    b,
    slot,
    epoch,
    origin,
    poolA,
    poolB,
    storeA,
    storeB,
    devicesA,
    devicesB,
    deliveryA,
    deliveryB,
    sent,
    signIn,
    flush,
    hook: (value: typeof hook) => {
      hook = value
    },
    fenceA: (value: boolean) => {
      fenceA = value
    },
    fenceB: (value: boolean) => {
      fenceB = value
    },
    readyA: (value: boolean) => {
      readyA = value
    },
    readyB: (value: boolean) => {
      readyB = value
    },
    availableA: (value: boolean) => {
      availableA = value
    },
    replaceA: () => {
      sessionA = fakeSession("A")
    },
    revisionA: (revision: number) => {
      sessionA = { ...sessionA, revision }
    },
    maxInFlight: () => maxInFlight,
  }
}

describe("pool key delivery", () => {
  it("delivers committed keys and enrolment acks across the edge without a ticket", async ({
    resources,
  }) => {
    const test = setup(resources)
    const id = test.signIn()
    await test.flush()
    expect(test.storeB.devices.find(id)).toMatchObject({
      secretHash: null,
      via: null,
      revokedAt: null,
    })
    expect(test.devicesA.pendingKeys(test.b.runnerId)).toEqual([])
    expect(test.devicesA.pins(id).add.map((pin) => pin.runnerId)).toEqual([
      test.a.runnerId,
      test.b.runnerId,
    ])
    expect(test.devicesB.pins(id).add.map((pin) => pin.runnerId)).toEqual([
      test.b.runnerId,
      test.a.runnerId,
    ])
    expect(test.maxInFlight()).toBe(1)
  })

  it("replays after a lost reply and avoids circulating identical acks", async ({ resources }) => {
    const test = setup(resources)
    const id = test.signIn()
    test.hook(async (input) => {
      test.deliveryB.receive(test.a.runnerId, input)
      throw new Error("Reply lost")
    })
    await test.deliveryA.flush()
    expect(test.devicesA.pendingKeys(test.b.runnerId)).toHaveLength(1)
    test.hook(undefined)
    await test.deliveryA.reconnect(test.b.runnerId)
    await test.flush()
    expect(test.devicesA.pendingKeys(test.b.runnerId)).toEqual([])
    const before = test.sent.length
    await test.flush()
    expect(test.sent).toHaveLength(before)
    expect(test.storeB.devices.find(id)?.revokedAt).toBeNull()
    expect(test.devicesB.signInNotices()).toEqual([])
  })

  it("retries a lost reply after fifteen seconds without a new socket event", async ({
    resources,
  }) => {
    vi.useFakeTimers()
    try {
      const test = setup(resources)
      const id = test.signIn()
      test.hook(async () => {
        throw new Error("Temporary failure")
      })
      await test.deliveryA.flush()
      expect(test.devicesA.pendingKeys(test.b.runnerId)).toHaveLength(1)
      test.hook(undefined)
      await vi.advanceTimersByTimeAsync(15_000)
      await test.flush()
      expect(test.storeB.devices.find(id)?.revokedAt).toBeNull()
      expect(test.devicesA.pendingKeys(test.b.runnerId)).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it("sends revokes before adds, including while fenced or before preflight is ready", async ({
    resources,
  }) => {
    const test = setup(resources)
    const revoked = test.signIn()
    test.devicesA.revoke(revoked, owner)
    const pending = test.signIn()
    test.fenceA(true)
    test.fenceB(true)
    test.readyA(false)
    test.readyB(false)
    await test.flush()
    expect(test.storeB.devices.find(revoked)?.revokedAt).not.toBeNull()
    expect(test.storeB.devices.find(pending)).toBeUndefined()
    expect(
      test.sent
        .filter((row) => row.direction === "A")
        .map((row) => ("key" in row.input ? row.input.key.kind : row.input.kind)),
    ).toEqual(["revoke"])
    test.fenceA(false)
    test.fenceB(false)
    test.readyA(true)
    test.readyB(true)
    await test.flush()
    expect(test.storeB.devices.find(pending)?.revokedAt).toBeNull()
  })

  it("retains work for insecure, old and replaced sessions", async ({ resources }) => {
    const test = setup(resources)
    test.signIn()
    test.availableA(false)
    await test.deliveryA.flush()
    expect(test.sent).toEqual([])
    test.availableA(true)
    test.revisionA(51)
    await test.deliveryA.flush()
    expect(test.sent).toEqual([])
    test.revisionA(52)
    test.hook(async () => {
      test.replaceA()
      return { credential: null, keyResult: "enrolled" }
    })
    await test.deliveryA.flush()
    expect(test.devicesA.pendingKeys(test.b.runnerId)).toHaveLength(1)
    test.hook(undefined)
    await test.flush()
    expect(test.devicesA.pendingKeys(test.b.runnerId)).toEqual([])
  })

  it("rechecks the fence after an in-flight enrolment and never clears its later revoke", async ({
    resources,
  }) => {
    const test = setup(resources)
    const id = test.signIn()
    test.hook(async () => {
      test.fenceA(true)
      return { credential: null, keyResult: "enrolled" }
    })
    await test.deliveryA.flush()
    expect(test.devicesA.pendingKeys(test.b.runnerId)).toHaveLength(1)
    test.devicesA.revoke(id, owner)
    test.hook(undefined)
    await test.flush()
    expect(test.devicesA.pendingKeys(test.b.runnerId)).toEqual([])
    expect(test.storeB.devices.find(id)?.revokedAt).not.toBeNull()
  })

  it("keeps full, absent, unknown and contradictory answers pending", async ({ resources }) => {
    const test = setup(resources)
    test.signIn()
    for (const answer of [
      { credential: null, keyResult: "full" },
      { credential: null },
      { credential: null, keyResult: "future" },
      { credential: "ticket", keyResult: "enrolled" },
      { credential: null, keyResult: "enrolled", expiresAt: 123 },
    ]) {
      test.hook(async () => answer)
      // eslint-disable-next-line no-await-in-loop -- Each peer response is a distinct retry.
      await test.deliveryA.flush()
      expect(test.devicesA.pendingKeys(test.b.runnerId)).toHaveLength(1)
    }
  })

  it("treats a peer's revoked enrolment answer as a real local revoke", async ({ resources }) => {
    const test = setup(resources)
    const id = test.signIn()
    test.hook(async () => ({ credential: null, keyResult: "revoked" }))
    await test.deliveryA.flush()
    expect(test.storeA.devices.find(id)?.revokedAt).not.toBeNull()
    expect(test.devicesA.pins(id).add).toEqual([])
    expect(test.devicesA.pendingKeys(test.b.runnerId)).toEqual([])
  })

  it("retries a sleeping peer at capacity after space opens", async ({ resources }) => {
    const test = setup(resources)
    const full = Array.from({ length: maxDevices }, (_, index) =>
      test.devicesB.mint(`D${index}`, owner),
    )
    const id = test.signIn()
    await test.flush()
    expect(test.devicesA.pendingKeys(test.b.runnerId)).toHaveLength(1)
    test.devicesB.revoke(full[0]!.device.id, owner)
    await test.flush()
    expect(test.storeB.devices.find(id)?.revokedAt).toBeNull()
    expect(test.devicesA.pendingKeys(test.b.runnerId)).toEqual([])
  })

  it("rejects incoming adds until ready while allowing real revokes, and stops on close", async ({
    resources,
  }) => {
    const test = setup(resources)
    const id = test.signIn()
    const input = test.devicesA.pendingKeys(test.b.runnerId)[0]!.input
    test.readyB(false)
    expect(test.deliveryB.receive(test.a.runnerId, input)).toEqual({
      credential: null,
      keyResult: "wrong-pool",
    })
    expect(
      test.deliveryB.receive(test.a.runnerId, { ...input, key: { ...input.key, kind: "revoke" } }),
    ).toEqual({ credential: null, keyResult: "revoked" })
    expect(test.storeB.devices.find(id)?.revokedAt).not.toBeNull()
    test.deliveryA.close()
    await test.deliveryA.flush()
    expect(test.sent.filter((row) => row.direction === "A")).toEqual([])
    expect(() => test.deliveryA.receive(test.b.runnerId, input)).toThrow(
      expect.objectContaining({ code: "FORBIDDEN" }),
    )
  })
})
