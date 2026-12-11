import { describe, expect, it } from "../test.js"
import { hostKeyOf, knockOf, newKeys, pairingLink, slotKeyOf, slotOf, slotPlace } from "./keys.js"
import { loadLink } from "./link.js"

// Contract 1's vectors (novadeck-link contract-tests/vectors/r1.json).
const hex = (text: string) => Buffer.from(text, "hex")
const vectors = {
  slotKeySeed: hex("11".repeat(32)),
  slotPublicKey: hex("d04ab232742bb4ab3a1368bd4615e4e6d0224ab71a016baf8520a332c9778737"),
  slot: "cc5gqlek2e2rhfy6rnliqgvlrp",
  hostPublicKey: hex("22".repeat(32)),
  knock: hex("9eddf0171fb4d97aaad907d215df7d0aa40d12b646395a84b2d8b4202c7bd650"),
}

describe("the tunnel's host keys", () => {
  it("name the slot and the knock as contract 1's vectors do", () => {
    const slotKey = slotKeyOf(vectors.slotKeySeed)
    expect(Buffer.from(slotKey.publicKey)).toEqual(vectors.slotPublicKey)
    expect(slotOf(slotKey.publicKey)).toBe(vectors.slot)
    expect(Buffer.from(knockOf(vectors.hostPublicKey))).toEqual(vectors.knock)
  })

  it("are fresh each time, a new slot with each", () => {
    const first = newKeys()
    const second = newKeys()
    expect(slotOf(slotKeyOf(first.slotKey).publicKey)).not.toBe(
      slotOf(slotKeyOf(second.slotKey).publicKey),
    )
    expect(hostKeyOf(first.hostKey).publicKey).toHaveLength(32)
    expect(slotOf(slotKeyOf(first.slotKey).publicKey)).toMatch(/^[a-z2-7]{26}$/)
  })

  it("place a slot under the relay's hostname, its port kept only where it isn't the scheme's", () => {
    expect(slotPlace("https://novadeck.link", vectors.slot)).toEqual({
      origin: `https://${vectors.slot}.novadeck.link`,
      hostUrl: `wss://${vectors.slot}.novadeck.link/r1/host`,
      dataUrl: `wss://${vectors.slot}.novadeck.link/r1/data`,
      versionUrl: `https://${vectors.slot}.novadeck.link/version`,
      stateUrl: `https://${vectors.slot}.novadeck.link/r1/state`,
    })
    expect(slotPlace("wss://Relay.Example:443/", vectors.slot)?.origin).toBe(
      `https://${vectors.slot}.relay.example`,
    )
    expect(slotPlace("http://localhost:8787", vectors.slot)).toMatchObject({
      origin: `http://${vectors.slot}.localhost:8787`,
      hostUrl: `ws://${vectors.slot}.localhost:8787/r1/host`,
    })
    expect(slotPlace("ftp://relay.example", vectors.slot)).toBeUndefined()
    expect(slotPlace("not a url", vectors.slot)).toBeUndefined()
  })

  it("make a pairing link with the host key and code in its fragment", () => {
    expect(pairingLink("https://s.novadeck.link", vectors.hostPublicKey, "ABCD-EFGH")).toBe(
      `https://s.novadeck.link/#t1.${vectors.hostPublicKey.toString("base64url")}.ABCD-EFGH`,
    )
  })
})

describe("the channel library this runner ships", () => {
  it("signs an admission this runner's keys agree with", async () => {
    // The installed package, or another built copy where NOVADECK_LINK_CLIENT names one.
    const link = (await loadLink(process.env.NOVADECK_LINK_CLIENT))!
    expect(link).toBeDefined()
    expect(link.channelVersions).toContain(1)
    const { slotKey, hostKey } = newKeys()
    const slotPub = slotKeyOf(slotKey).publicKey
    const header = link.admissionHeader({
      slotKey,
      hostPublicKey: hostKeyOf(hostKey).publicKey,
      origin: "http://x.localhost:8787",
      instance: new Uint8Array(16),
      minute: 1,
    })
    const bytes = Buffer.from(header, "base64url")
    // Format byte, flags, then the slot key's public half (contract 1, §1.4).
    expect(Buffer.from(bytes.subarray(2, 34)).equals(Buffer.from(slotPub))).toBe(true)
  })

  // What the tunnel reads to give phones the build as its release made it (`signs`, ./tunnel.ts):
  // a library that didn't say so would be given no signed build, and nothing would show it.
  it("asks for the signed build, and says so", async () => {
    const link = (await loadLink(process.env.NOVADECK_LINK_CLIENT))!
    expect(link.bootstrapOps).toContain("page.signed")
    expect(link.bootstrapOps).toContain("page.manifest")
    expect(link.bootstrapOps).toContain("page.file")
  })
})
