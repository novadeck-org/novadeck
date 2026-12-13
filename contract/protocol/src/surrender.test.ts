import { gated, servesValue } from "@novadeck/wire/client"
import { describe, expect, it } from "vitest"

import {
  compatibility,
  contract,
  linkTunnelInput,
  poolSurrenderSince,
  type LinkTunnelSurrender,
} from "./index.js"

const tx = "A".repeat(22)
const hash = "A".repeat(43)
const runner = "00000000-0000-4000-8000-000000000001"
const peer = "00000000-0000-4000-8000-000000000002"
// The X25519 base point, encoded as 32 little-endian bytes.
const hostKey = "CQ" + "A".repeat(41)
const offer = {
  kind: "offer" as const,
  tx,
  roster: {
    head: { slot: "a".repeat(26), founder: runner, born: 1 },
    version: tx,
    members: [{ runnerId: runner, member: tx, hostKey, name: "laptop", revision: 52 }],
    edges: [],
    drops: 0,
    dropHash: hash,
  },
}
const request = {
  kind: "joinRequest" as const,
  edge: tx,
  issuer: runner,
  redeemer: peer,
  joining: { id: peer, name: "server" },
  member: tx,
  hostKey,
  version: tx,
  before: hash,
}
const surrender: LinkTunnelSurrender = { kind: "surrender", tx, digest: hash, edge: tx, member: tx }
const prepare = {
  kind: "prepare" as const,
  tx,
  digest: hash,
  coordinator: runner,
  to: peer,
  proposal: {
    action: "join",
    target: null,
    before: [hash],
    after: [hash],
    participants: [runner, peer],
    join: { edge: tx, issuer: runner, redeemer: peer, joining: peer, destination: "a".repeat(26) },
  },
}

describe("revision 53 surrender agreement", () => {
  it("exports the additive revision without moving either compatibility floor", () => {
    expect(poolSurrenderSince).toBe(53)
    expect(compatibility.revision).toBeGreaterThanOrEqual(53)
    expect(compatibility).toMatchObject({ oldestClient: 11, oldestRunner: 12 })
    expect(servesValue(contract, ["link", "tunnel"], "", "surrender", 52)).toBe(false)
    expect(servesValue(contract, ["link", "tunnel"], "", "surrender", 53)).toBe(true)
  })

  it("keeps old offers, join requests and prepares while accepting only literal true announcements", () => {
    for (const input of [offer, request, prepare]) {
      expect(linkTunnelInput.safeParse(input).success).toBe(true)
      expect(linkTunnelInput.safeParse({ ...input, surrender: true }).success).toBe(true)
      for (const invalid of [false, null, "true", 53])
        expect(linkTunnelInput.safeParse({ ...input, surrender: invalid }).success).toBe(false)
    }
  })

  it("requests the exact confirmed preview without carrying losing roster or private data", () => {
    expect(linkTunnelInput.parse(surrender)).toEqual(surrender)
    for (const field of ["tx", "digest", "edge", "member"])
      expect(linkTunnelInput.safeParse({ ...surrender, [field]: undefined }).success).toBe(false)
    for (const field of ["roster", "drops", "secret", "seed", "hostKey", "allow"])
      expect(linkTunnelInput.safeParse({ ...surrender, [field]: "private" }).success).toBe(false)
  })

  it("blocks the new tag at 52 while preserving ordinary revision-52 admission", async () => {
    const sent: unknown[] = []
    const client = {
      link: {
        tunnel: async (input: unknown) => {
          sent.push(input)
          return { result: "kept" }
        },
      },
    }
    const old = gated(client, contract, 52)
    await expect(old.link.tunnel(surrender)).rejects.toMatchObject({ code: "UNSUPPORTED" })
    expect(sent).toEqual([])
    await old.link.tunnel(request)
    await gated(client, contract, 53).link.tunnel(surrender)
    expect(sent).toEqual([request, surrender])
  })
})
