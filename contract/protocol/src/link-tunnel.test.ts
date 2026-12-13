import { describe, expect, it } from "vitest"

import { contract } from "./contract.js"
import {
  linkTunnelAnswer,
  linkTunnelInput,
  maxLinkTunnelBytes,
  poolHash,
  poolHostKey,
  poolId,
  poolProposal,
  poolRoster,
  poolRunnerId,
  poolSlot,
  type LinkTunnelInput,
  type PoolRoster,
} from "./link-tunnel.js"
import { pairedLink } from "./machines.js"
import { readerOf, sinceMark } from "./open.js"
import { maxStamp } from "./preferences.js"

const encode = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "")
const id = (value: number) => {
  const bytes = new Uint8Array(16)
  new DataView(bytes.buffer).setUint32(12, value)
  return encode(bytes)
}
const key = (value: bigint) => {
  const bytes = new Uint8Array(32)
  for (let index = 0; index < bytes.length; index++) {
    bytes[index] = Number(value & 255n)
    value >>= 8n
  }
  return encode(bytes)
}
const runner = (value: number) => `00000000-0000-4000-8000-${value.toString().padStart(12, "0")}`
const tx = id(1)
const hash = key(8n)
const slot = "a".repeat(26)
const head = { slot, born: 1, founder: runner(1) }
const roster: PoolRoster = {
  head,
  version: id(2),
  members: [
    { runnerId: runner(1), member: id(3), name: "laptop", revision: 50, hostKey: key(9n) },
    { runnerId: runner(2), member: id(4), name: "server", revision: null, hostKey: null },
  ],
  edges: [[0, 1, id(5)]],
  drops: 0,
  dropHash: hash,
}
const proposal = {
  action: "edge" as const,
  target: null,
  before: [hash],
  after: [hash],
  participants: [runner(1), runner(2)],
}
const change = { tx, coordinator: runner(1), to: runner(2), digest: hash }

const calls: LinkTunnelInput[] = [
  { kind: "offer", tx, roster },
  { kind: "candidate", tx, coordinator: runner(1), to: runner(2), head, version: id(2) },
  { kind: "snapshot", tx, hash, roster },
  { kind: "drop", tx, hash, slot, member: id(4), runnerId: runner(2), hostKey: null },
  { kind: "prepare", ...change, proposal },
  { kind: "commit", ...change },
  { kind: "abort", ...change },
  { kind: "status", ...change },
  { kind: "barrier", tx, phase: "dropped", by: runner(1) },
  { kind: "switch", tx, slot, version: id(2), enabled: false, enabledAt: maxStamp },
  {
    kind: "state",
    tx,
    head,
    version: id(2),
    seed: key(7n),
    enabled: false,
    enabledAt: 0,
    relay: "https://relay.example/base",
    secret: null,
    relayAt: maxStamp,
    origin: null,
    epoch: null,
    nextEpoch: null,
    retired: null,
  },
  {
    kind: "host",
    tx,
    slot,
    version: id(2),
    runnerId: runner(1),
    member: id(3),
    hostKey: key(9n),
    hosting: "pending",
  },
  { kind: "check", tx, slot, runnerId: runner(1) },
]

describe("verified link transport evidence", () => {
  it("keeps old pairings and greetings valid, with the claim supplied only by the dialler", () => {
    const ref = { id: runner(1), name: "laptop" }
    for (const procedure of [contract.link.pair, contract.link.hello]) {
      const schema = procedure["~orpc"].inputSchema!
      expect(schema.safeParse({ runner: ref }).success).toBe(true)
      for (const verifiedWss of [true, false])
        expect(schema.safeParse({ runner: ref, verifiedWss }).success).toBe(true)
      expect(schema.safeParse({ runner: ref, verifiedWss: "true" }).success).toBe(false)
    }
    const paired = { runner: ref, credential: "dummy" }
    expect(pairedLink.safeParse(paired).success).toBe(true)
    expect(pairedLink.safeParse({ ...paired, securePair: true }).success).toBe(true)
    expect(pairedLink.safeParse({ ...paired, securePair: false }).success).toBe(false)
  })
})

describe("pool identities", () => {
  it("accepts only canonical unpadded bytes, lowercase UUIDs and lowercase base32 slots", () => {
    expect(poolId.safeParse(tx).success).toBe(true)
    expect(poolHash.safeParse(hash).success).toBe(true)
    for (const invalid of [tx + "=", tx.slice(0, -1) + "B", "x".repeat(22), "!".repeat(22)])
      expect(poolId.safeParse(invalid).success).toBe(false)
    for (const invalid of [hash + "=", hash.slice(0, -1) + "B", "!".repeat(43)])
      expect(poolHash.safeParse(invalid).success).toBe(false)
    expect(poolRunnerId.safeParse("abcdef01-0000-4000-8000-000000000001").success).toBe(true)
    expect(poolRunnerId.safeParse("ABCDEF01-0000-4000-8000-000000000001").success).toBe(false)
    for (const invalid of ["A".repeat(26), "1".repeat(26), "a".repeat(27)])
      expect(poolSlot.safeParse(invalid).success).toBe(false)
  })

  it("rejects every low-order host coordinate and noncanonical aliases without throwing", () => {
    const prime = (1n << 255n) - 19n
    expect(poolHostKey.safeParse(key(9n)).success).toBe(true)
    for (const value of [
      0n,
      1n,
      prime - 1n,
      325606250916557431795983626356110631294008115727848805560023387167927233504n,
      39382357235489614581723060781553021112529911719440698176882885853963445705823n,
      prime,
      prime + 1n,
      1n << 255n,
    ])
      expect(poolHostKey.safeParse(key(value)).success).toBe(false)
    for (const hex of [
      "e0eb7a7c3b41b8ae1656e3faf19fc46ada098deb9c32b1fd866205165f49b800",
      "5f9c95bca3508c24b1d0b1559c83ef5b04445cc4581c8e86d8224eddd09f1157",
    ]) {
      const bytes = Uint8Array.from(hex.match(/../g)!, (pair) => Number.parseInt(pair, 16))
      expect(poolHostKey.safeParse(encode(bytes)).success).toBe(false)
    }
    for (const invalid of ["", "!".repeat(43), "a".repeat(44)])
      expect(poolHostKey.safeParse(invalid).success).toBe(false)
  })
})

describe("revision 50 pool readers", () => {
  it("limits the revision 52 abort route to a public input roster and proposal", () => {
    const route = { proposal, roster }
    expect(linkTunnelInput.safeParse({ kind: "abort", ...change, route }).success).toBe(true)
    expect(
      linkTunnelInput.safeParse({ kind: "abort", ...change, route: { ...route, surrender: true } })
        .success,
    ).toBe(true)
    for (const kind of ["commit", "status"])
      expect(linkTunnelInput.safeParse({ kind, ...change, route }).success).toBe(false)
    for (const invalid of [
      { roster },
      { proposal },
      { ...route, surrender: false },
      { ...route, secret: "unexpected" },
      { ...route, roster: { ...roster, seed: hash } },
    ])
      expect(linkTunnelInput.safeParse({ kind: "abort", ...change, route: invalid }).success).toBe(
        false,
      )
  })
  it("keeps every reader kind strict while announcing surrender at revision 53", () => {
    expect(contract.link.tunnel["~orpc"].meta).toMatchObject({ since: 50, scope: "link" })
    const revisions = linkTunnelInput.meta()?.[sinceMark] as Record<string, number>
    expect(revisions.surrender).toBe(53)
    expect(revisions).toMatchObject({ linkIntent: 54, linkRetry: 54, confirmJoin: 54 })
    expect(Object.values(revisions).filter((revision) => revision < 53)).toEqual(Array(12).fill(52))
    for (const call of calls) {
      expect(linkTunnelInput.safeParse(call), call.kind).toMatchObject({ success: true })
      expect(linkTunnelInput.safeParse({ ...call, unexpected: true }).success).toBe(false)
    }
    for (const kind of ["enrolled", "retire", "handoff", "receipt", "release"])
      expect(linkTunnelInput.safeParse({ kind, tx }).success).toBe(false)
    expect(linkTunnelInput.safeParse({ kind: "offer", tx, roster, surrender: true }).success).toBe(
      true,
    )
  })

  it("bounds and checks a sorted roster, including distinct identities and valid edge indexes", () => {
    const member = roster.members[0]!
    const members = Array.from({ length: 65 }, (_, index) => ({
      ...member,
      runnerId: runner(index + 1),
      member: id(index + 1),
      hostKey: null,
    }))
    const edges: PoolRoster["edges"] = []
    for (let a = 0; a < members.length; a++)
      for (let b = a + 1; b < members.length; b++) edges.push([a, b, id(edges.length + 1)])
    const largest = { ...roster, members, edges, drops: 1024 }
    expect(poolRoster.safeParse(largest).success).toBe(true)
    const encoded = new TextEncoder().encode(JSON.stringify({ kind: "offer", tx, roster: largest }))
    expect(encoded.length).toBeLessThan(maxLinkTunnelBytes)
    for (const invalid of [
      { ...roster, members: [] },
      { ...largest, members: [...members, member] },
      { ...roster, members: roster.members.toReversed() },
      { ...roster, members: [member, { ...roster.members[1]!, member: member.member }] },
      { ...roster, members: [member, { ...roster.members[1]!, hostKey: member.hostKey }] },
      { ...roster, edges: [[0, 0, id(5)]] },
      { ...roster, edges: [[0, 2, id(5)]] },
      { ...roster, edges: [roster.edges[0], roster.edges[0]] },
      { ...largest, edges: [...edges, edges[0]] },
      { ...roster, drops: 1025 },
      { ...roster, members: [{ ...member, revision: 0 }] },
      { ...roster, members: [{ ...member, revision: Number.MAX_SAFE_INTEGER + 1 }] },
    ])
      expect(poolRoster.safeParse(invalid).success).toBe(false)
    expect(poolRoster.safeParse({ ...roster, head: null }).success).toBe(true)
  })

  it("binds join metadata and removal targets to their proposal action", () => {
    const join = {
      edge: id(5),
      issuer: runner(1),
      redeemer: runner(2),
      joining: runner(2),
      destination: slot,
    }
    expect(poolProposal.safeParse({ ...proposal, action: "join", join }).success).toBe(true)
    expect(poolProposal.safeParse({ ...proposal, action: "join" }).success).toBe(false)
    expect(poolProposal.safeParse({ ...proposal, join }).success).toBe(false)
    expect(
      poolProposal.safeParse({ ...proposal, action: "remove", target: runner(2) }).success,
    ).toBe(true)
    expect(
      poolProposal.safeParse({ ...proposal, action: "remove", target: runner(3) }).success,
    ).toBe(false)
    expect(poolProposal.safeParse({ ...proposal, before: [hash, hash] }).success).toBe(false)
    expect(
      poolProposal.safeParse({ ...proposal, participants: [runner(2), runner(1)] }).success,
    ).toBe(false)
    expect(
      poolProposal.safeParse({ ...proposal, action: "split", target: runner(2) }).success,
    ).toBe(false)
  })

  it("bounds stamps and secrets, and carries only verified HTTPS addresses", () => {
    const state = calls.find((call) => call.kind === "state")!
    expect(linkTunnelInput.safeParse({ ...state, secret: "é".repeat(128) }).success).toBe(true)
    for (const invalid of [
      { ...state, relay: null },
      { ...state, relay: "http://relay.example" },
      { ...state, relay: "https://user:pass@relay.example" },
      { ...state, origin: "https://relay.example/" },
      { ...state, origin: "http://relay.example" },
      { ...state, secret: "x".repeat(31) },
      { ...state, secret: "é".repeat(129) },
      { ...state, enabledAt: maxStamp + 1 },
      { ...state, relayAt: -1 },
    ])
      expect(linkTunnelInput.safeParse(invalid).success).toBe(false)
  })

  it("binds both sides of a collision to the competing transaction and coordinator", () => {
    const ref = { tx: id(9), coordinator: runner(2) }
    const status = { kind: "status", ...change, contender: ref }
    const conflict = { result: "conflict", held: ref }
    expect(linkTunnelInput.parse(status)).toEqual(status)
    expect(linkTunnelAnswer.parse(conflict)).toEqual(conflict)
    expect(linkTunnelAnswer.safeParse({ ...conflict, result: "kept" }).success).toBe(false)
    for (const bad of [
      { ...ref, tx: "bad" },
      { ...ref, coordinator: "bad" },
      { ...ref, extra: true },
      { tx: ref.tx },
    ]) {
      expect(linkTunnelInput.safeParse({ ...status, contender: bad }).success).toBe(false)
      expect(linkTunnelAnswer.safeParse({ ...conflict, held: bad }).success).toBe(false)
    }
  })

  it("reads an unknown answer safely and requires complete vote identities", () => {
    const vote = { tx, coordinator: runner(1), digest: hash, by: runner(2), version: id(2) }
    for (const result of ["prepared", "committed", "aborted"]) {
      expect(linkTunnelAnswer.safeParse({ result, ...vote }).success).toBe(true)
      expect(linkTunnelAnswer.safeParse({ result }).success).toBe(false)
      expect(linkTunnelAnswer.safeParse({ result, ...vote, version: null }).success).toBe(false)
    }
    expect(linkTunnelAnswer.safeParse({ result: "unknown", ...vote, version: null }).success).toBe(
      true,
    )
    expect(linkTunnelAnswer.safeParse({ result: "unknown" }).success).toBe(false)
    expect(linkTunnelAnswer.safeParse({ result: "unknown", ...vote }).success).toBe(false)
    expect(linkTunnelAnswer.safeParse({ result: "kept", tx }).success).toBe(false)
    expect(linkTunnelAnswer.safeParse({ result: "kept", seed: key(7n) }).success).toBe(false)
    expect(readerOf(linkTunnelAnswer)!({ result: "future-vote", ...vote })).toEqual({
      result: "conflict",
      ...vote,
    })
  })
})
