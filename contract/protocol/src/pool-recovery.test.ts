import { gated, servesValue } from "@novadeck/wire/client"
import { describe, expect, it } from "vitest"

import { contract } from "./contract.js"
import {
  linkTunnelAnswer,
  linkTunnelInput,
  poolCandidate,
  isPoolCandidate,
  poolHandoffReceipt,
  type LinkTunnelInput,
} from "./link-tunnel.js"
import { linkedCredential, machine } from "./machines.js"
import { newer, readerOf } from "./open.js"
import {
  linkDeviceInput,
  poolDeviceInput,
  poolDeviceKey,
  poolDevicePublicKey,
  poolDeviceRevoke,
  type PoolDeviceRevoke,
} from "./pool-device.js"
import { poolRecoverySince } from "./pool-fields.js"
import {
  linkDropInput,
  poolAdmissionRequest,
  poolForgetPlan,
  poolJoinPlan,
  poolRemovePlan,
} from "./pool-machines.js"
import { answerReaders } from "./readers.js"
import { personSettings, personSettingsStamps, runnerSettings } from "./settings.js"

const encode = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "")
const bytes = (hex: string) =>
  Uint8Array.from(hex.match(/../g)!, (pair) => Number.parseInt(pair, 16))
const id = (value: number) => {
  const raw = new Uint8Array(16)
  new DataView(raw.buffer).setUint32(12, value)
  return encode(raw)
}
const hash = encode(new Uint8Array(32))
const host = encode(Uint8Array.from({ length: 32 }, (_, index) => (index === 0 ? 9 : 0)))
const runner = (value: number) => `00000000-0000-4000-8000-${value.toString().padStart(12, "0")}`
const ref = (value: number) => ({ id: runner(value), name: `machine ${value}` })
const slot = "a".repeat(26)
const origin = "https://slot.example"
const tx = id(1)
const point = bytes(
  "04" +
    "6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296" +
    "4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5",
)
const revoke: PoolDeviceRevoke = {
  device: { id: id(2), name: "phone" },
  revoke: true,
  key: {
    kind: "revoke",
    slot,
    origin,
    epoch: id(3),
    publicKey: encode(point),
    pairedBy: runner(1),
  },
}
const request = {
  tx,
  digest: hash,
  sponsor: runner(1),
  edge: id(4),
  issuer: runner(1),
  redeemer: runner(2),
  joining: ref(2),
  member: id(5),
  slot,
  version: id(6),
  roster: [ref(1), ref(2)],
}
const receipt = {
  tx,
  digest: hash,
  slot,
  voter: runner(1),
  recipient: runner(2),
  phase: "vote" as const,
  count: 1,
  hash,
}
const vote = { tx, coordinator: runner(1), digest: hash, by: runner(1), version: id(6) }
const recovery: LinkTunnelInput[] = [
  {
    kind: "enrolled",
    tx,
    slot,
    origin,
    epoch: id(3),
    id: id(2),
    runnerId: runner(1),
    member: id(5),
    hostKey: host,
  },
  { kind: "retire", tx, slot, epoch: id(3) },
  {
    kind: "handoff",
    tx,
    digest: hash,
    slot,
    by: runner(1),
    phase: "vote",
    count: 1,
    hash,
    index: 0,
    items: [revoke],
  },
  { kind: "receipt", tx, digest: hash, by: runner(1) },
  { kind: "release", tx, digest: hash },
  { kind: "askJoin", edge: id(4) },
  {
    kind: "joinRequest",
    edge: id(4),
    issuer: runner(1),
    redeemer: runner(2),
    joining: ref(2),
    member: id(5),
    hostKey: host,
    version: id(6),
    before: hash,
  },
  { kind: "preview", request },
  { kind: "joinConsent", tx, digest: hash, edge: id(4), member: id(5), allow: true },
  { kind: "admission", request, to: runner(3) },
  {
    kind: "admissionDecision",
    tx,
    digest: hash,
    sponsor: runner(1),
    edge: id(4),
    member: id(5),
    slot,
    version: id(6),
    by: runner(3),
    allow: true,
  },
  {
    kind: "withdrawAdmission",
    tx,
    digest: hash,
    sponsor: runner(1),
    version: id(6),
    to: runner(3),
  },
]

describe("pool key delivery", () => {
  it("accepts a canonical P-256 point and rejects compressed, invalid, aliased or off-curve keys", () => {
    expect(poolDevicePublicKey.safeParse(encode(point)).success).toBe(true)
    const changed = point.slice()
    changed[64] = changed[64]! ^ 1
    const compressed = point.slice(0, 33)
    compressed[0] = 2
    const unbounded = point.slice()
    unbounded.fill(255, 1, 33)
    for (const invalid of [
      encode(changed),
      encode(compressed),
      encode(unbounded),
      encode(point) + "=",
      encode(point).slice(0, -1) + "B",
      "!".repeat(87),
      "",
    ])
      expect(poolDevicePublicKey.safeParse(invalid).success).toBe(false)
  })

  it("preserves both legacy callers and requires the safe exact pool input form", () => {
    for (const device of [{ app: id(2) }, revoke.device])
      expect(
        linkDeviceInput.safeParse({ device, revoke: false, asked: true, origin }).success,
      ).toBe(true)
    expect(poolDeviceInput.safeParse(revoke).success).toBe(true)
    expect(linkDeviceInput.safeParse(revoke).success).toBe(true)
    const enrol = { ...revoke, key: { ...revoke.key, kind: "enrol" } }
    expect(poolDeviceKey.safeParse(enrol.key).success).toBe(true)
    expect(poolDeviceRevoke.safeParse(enrol).success).toBe(false)
    for (const invalid of [
      { ...revoke, revoke: false },
      { ...revoke, asked: true },
      { ...revoke, origin },
      { ...revoke, device: { app: id(2) } },
      { ...revoke, key: { ...revoke.key, kind: "other" } },
      { ...revoke, key: { ...revoke.key, pairedBy: "unknown" } },
      { ...revoke, key: { ...revoke.key, publicKey: encode(point), secret: "private" } },
    ])
      expect(linkDeviceInput.safeParse(invalid).success).toBe(false)
  })

  it("never turns a key receipt into a bearer credential or ticket", () => {
    expect(linkedCredential.safeParse({ credential: "legacy", expiresAt: 123 }).success).toBe(true)
    for (const keyResult of ["enrolled", "revoked", "full", "wrong-pool", "conflict"])
      expect(linkedCredential.safeParse({ credential: null, keyResult }).success).toBe(true)
    expect(
      linkedCredential.safeParse({ credential: "ticket", keyResult: "enrolled" }).success,
    ).toBe(false)
    expect(
      linkedCredential.safeParse({ credential: null, expiresAt: 123, keyResult: "enrolled" })
        .success,
    ).toBe(false)
    expect(readerOf(linkedCredential)!({ credential: null, keyResult: "future-ack" })).toEqual({
      credential: null,
      keyResult: "conflict",
    })
  })
})

describe("revision 52 recovery calls", () => {
  it("requires an explicit complete participant set before processing every recovery candidate", () => {
    const legacy = {
      kind: "candidate",
      tx,
      coordinator: runner(1),
      to: runner(2),
      head: { slot, born: 10, founder: runner(1) },
      version: id(6),
    }
    expect(linkTunnelInput.safeParse(legacy).success).toBe(true)
    expect(isPoolCandidate(legacy)).toBe(false)
    const candidate = { ...legacy, participants: [runner(1), runner(2)] }
    expect(isPoolCandidate(candidate)).toBe(true)
    expect(poolCandidate.safeParse(candidate).success).toBe(true)
    for (const participants of [
      undefined,
      null,
      [],
      [runner(1)],
      [runner(2)],
      [runner(2), runner(1)],
      [runner(1), runner(1), runner(2)],
      [runner(1), "unknown"],
      Array.from({ length: 66 }, (_, index) => runner(index + 1)),
    ])
      expect(isPoolCandidate({ ...candidate, participants })).toBe(false)
    for (const invalid of [
      null,
      {},
      { ...candidate, tx: "unknown" },
      { ...candidate, version: "unknown" },
      { ...candidate, extra: true },
      { ...candidate, head: { ...candidate.head, secret: "private" } },
    ])
      expect(isPoolCandidate(invalid)).toBe(false)
  })

  it("gates each new tag at 52 while revision 50 readers and calls remain available", async () => {
    expect(poolRecoverySince).toBe(52)
    for (const call of recovery) {
      expect(linkTunnelInput.safeParse(call), call.kind).toMatchObject({ success: true })
      expect(linkTunnelInput.safeParse({ ...call, unexpected: true }).success).toBe(false)
      expect(servesValue(contract, ["link", "tunnel"], "", call.kind, 51)).toBe(false)
      expect(servesValue(contract, ["link", "tunnel"], "", call.kind, 52)).toBe(true)
    }
    expect(servesValue(contract, ["link", "tunnel"], "", "offer", 50)).toBe(true)
    expect(
      linkTunnelInput.safeParse({ kind: "offer", tx, roster: {}, surrender: true }).success,
    ).toBe(false)
    const guarded = gated(
      { link: { tunnel: async (_input: LinkTunnelInput) => ({ result: "kept" }) } },
      { link: { tunnel: contract.link.tunnel } },
      51,
    )
    await expect(guarded.link.tunnel(recovery[0]!)).rejects.toMatchObject({ code: "UNSUPPORTED" })
  })

  it("bounds immutable handoff pages, sorted exact revokes and empty batches", () => {
    const page = recovery.find((call) => call.kind === "handoff")!
    expect(linkTunnelInput.safeParse({ ...page, count: 0, index: 0, items: [] }).success).toBe(true)
    const later = { ...revoke, device: { ...revoke.device, id: id(3) } }
    expect(linkTunnelInput.safeParse({ ...page, count: 2, items: [revoke, later] }).success).toBe(
      true,
    )
    for (const invalid of [
      { ...page, count: 0 },
      { ...page, count: 2, items: [] },
      { ...page, index: 1 },
      { ...page, index: -1 },
      { ...page, count: Number.MAX_SAFE_INTEGER + 1 },
      { ...page, count: 2, items: [later, revoke] },
      { ...page, count: 2, items: [revoke, revoke] },
      { ...page, items: [{ ...revoke, key: { ...revoke.key, slot: "b".repeat(26) } }] },
      { ...page, items: [{ ...revoke, key: { ...revoke.key, kind: "enrol" } }] },
      { ...page, count: 65, items: Array.from({ length: 65 }, () => ({ ...revoke })) },
    ])
      expect(linkTunnelInput.safeParse(invalid).success).toBe(false)
  })

  it("keeps handoff receipts separate from vote identities and checks prepared evidence", () => {
    expect(poolHandoffReceipt.safeParse(receipt).success).toBe(true)
    expect(linkTunnelAnswer.safeParse({ result: "kept", ...receipt }).success).toBe(true)
    expect(linkTunnelAnswer.safeParse({ result: "kept", ...receipt, version: id(6) }).success).toBe(
      false,
    )
    const prepared = { result: "prepared", ...vote, revokes: { count: 1, hash }, handoff: receipt }
    expect(linkTunnelAnswer.safeParse(prepared).success).toBe(true)
    for (const handoff of [
      undefined,
      { ...receipt, tx: id(8) },
      { ...receipt, count: 0 },
      { ...receipt, voter: runner(3) },
    ])
      expect(linkTunnelAnswer.safeParse({ ...prepared, handoff }).success).toBe(false)
    expect(
      linkTunnelAnswer.safeParse({ ...prepared, revokes: { count: 0, hash }, handoff: null })
        .success,
    ).toBe(true)
    expect(
      linkTunnelAnswer.safeParse({ result: "committed", ...vote, revokes: { count: 1, hash } })
        .success,
    ).toBe(true)
  })

  it("uses one strict contender identity and requires definitive unknown to name its record", () => {
    const held = { tx: id(7), coordinator: runner(3) }
    expect(
      linkTunnelInput.safeParse({
        kind: "status",
        ...vote,
        to: runner(2),
        by: undefined,
        version: undefined,
        contender: held,
      }).success,
    ).toBe(false)
    const status = { kind: "status", tx, coordinator: runner(1), to: runner(2), digest: hash }
    expect(linkTunnelInput.safeParse({ ...status, contender: held }).success).toBe(true)
    expect(linkTunnelAnswer.safeParse({ result: "conflict", held }).success).toBe(true)
    for (const invalid of [{ tx: id(7) }, { ...held, secret: "private" }]) {
      expect(linkTunnelInput.safeParse({ ...status, contender: invalid }).success).toBe(false)
      expect(linkTunnelAnswer.safeParse({ result: "conflict", held: invalid }).success).toBe(false)
    }
    expect(linkTunnelAnswer.safeParse({ result: "kept", held }).success).toBe(false)
    expect(linkTunnelAnswer.safeParse({ result: "unknown", ...vote, version: null }).success).toBe(
      true,
    )
    expect(linkTunnelAnswer.safeParse({ result: "unknown" }).success).toBe(false)
  })
})

describe("pool admission and cut previews", () => {
  it("carries only the exact frozen public admission display on the proposed edge", () => {
    expect(poolAdmissionRequest.safeParse(request).success).toBe(true)
    for (const invalid of [
      { ...request, roster: [ref(2), ref(1)] },
      { ...request, roster: [ref(1), ref(1)] },
      { ...request, roster: [ref(1)] },
      { ...request, roster: [ref(1), ref(3)] },
      { ...request, sponsor: runner(3) },
      { ...request, hostKey: host },
      { ...request, phones: 0 },
      { ...request, seed: hash },
    ])
      expect(poolAdmissionRequest.safeParse(invalid).success).toBe(false)
    for (const kind of ["preview", "admission"]) {
      const call = recovery.find((value) => value.kind === kind)!
      expect(
        linkTunnelInput.safeParse({ ...call, request: { ...request, drops: [] } }).success,
      ).toBe(false)
    }
  })

  it("exposes bounded plans and keeps confirmation, Forget and joining owner-only", () => {
    expect(poolRemovePlan.safeParse({ tx, cut: [], away: [ref(2)] }).success).toBe(true)
    expect(
      poolForgetPlan.safeParse({ tx, keep: [ref(1)], away: [ref(2)], excluded: [] }).success,
    ).toBe(true)
    expect(poolJoinPlan.safeParse({ tx, slot, roster: [ref(1)], phones: 64 }).success).toBe(true)
    expect(poolJoinPlan.safeParse({ tx, slot, roster: [ref(1)], phones: 65 }).success).toBe(false)
    expect(poolForgetPlan.safeParse({ tx, keep: [], away: [], excluded: [] }).success).toBe(false)
    for (const procedure of [
      contract.machines.removePlan,
      contract.machines.removePool,
      contract.machines.admissions,
      contract.machines.approve,
    ])
      expect(procedure["~orpc"].meta).toEqual({ since: 52 })
    for (const procedure of [
      contract.machines.joinPlan,
      contract.machines.joinPool,
      contract.tunnel.forgetPlan,
      contract.tunnel.forgetPool,
    ])
      expect(procedure["~orpc"].meta).toEqual({ since: 52, scope: "owner" })
    expect(linkDropInput.safeParse(undefined).success).toBe(true)
    expect(
      linkDropInput.safeParse({ scope: "member", edge: id(4), slot, member: id(5) }).success,
    ).toBe(true)
    expect(
      linkDropInput.safeParse({ scope: "all", edge: id(4), slot, member: id(5) }).success,
    ).toBe(false)
  })

  it("adds pool and recovery status without extending a released reason enum", () => {
    const listed = {
      id: runner(2),
      name: "server",
      word: "server",
      url: null,
      state: "connected",
      since: 1,
    }
    expect(machine.safeParse({ ...listed, pool: "pending", blocking: ref(3) }).success).toBe(true)
    expect(readerOf(machine)!({ ...listed, pool: "future-state" })).toEqual({
      ...listed,
      pool: "pending",
    })
    const status = {
      enabled: false,
      slot,
      origin,
      relay: origin,
      mode: "owner",
      connected: false,
      relayState: "ok",
      binding: null,
      phones: 0,
      reason: "secret",
      recovery: "change-secret",
      removal: { tx, pending: [ref(2)], cut: [] },
    }
    const schema = contract.tunnel.status["~orpc"].outputSchema!
    expect(schema.safeParse(status).success).toBe(true)
    expect(schema.safeParse({ ...status, reason: "change-secret" }).success).toBe(false)
    expect(
      answerReaders.reader(["tunnel", "watch"])!({ ...status, recovery: "future-recovery" }),
    ).toEqual({ ...status, recovery: newer })
    expect(runnerSettings.shape.fromAnywhere.safeParse(true).success).toBe(true)
    expect(personSettingsStamps.safeParse({ fromAnywhere: 123 }).success).toBe(true)
    expect(personSettings as readonly string[]).not.toContain("fromAnywhere")
  })
})
