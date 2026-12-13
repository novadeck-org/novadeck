import { serves } from "@novadeck/wire/client"
import { describe, expect, it } from "vitest"

import { compatibility, contract, maxPoolViewBytes, poolView, type PoolView } from "./index.js"
import { readerOf } from "./open.js"

const token = (n: number) => `${n.toString(16).padStart(21, "0")}A`
const ref = (n: number, name = "computer") => ({
  id: `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`,
  name,
})
const slot = "a".repeat(26)
const version = token(1)
const empty = (): PoolView => ({
  self: ref(1),
  slot: null,
  version: null,
  members: [],
  requests: [],
  admissions: [],
  change: null,
  lastChange: null,
  recent: [],
})
const largest = (name: string): PoolView => {
  const roster = Array.from({ length: 65 }, (_, i) => ref(i + 1, name))
  const change = {
    tx: token(1),
    action: "split" as const,
    coordinator: roster[0]!,
    target: roster[1]!,
    phase: "delivering" as const,
    pending: roster,
    cut: roster,
    outcome: "committed" as const,
  }
  return {
    self: roster[0]!,
    slot,
    version,
    members: roster.map((runner, i) => ({
      runner,
      direct: i > 0,
      pool: "pending",
      blocking: roster[0]!,
    })),
    requests: roster.slice(1).map((peer) => ({ peer, tx: null, phase: "requested" })),
    admissions: roster.slice(1).map((joining, i) => ({
      tx: token(i + 1),
      digest: "A".repeat(43),
      sponsor: roster[0]!,
      joining,
      slot,
      version,
      phase: "waiting",
    })),
    change,
    lastChange: { ...change, phase: "finished" },
    recent: Array.from({ length: 96 }, (_, i) => ({
      tx: token(i < 64 ? i + 1 : 160 - i),
      action: "remove",
      phase: i < 64 ? "delivering" : "finished",
      outcome: "committed",
    })),
  }
}

describe("authoritative pool snapshots", () => {
  it("exports both procedures at revision 53 without changing the compatibility window", () => {
    expect(compatibility.revision).toBeGreaterThanOrEqual(53)
    expect(compatibility).toMatchObject({ oldestClient: 11, oldestRunner: 12 })
    for (const method of ["linkPlan", "confirmLink"]) {
      expect(serves(contract, ["machines", method], 53)).toBe(false)
      expect(serves(contract, ["machines", method], 54)).toBe(true)
    }
    for (const method of ["pool", "watchPool"]) {
      expect(serves(contract, ["machines", method], 52)).toBe(false)
      expect(serves(contract, ["machines", method], 53)).toBe(true)
    }
  })

  it("represents an unconfigured runner without creating a roster or version", () => {
    expect(poolView.parse(empty())).toEqual(empty())
    expect(poolView.safeParse({ ...empty(), slot }).success).toBe(false)
    expect(
      poolView.safeParse({
        ...empty(),
        members: [{ runner: ref(1), direct: false, pool: "ready" }],
      }).success,
    ).toBe(false)
    expect(poolView.safeParse({ ...empty(), slot, version }).success).toBe(false)
  })

  it("fits maximum roster, requests, current changes and recent outcomes with multibyte names", () => {
    const view = largest("\u0800".repeat(64))
    view.confirmations = Array.from({ length: 64 }, (_, i) => ({
      peer: ref(i + 2).id,
      joining: ref(i + 2).id,
      tx: token(i + 1),
      phones: 64,
    }))
    for (const row of view.members.slice(2)) row.through = ref(2).id
    expect(poolView.safeParse(view).success).toBe(true)
    const bytes = new TextEncoder().encode(JSON.stringify(view)).length
    expect(bytes).toBeLessThanOrEqual(maxPoolViewBytes)
    expect(bytes).toBeGreaterThan(JSON.stringify(view).length)
    expect(view.members).toHaveLength(65)
    expect(view.requests).toHaveLength(64)
    expect(view.admissions).toHaveLength(64)
    expect(view.recent).toHaveLength(96)
    expect(view.recent.filter((item) => item.phase === "finished")).toHaveLength(32)
    expect(
      poolView.safeParse({
        ...view,
        members: [...view.members, { ...view.members[0]!, runner: ref(66) }],
      }).success,
    ).toBe(false)
    expect(
      poolView.safeParse({
        ...view,
        requests: [...view.requests, { ...view.requests[0]!, peer: ref(66) }],
      }).success,
    ).toBe(false)
    expect(
      poolView.safeParse({
        ...view,
        admissions: [...view.admissions, { ...view.admissions[0]!, tx: token(65) }],
      }).success,
    ).toBe(false)
  })

  it("requires distinct recent transactions within the active and finished limits, preserving completion order", () => {
    const view = largest("computer")
    const recent = view.recent
    expect(poolView.parse(view).recent).toEqual(recent)
    expect(recent.slice(64).map((item) => item.tx)).toEqual(
      Array.from({ length: 32 }, (_, i) => token(96 - i)),
    )
    const { recent: _recent, ...missing } = view
    expect(poolView.safeParse(missing).success).toBe(false)
    expect(poolView.safeParse({ ...view, recent: null }).success).toBe(false)
    expect(
      poolView.safeParse({ ...view, recent: [...recent, { ...recent[0]!, tx: token(97) }] })
        .success,
    ).toBe(false)
    expect(poolView.safeParse({ ...view, recent: [recent[0], recent[0]] }).success).toBe(false)
    expect(
      poolView.safeParse({
        ...view,
        recent: recent.slice(0, 65).map((item) => ({ ...item, phase: "delivering" })),
      }).success,
    ).toBe(false)
    expect(
      poolView.safeParse({
        ...view,
        recent: recent.slice(0, 33).map((item) => ({ ...item, phase: "finished" })),
      }).success,
    ).toBe(false)
    expect(
      poolView.safeParse({ ...view, recent: [{ ...recent[0]!, pending: [ref(1)] }] }).success,
    ).toBe(false)
  })

  it("bounds encoded JSON bytes including six-byte escaped name characters", () => {
    const view = largest("\u0000".repeat(64))
    expect(new TextEncoder().encode(JSON.stringify(view)).length).toBeGreaterThan(maxPoolViewBytes)
    expect(poolView.safeParse(view).success).toBe(false)
  })

  it("rejects duplicate or unsorted identity and transaction arrays", () => {
    const view = largest("computer")
    for (const key of ["members", "requests", "admissions"] as const) {
      expect(poolView.safeParse({ ...view, [key]: view[key].toReversed() }).success).toBe(false)
      expect(poolView.safeParse({ ...view, [key]: [view[key][0], view[key][0]] }).success).toBe(
        false,
      )
    }
    for (const key of ["pending", "cut"] as const) {
      expect(
        poolView.safeParse({ ...view, change: { ...view.change!, [key]: [ref(2), ref(1)] } })
          .success,
      ).toBe(false)
      expect(
        poolView.safeParse({
          ...view,
          lastChange: { ...view.lastChange!, [key]: [ref(1), ref(1)] },
        }).success,
      ).toBe(false)
    }
    expect(poolView.safeParse({ ...view, members: view.members.slice(1) }).success).toBe(false)
    expect(
      poolView.safeParse({
        ...view,
        members: view.members.map((member) => ({ ...member, direct: true })),
      }).success,
    ).toBe(false)
  })

  it("reads future states cautiously without dropping the pending change or its identities", () => {
    const view = largest("computer")
    const future = {
      ...view,
      members: [{ ...view.members[0]!, pool: "future" }],
      requests: [{ ...view.requests[0]!, phase: "future" }],
      admissions: [{ ...view.admissions[0]!, phase: "future" }],
      change: { ...view.change!, action: "future", phase: "future", outcome: "future" },
      lastChange: { ...view.lastChange!, action: "future", phase: "future", outcome: "future" },
      recent: [{ ...view.recent[0]!, action: "future", phase: "future", outcome: "future" }],
    }
    const read = readerOf(poolView)!(future) as PoolView
    expect(read.members[0]!.pool).toBe("pending")
    expect(read.requests[0]!.phase).toBe("newer")
    expect(read.admissions[0]!.phase).toBe("newer")
    expect(read.recent).toEqual([
      { tx: token(1), action: "newer", phase: "newer", outcome: "newer" },
    ])
    for (const change of [read.change, read.lastChange]) {
      expect(change).toMatchObject({
        tx: token(1),
        action: "newer",
        phase: "newer",
        outcome: "newer",
      })
      expect(change!.pending).toHaveLength(65)
    }
  })

  it("has no key, secret, credential, device or copied admission roster field", () => {
    const view = largest("computer")
    for (const key of ["hostKey", "seed", "secret", "credential", "devices", "code", "handoff"])
      expect(poolView.safeParse({ ...view, [key]: "private" }).success).toBe(false)
    expect(
      poolView.safeParse({ ...view, admissions: [{ ...view.admissions[0]!, roster: [ref(1)] }] })
        .success,
    ).toBe(false)
  })
})
