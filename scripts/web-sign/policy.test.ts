import { generateKeyPairSync, sign, webcrypto } from "node:crypto"

import { HttpResponse, http } from "msw"

import { describe, expect, it } from "../test"
import { server } from "../test/server"
import { below, check, policyUrl, refusals, versionUrl, type Signed } from "./policy.ts"
import { refusal } from "./publish.ts"
import { buildId, publicKey } from "./signature.ts"

// A build signed as release CI signs one, and its key as the relay's policy would list it.
const signed = async (version = "1.2.3") => {
  const { privateKey, publicKey: pair } = generateKeyPairSync("ec", { namedCurve: "P-256" })
  const statement = Buffer.from(
    `novadeck-web-build/1\n${JSON.stringify({ version, commit: "a".repeat(40), manifest: "b".repeat(64) })}\n`,
  )
  const signature = sign("sha256", statement, { key: privateKey, dsaEncoding: "ieee-p1363" })
  const spki = pair.export({ type: "spki", format: "der" })
  const key = (await publicKey(spki))!
  const jwk = await webcrypto.subtle.exportKey("jwk", key)
  const build: Signed = { statement, signature, key }
  return {
    build,
    spki,
    listed: { id: "release-1", jwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y } },
  }
}
const policy = (keys: unknown[], more: Record<string, unknown> = {}) => ({
  format: 1,
  revision: 3,
  mode: "release",
  keys,
  floor: "0.0.0",
  revoked: [],
  ...more,
})

describe("a signature to publish", () => {
  it("is 64 bytes that verify as the key's over the statement", async () => {
    const { build, spki } = await signed()
    expect(await refusal(build.statement, build.signature, spki)).toBeUndefined()
    expect(await refusal(build.statement, build.signature.subarray(0, 63), spki)).toBe(
      "The signature holds 63 bytes, not the 64 a browser verifies.",
    )
    const changed = Buffer.from(build.signature)
    changed[10]! ^= 1
    expect(await refusal(build.statement, changed, spki)).toBe(
      "The signature isn't that key's over this build's statement.",
    )
    expect(await refusal(build.statement, build.signature, Buffer.from("no key"))).toBe(
      "The public key isn't an ECDSA P-256 key.",
    )
    // The DER form openssl writes is no signature a browser takes. Its length varies by signature.
    const { privateKey, publicKey: pair } = generateKeyPairSync("ec", { namedCurve: "P-256" })
    const der = sign("sha256", build.statement, privateKey)
    expect(await refusal(build.statement, der, pair.export({ type: "spki", format: "der" }))).toBe(
      `The signature holds ${der.byteLength} bytes, not the 64 a browser verifies.`,
    )
  })
})

describe("a signed build under the relay's policy", () => {
  it("is served when its key is listed, at or over the floor, and not withdrawn", async () => {
    const { build, listed } = await signed()
    const other = (await signed()).listed
    expect(await refusals(build, policy([{ ...other, id: "old" }, listed]))).toEqual([])
    expect(await refusals(build, policy([listed], { floor: "1.2.3" }))).toEqual([])
    expect(await refusals(build, policy([listed], { mode: ["release-1"] }))).toEqual([])
    expect(
      await refusals(build, policy([listed]), { policy: { revision: 3, keys: ["release-1"] } }),
    ).toEqual([])
  })

  it("is refused, saying why, for each thing a phone would refuse it for", async () => {
    const { build, listed } = await signed()
    const other = (await signed()).listed
    expect(await refusals(build, policy([]))).toEqual([
      "The policy lists no key this build is signed with.",
    ])
    expect(await refusals(build, policy([other, { id: "broken", jwk: { kty: "EC" } }]))).toEqual([
      "The policy lists no key this build is signed with.",
    ])
    expect(await refusals(build, "any")).toEqual(["The relay's policy isn't an object."])
    expect(
      await refusals(
        build,
        policy([listed], { floor: "1.3.0", revoked: [buildId(build.statement)], mode: ["other"] }),
        { policy: { keys: ["other"] } },
      ),
    ).toEqual([
      "The policy's mode doesn't serve builds signed with release-1.",
      "Version 1.2.3 is under the policy's floor, 1.3.0.",
      `The policy has withdrawn build ${buildId(build.statement)}.`,
      "The live relay doesn't serve key release-1 yet.",
    ])
    expect(await refusals(build, policy([listed]), { commit: "abc" })).toEqual([
      "The live relay serves no policy.",
    ])
    const forged = { ...build, signature: Buffer.alloc(64, 1) }
    expect(await refusals(forged, policy([listed]))).toEqual([
      "The signature doesn't verify under the policy's key release-1.",
    ])
  })

  it("compares versions by their numbers", () => {
    expect(below("1.10.0", "1.9.9")).toBe(false)
    expect(below("1.9.9", "1.10.0")).toBe(true)
    expect(below("2.0.0", "2.0.0")).toBe(false)
    expect(below("0.0.0", "0.0.1")).toBe(true)
    expect(below("nightly", "1.0.0")).toBeUndefined()
  })

  it("reads the policy file and the live relay, and says what it couldn't read", async () => {
    const { build, listed } = await signed()
    server.use(
      http.get(policyUrl, () => HttpResponse.json(policy([listed]))),
      http.get(versionUrl, () => HttpResponse.json({ policy: { keys: ["release-1"] } })),
    )
    expect(await check(build)).toEqual({ reasons: [], enforced: true })
    server.use(http.get(versionUrl, () => new HttpResponse(null, { status: 503 })))
    expect(await check(build)).toEqual({
      reasons: [`The live relay's version couldn't be read: ${versionUrl} answered 503.`],
      enforced: false,
    })
    server.use(http.get(policyUrl, () => new HttpResponse(null, { status: 404 })))
    expect(await check(build)).toEqual({
      reasons: [`The relay's policy couldn't be read: ${policyUrl} answered 404.`],
      enforced: false,
    })
  })

  // A signed build whose key the policy doesn't list is refused under `release` or a list of
  // keys, and under `any` is served only as an unsigned one is. A release's key is to be listed
  // under any mode: an unlisted one holds a release back, from the day the live relay serves a
  // policy, and only warns before.
  it("holds a release back only once the live relay serves a policy", async () => {
    const { build, listed } = await signed()
    const unlisted = policy([], { mode: "any" })
    server.use(
      http.get(policyUrl, () => HttpResponse.json(unlisted)),
      http.get(versionUrl, () => HttpResponse.json({ relay: "novadeck-link", channels: [1] })),
    )
    expect(await check(build)).toEqual({
      reasons: ["The policy lists no key this build is signed with."],
      enforced: false,
    })
    server.use(http.get(versionUrl, () => HttpResponse.json({ policy: { revision: 1, keys: [] } })))
    expect(await check(build)).toEqual({
      reasons: ["The policy lists no key this build is signed with."],
      enforced: true,
    })
    // What it couldn't check holds it back as well, once enforced.
    server.use(http.get(policyUrl, () => new HttpResponse(null, { status: 500 })))
    expect(await check(build)).toMatchObject({ enforced: true, reasons: [expect.any(String)] })
    server.use(http.get(policyUrl, () => HttpResponse.json(policy([listed]))))
    expect(await check(build)).toEqual({
      reasons: ["The live relay doesn't serve key release-1 yet."],
      enforced: true,
    })
    expect(new URL(versionUrl).hostname).toMatch(/^[a-z2-7]{26}\.novadeck\.link$/)
  })
})
