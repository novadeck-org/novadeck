import type { LinkTunnelPayload, PoolRoster } from "@novadeck/protocol"

import { describe, expect, it } from "../test.js"
import {
  digest,
  dropHash,
  isSurrender,
  joinPool,
  proposalDigest,
  snapshotOf,
  type PoolPlan,
  type PoolSnapshot,
} from "./graph.js"
import { transition } from "./transition.js"

const id = (n: number) => {
  const bytes = Buffer.alloc(16)
  bytes.writeUInt32BE(n, 12)
  return bytes.toString("base64url")
}
const runner = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`
const key = (n: number) => {
  const bytes = Buffer.alloc(32)
  bytes.writeUInt32LE(n, 0)
  return bytes.toString("base64url")
}
const snapshot = (n: number, configured = true): PoolSnapshot =>
  snapshotOf({
    head: configured
      ? { slot: (n === 1 ? "a" : "b").repeat(26), founder: runner(n), born: n }
      : null,
    version: id(n),
    members: [
      {
        runnerId: runner(n),
        member: id(n),
        name: `machine-${n}`,
        revision: 52,
        hostKey: key(n + 10),
      },
    ],
    edges: [],
    drops: 0,
    dropHash: dropHash([]),
  })
const joiningPlan = (configured = true) =>
  joinPool({
    destination: snapshot(1),
    joining: snapshot(2, configured),
    edge: { a: runner(1), b: runner(2), edge: id(10) },
    issuer: runner(1),
    redeemer: runner(2),
    candidate: { ...snapshot(2).roster.members[0]!, member: id(100), hostKey: key(100) },
    version: id(3),
  })
const prepare = (plan: PoolPlan): LinkTunnelPayload<"prepare"> => ({
  kind: "prepare",
  tx: id(20),
  coordinator: runner(1),
  to: runner(2),
  proposal: plan.proposal,
  digest: proposalDigest(id(20), runner(1), plan.proposal),
  ...(isSurrender(plan) && { surrender: true }),
})
const lookup = (plan: PoolPlan) => (hash: string) =>
  [...plan.before, ...plan.after].find((item) => item.hash === hash)

describe("surrender transition reconstruction", () => {
  it("recomputes the same decision from either immutable input, including a revision-52 roster", () => {
    const expected = joiningPlan()
    for (const current of expected.before)
      expect(transition(prepare(expected), current, lookup(expected))).toEqual(expected)
  })

  it("requires the surrender envelope exactly for a configured joining input", () => {
    const expected = joiningPlan()
    const { surrender: _surrender, ...missing } = prepare(expected)
    expect(() => transition(missing, expected.before[0]!, lookup(expected))).toThrow()
    const ordinary = joiningPlan(false)
    expect(transition(prepare(ordinary), ordinary.before[0]!, lookup(ordinary))).toEqual(ordinary)
    expect(() =>
      transition({ ...prepare(ordinary), surrender: true }, ordinary.before[0]!, lookup(ordinary)),
    ).toThrow()
  })

  it("rejects a freshly digested reversal of the original invite direction", () => {
    const expected = joiningPlan()
    const proposal = {
      ...expected.proposal,
      join: { ...expected.proposal.join!, issuer: runner(2), redeemer: runner(1) },
    }
    expect(() =>
      transition(
        { ...prepare(expected), proposal, digest: proposalDigest(id(20), runner(1), proposal) },
        expected.before[0]!,
        lookup(expected),
      ),
    ).toThrow()
  })

  it("rejects output tampering even when the changed output and proposal hashes are recomputed", () => {
    const expected = joiningPlan()
    const current = expected.after[0]!
    const forged: PoolRoster = {
      ...current.roster,
      members: current.roster.members.map((member) =>
        member.runnerId === runner(2) ? { ...member, member: id(2), hostKey: key(12) } : member,
      ),
    }
    const output = snapshotOf(forged)
    const proposal = { ...expected.proposal, after: [output.hash] }
    const fake = { ...expected, after: [output], proposal }
    expect(() => transition(prepare(fake), expected.before[0]!, lookup(fake))).toThrow()
    const bad = { ...expected.before[0]!, hash: digest("wrong") }
    expect(() => transition(prepare(expected), bad, lookup(expected))).toThrow()
  })
})
