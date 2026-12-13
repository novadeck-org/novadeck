import { maxPoolViewBytes, poolView, type PoolView } from "@novadeck/protocol"

import { describe, expect, it } from "../test.js"
import { displayPool } from "./display.js"

const token = (n: number) => n.toString(16).padStart(21, "0") + "A"
const ref = (n: number, name: string) => ({
  id: "00000000-0000-4000-8000-" + n.toString().padStart(12, "0"),
  name,
})

describe("pool display names", () => {
  it("bounds escaped names in every list, including two copies of a terminal event", () => {
    const name = "\u0001\ud800".repeat(32)
    const roster = Array.from({ length: 65 }, (_, i) => ref(i + 1, name))
    const self = roster[0]!
    const slot = "a".repeat(26)
    const version = token(1)
    const change = {
      tx: token(65),
      action: "remove" as const,
      coordinator: self,
      target: roster[1]!,
      phase: "finished" as const,
      pending: roster,
      cut: roster,
      outcome: "committed" as const,
    }
    const raw: PoolView = {
      self,
      slot,
      version,
      members: roster.map((runner) => ({
        runner,
        direct: false,
        pool: "insecure-link",
        blocking: self,
      })),
      requests: roster.slice(1).map((peer) => ({ peer, tx: version, phase: "withdrawn" })),
      admissions: roster.slice(1).map((joining, i) => ({
        tx: token(i + 1),
        digest: "A".repeat(43),
        joining,
        sponsor: self,
        slot,
        version,
        phase: "withdrawn",
      })),
      change,
      lastChange: change,
      recent: Array.from({ length: 96 }, (_, i) => ({
        tx: token(i + 1),
        action: "remove",
        phase: i < 64 ? "delivering" : "finished",
        outcome: "committed",
      })),
    }
    expect(Buffer.byteLength(JSON.stringify(raw))).toBeGreaterThan(maxPoolViewBytes)
    const view = displayPool(raw)
    expect(poolView.parse(view)).toEqual(view)
    expect(Buffer.byteLength(JSON.stringify(view))).toBeLessThanOrEqual(maxPoolViewBytes)
    expect(JSON.stringify(view)).not.toMatch(/\\u0001|\\ud800/u)
    expect(raw.self.name).toBe(name)
    expect(displayPool({ ...raw, self: ref(1, "橋🌿") }).self.name).toBe("橋🌿")
  })
})
