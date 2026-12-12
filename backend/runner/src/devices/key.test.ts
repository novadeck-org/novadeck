import { generateKeyPairSync } from "node:crypto"

import { maxDevices } from "@novadeck/protocol"
import type { Session } from "@novadeck/wire/server"

import { describe, expect, it } from "../test.js"
import { WorkspaceStore } from "../workspaces/store.js"
import { deviceCredential } from "./credential.js"
import { Devices } from "./devices.js"
import { keyId } from "./key.js"
import { SignIns } from "./sign-in.js"

const slot = "https://cc5gqlek2e2rhfy6rnliqgvlrp.novadeck.link"
const owner = { principal: { owner: true } } as Session

// A fresh P-256 public key, the uncompressed point a phone's Web Crypto exports.
const newKey = (): Uint8Array => {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
  const jwk = publicKey.export({ format: "jwk" })
  return Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x!, "base64url"),
    Buffer.from(jwk.y!, "base64url"),
  ])
}

const setUp = () => {
  const store = new WorkspaceStore()
  let at = 1_000
  const revoked: string[] = []
  const devices = new Devices(store.devices, { now: () => at, machines: () => true })
  devices.serve({ revoke: (id) => void revoked.push(id), connected: () => false })
  // The tunnel's own codes, as its invites make them.
  const codes = new SignIns(() => at)
  const code = () => codes.make(slot).code
  const signIn = (
    publicKey = newKey(),
    extra: {
      code?: string
      deviceId?: string
      replaces?: string
      oldKey?: Uint8Array
      proves?: boolean
      origin?: string
    } = {},
  ) => {
    const answer = devices.signInKey(
      {
        code: extra.code ?? code(),
        name: "Pixel",
        deviceId: extra.deviceId ?? keyId(publicKey),
        publicKey,
        ...(extra.replaces !== undefined && {
          replaces: {
            deviceId: extra.replaces,
            ...(extra.oldKey !== undefined && { publicKey: extra.oldKey }),
            checkReplaces: () => extra.proves ?? true,
          },
        }),
      },
      extra.origin ?? slot,
      codes,
      {
        slot: "cc5gqlek2e2rhfy6rnliqgvlrp",
        epoch: "A".repeat(22),
        pairedBy: store.settings.runnerId(),
      },
    )
    return { answer, id: keyId(publicKey), publicKey }
  }
  return {
    store,
    devices,
    revoked,
    codes,
    code,
    signIn,
    later: (ms: number) => {
      at += ms
    },
  }
}

describe("a phone's key on the tunnel", () => {
  it("keeps the host's pairing evidence with the key even after revocation", () => {
    const { store, devices, signIn } = setUp()
    const { id } = signIn()
    const evidence = () =>
      store["database"]
        .prepare("SELECT key_slot, key_epoch, paired_by FROM devices WHERE id = ?")
        .get(id)
    const expected = {
      key_slot: "cc5gqlek2e2rhfy6rnliqgvlrp",
      key_epoch: "A".repeat(22),
      paired_by: store.settings.runnerId(),
    }
    expect(evidence()).toEqual(expected)
    expect(devices.signOutKey(id)).toBe(true)
    expect(evidence()).toEqual(expected)
  })

  it("is seen only once its proof checked out: a lookup before it notes nothing", () => {
    const { devices, signIn, later } = setUp()
    const { id } = signIn()
    const seen = () => devices.list().find((device) => device.id === id)?.lastSeenAt
    later(1_000)
    // A bootstrap `hello`'s lookup, before the signature is checked.
    expect(devices.admitKey(id, slot, { seen: false })).toEqual({ device: { id, name: "Pixel" } })
    expect(seen()).toBeNull()
    // Bound, its proof good.
    devices.seenKey(id)
    expect(seen()).toBe(2_000)
    // A revoked one isn't seen again.
    later(1_000)
    devices.revoke(id, { principal: { owner: true } } as never)
    devices.seenKey(id)
    expect(seen()).toBeUndefined()
  })

  it("signs in with a tunnel code, bound to the slot, and is admitted from there only", () => {
    const { devices, signIn, store } = setUp()
    const { answer, id, publicKey } = signIn()
    expect(answer).toEqual({ device: id })
    expect(store.devices.find(id)).toMatchObject({ origin: slot, secretHash: null })
    expect(Buffer.from(devices.keyOf(id)!)).toEqual(publicKey)
    expect(devices.admitKey(id, slot)).toEqual({ device: { id, name: "Pixel" } })
    expect(devices.admitKey(id, "https://other.novadeck.link")).toBe(false)
    // Listed as any phone or browser signed in from a page: its name and the slot's origin.
    expect(devices.list().find((device) => device.id === id)).toEqual({
      id,
      name: "Pixel",
      createdAt: 1_000,
      lastSeenAt: 1_000,
      connected: false,
      origin: slot,
      from: null,
    })
    // The person is told of it once.
    expect(devices.signInNotices()).toMatchObject([{ device: { id, name: "Pixel" } }])
  })

  it("is never admitted over HTTP, nor is a credential's device over the tunnel", () => {
    const { devices, signIn } = setUp()
    const { id } = signIn()
    expect(devices.verify(`k1.${id}.${"a".repeat(86)}`, { origin: slot })).toBe(false)
    // A credential naming its id proves nothing, as a token or in a page's cookie: there is no
    // secret's hash to prove it against.
    const forged = `${deviceCredential.prefix}${id}_${"a".repeat(43)}`
    expect(devices.verify(forged, { origin: slot })).toBe(false)
    expect(devices.verify(undefined, { origin: slot, cookie: `novadeck-device=${forged}` })).toBe(
      false,
    )
    const minted = devices.mint("Laptop", owner)
    expect(devices.keyOf(minted.device.id)).toBeUndefined()
    expect(devices.admitKey(minted.device.id, slot)).toBe(false)
    expect(devices.admitKey("u".repeat(22), slot)).toBe(false)
  })

  it("refuses a known key before looking at the code, revoked or not", () => {
    const { devices, signIn } = setUp()
    const publicKey = newKey()
    expect(signIn(publicKey).answer).toEqual({ device: keyId(publicKey) })
    // A spent code with the same key: the first sign-in finished, so it's known-key, not code.
    expect(signIn(publicKey, { code: "0000-0000-0000-0000" }).answer).toEqual({
      refused: "known-key",
    })
    devices.revoke(keyId(publicKey), owner)
    expect(signIn(publicKey).answer).toEqual({ refused: "known-key" })
  })

  it("refuses a key that isn't a P-256 point, or whose id isn't its own, as bad-proof", () => {
    const { signIn, code, codes } = setUp()
    const kept = code()
    expect(signIn(new Uint8Array(65), { code: kept }).answer).toEqual({ refused: "bad-proof" })
    expect(signIn(newKey(), { code: kept, deviceId: "x".repeat(22) }).answer).toEqual({
      refused: "bad-proof",
    })
    // Neither spent the code.
    expect(codes.find(kept)).toBeDefined()
  })

  it("refuses a code spent, expired or unknown alike, and spends one only once", () => {
    const { signIn, code, later } = setUp()
    const once = code()
    expect(signIn(newKey(), { code: once }).answer).toHaveProperty("device")
    // Two redemptions of one code: the second finds it spent.
    expect(signIn(newKey(), { code: once }).answer).toEqual({ refused: "code" })
    const stale = code()
    later(10 * 60_000 + 1)
    expect(signIn(newKey(), { code: stale }).answer).toEqual({ refused: "code" })
    expect(signIn(newKey(), { code: "nonsense" }).answer).toEqual({ refused: "code" })
  })

  it("leaves the code good when the runner is full", () => {
    const { devices, signIn, code } = setUp()
    const ids = Array.from({ length: maxDevices }, () => signIn().id)
    const kept = code()
    expect(signIn(newKey(), { code: kept }).answer).toEqual({ refused: "full" })
    devices.revoke(ids[0]!, owner)
    expect(signIn(newKey(), { code: kept }).answer).toHaveProperty("device")
  })

  it("retires the earlier device it replaces, once kept, ending its connections", () => {
    const { devices, signIn, revoked } = setUp()
    const ended: string[] = []
    devices.onEnded((device, why) => void ended.push(`${device} ${why}`))
    const first = signIn()
    const second = signIn(newKey(), { replaces: first.id })
    expect(second.answer).toEqual({ device: second.id })
    expect(devices.admitKey(first.id, slot)).toEqual({ refused: "revoked" })
    expect(revoked).toEqual([first.id])
    expect(devices.admitKey(second.id, slot)).toEqual({ device: { id: second.id, name: "Pixel" } })
    expect(ended).toEqual([`${first.id} replaced`])
  })

  it("answers a retried sign-in that replaced a device as known-key, not as bad-proof", () => {
    const { signIn, code } = setUp()
    const first = signIn()
    const renewed = code()
    const next = { code: renewed, replaces: first.id, oldKey: first.publicKey }
    const key = newKey()
    expect(signIn(key, next).answer).toEqual({ device: keyId(key) })
    // Its answer was lost: the same request again, the device it replaced now signed out.
    expect(signIn(key, next).answer).toEqual({ refused: "known-key" })
  })

  it("keeps the earlier device's name for the key that replaces it", () => {
    const { devices, signIn, store } = setUp()
    const first = signIn()
    devices.rename(first.id, "Work phone", owner)
    const second = signIn(newKey(), { replaces: first.id, oldKey: first.publicKey })
    expect(store.devices.find(second.id)?.name).toBe("Work phone")
  })

  it("adds no origin a page may open the runner's listener from", () => {
    const { devices, signIn } = setUp()
    signIn()
    expect(devices.allows(slot)).toBe(false)
  })

  it("refuses a bad earlier device as bad-proof before the code, which stays good", () => {
    const { devices, signIn, code, codes, revoked } = setUp()
    const first = signIn()
    const gone = signIn()
    devices.revoke(gone.id, owner)
    const page = devices.mint("Laptop", owner)
    const kept = code()
    // Unknown, signed out, a credential's device, another key, a proof that fails, another
    // slot's origin.
    for (const extra of [
      { replaces: keyId(newKey()) },
      { replaces: gone.id },
      { replaces: page.device.id },
      { replaces: first.id, oldKey: newKey() },
      { replaces: first.id, proves: false },
      { replaces: first.id, origin: "https://other.novadeck.link" },
    ])
      expect(signIn(newKey(), { code: kept, ...extra }).answer).toEqual({ refused: "bad-proof" })
    expect(revoked).toEqual([gone.id])
    expect(codes.find(kept)).toBeDefined()
    const right = signIn(newKey(), { code: kept, replaces: first.id, oldKey: first.publicKey })
    expect(right.answer).toEqual({ device: right.id })
    expect(devices.admitKey(first.id, slot)).toEqual({ refused: "revoked" })
  })

  it("is refused as revoked once signed out, its key still known", () => {
    const { devices, signIn } = setUp()
    const one = signIn()
    devices.revoke(one.id, owner)
    expect(devices.admitKey(one.id, slot)).toEqual({ refused: "revoked" })
    // A proof by it is refused as revoked, not as unknown.
    expect(devices.keyOf(one.id)).toBeDefined()
  })

  it("signs itself out over its own connection, a key's device only, once", () => {
    const { devices, signIn, store } = setUp()
    const one = signIn()
    expect(devices.signOutKey(one.id)).toBe(true)
    expect(devices.admitKey(one.id, slot)).toEqual({ refused: "revoked" })
    expect(devices.signOutKey(one.id)).toBe(false)
    // A credential's device isn't signed out this way.
    store.devices.add({
      id: "c".repeat(22),
      name: "Laptop",
      secretHash: new Uint8Array(32),
      createdAt: 1,
    })
    expect(devices.signOutKey("c".repeat(22))).toBe(false)
    expect(devices.signOutKey("u".repeat(22))).toBe(false)
  })

  it("tells the tunnel of every device revoked, by any path, until it stops listening", () => {
    const { devices, signIn } = setUp()
    const ended: string[] = []
    const stop = devices.onEnded((device, why) => void ended.push(`${device} ${why}`))
    const [one, two, three] = [signIn(), signIn(), signIn()]
    devices.revoke(one.id, owner)
    devices.signOutKey(two.id)
    stop()
    devices.revoke(three.id, owner)
    expect(ended).toEqual([`${one.id} revoked`, `${two.id} signed-out`])
  })

  it("signs out every phone's key, or those of any origin but one, never a credential's", () => {
    const { devices, signIn, store } = setUp()
    const here = signIn()
    const elsewhere = signIn(newKey(), { origin: "https://other.novadeck.link" })
    store.devices.add({
      id: "c".repeat(22),
      name: "Laptop",
      secretHash: new Uint8Array(32),
      createdAt: 1,
    })
    expect(devices.revokeKeys(slot)).toBe(1)
    expect(devices.admitKey(elsewhere.id, "https://other.novadeck.link")).toEqual({
      refused: "revoked",
    })
    expect(devices.admitKey(here.id, slot)).toMatchObject({ device: { id: here.id } })
    expect(devices.revokeKeys()).toBe(1)
    expect(devices.admitKey(here.id, slot)).toEqual({ refused: "revoked" })
    expect(store.devices.find("c".repeat(22))?.revokedAt).toBeNull()
  })

  it("can't invite another device from a phone on the tunnel", () => {
    const { devices, signIn } = setUp()
    const { id } = signIn()
    const phone = {
      principal: { device: { id, name: "Pixel" } },
      device: { id, name: "Pixel" },
    } as Session
    expect(() => devices.invite(phone)).toThrow(/can't invite/)
  })
})
