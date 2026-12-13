import { describe, expect, it } from "vitest"

import { contract, errors } from "./contract.js"
import { newer, readerOf } from "./open.js"
import { answerReaders } from "./readers.js"
import {
  tunnelInviteRefusals,
  tunnelInviteSince,
  tunnelStatus,
  tunnelUnavailable,
} from "./tunnel.js"

const issuer = { id: "00000000-0000-4000-8000-000000000001", name: "server" }
const status = {
  enabled: true,
  slot: "a".repeat(26),
  origin: "https://slot.example",
  relay: "https://relay.example",
  mode: "owner",
  connected: false,
  relayState: "ok",
  binding: null,
  phones: 0,
}

describe("tunnel pairing refusals", () => {
  it("declares a typed 409 with a required reason and confirmed issuer or null", () => {
    expect(tunnelInviteSince).toBe(51)
    expect(errors.TUNNEL_UNAVAILABLE).toEqual({ status: 409, data: tunnelUnavailable })
    expect(contract.tunnel.invite["~orpc"].errorMap.TUNNEL_UNAVAILABLE).toEqual(
      errors.TUNNEL_UNAVAILABLE,
    )
    expect(contract.tunnel.invite["~orpc"].meta).toMatchObject({ since: 46, scope: "owner" })
    for (const reason of tunnelInviteRefusals)
      for (const ready of [issuer, null])
        expect(tunnelUnavailable.safeParse({ reason, issuer: ready }).success).toBe(true)
    for (const invalid of [
      {},
      { reason: "not-admitted" },
      { issuer },
      { reason: "not-admitted", issuer: { ...issuer, id: "not-a-runner" } },
      { reason: "not-admitted", issuer: { ...issuer, name: "" } },
      { reason: "not-admitted", issuer: null, code: "ABCD-EFGH" },
      { reason: "not-admitted", issuer: null, secret: "not-public" },
    ])
      expect(tunnelUnavailable.safeParse(invalid).success).toBe(false)
  })

  it("reads future refusal reasons as unavailable without naming a different issuer", () => {
    const read = readerOf(tunnelUnavailable)!
    expect(read({ reason: "future-refusal", issuer })).toEqual({ reason: "unavailable", issuer })
    expect(read({ reason: "not-admitted", issuer: null })).toEqual({
      reason: "not-admitted",
      issuer: null,
    })
    expect(tunnelUnavailable.safeParse({ reason: "future-refusal", issuer: null }).success).toBe(
      false,
    )
  })
})

describe("the discovered tunnel relay protocol", () => {
  it("keeps statuses from older runners valid and distinguishes a full host slot", () => {
    expect(tunnelStatus.safeParse(status).success).toBe(true)
    expect(tunnelStatus.safeParse({ ...status, relayVersion: "v1" }).success).toBe(true)
    expect(tunnelStatus.safeParse({ ...status, relayVersion: "v2" }).success).toBe(false)
    for (const reason of ["update-relay", "full"])
      expect(tunnelStatus.safeParse({ ...status, reason }).success).toBe(true)
    expect(
      tunnelStatus.safeParse({ ...status, reason: "full", capacity: "slot-full" }).success,
    ).toBe(true)
    expect(tunnelStatus.safeParse({ ...status, reason: "slot-full" }).success).toBe(false)
    expect(tunnelStatus.safeParse({ ...status, relayVersion: null }).success).toBe(false)
  })

  it("keeps unknown protocols unavailable on both status and watch readers", () => {
    for (const path of [
      ["tunnel", "status"],
      ["tunnel", "watch"],
    ]) {
      const read = answerReaders.reader(path)!
      expect(read({ ...status, relayVersion: "v2" })).toEqual({ ...status, relayVersion: newer })
      expect(read({ ...status, relayVersion: "v1" })).toEqual({ ...status, relayVersion: "v1" })
      expect(read(status)).toEqual(status)
      expect(read({ ...status, reason: "future-status" })).toEqual({ ...status, reason: "refused" })
      expect(read({ ...status, reason: "full", capacity: "slot-full" })).toEqual({
        ...status,
        reason: "full",
        capacity: "slot-full",
      })
      expect(read({ ...status, capacity: "future-capacity" })).toEqual({
        ...status,
        capacity: newer,
      })
    }
  })
})
