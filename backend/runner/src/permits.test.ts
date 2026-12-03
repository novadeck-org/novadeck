import { contract } from "@novadeck/protocol"
import type { Permission, Principal, ProvenSession } from "@novadeck/wire/server"

import { mintForbidden } from "./devices/devices.js"
import { permits } from "./permits.js"
import { describe, expect, it } from "./test.js"

// Every procedure of the contract, by dotted path, in the contract's order.
const procedures = (node: unknown, path: readonly string[] = []): string[] => {
  if (typeof node !== "object" || node === null) return []
  if ("~orpc" in node) return [path.join(".")]
  return Object.entries(node).flatMap(([key, inner]) => procedures(inner, [...path, key]))
}

const principals = {
  owner: { owner: true },
  device: { device: { id: "d1", name: "Phone" } },
} satisfies Record<string, Principal>

// What each principal is refused, by procedure: every procedure not named is served. A new
// principal, or a rule, is one more row.
const refused: Record<keyof typeof principals, Record<string, Permission>> = {
  owner: {},
  device: { "devices.mint": { forbidden: mintForbidden } },
}

const asked = (principal: Principal, path: string): Permission =>
  permits({ principal } as ProvenSession, path.split("."))

describe("what each principal may call", () => {
  it("walks the whole contract", () => {
    const all = procedures(contract)
    expect(all.length).toBeGreaterThan(100)
    expect(all).toContain("devices.mint")
    expect(all).toContain("projects.create")
    // The wire's handshake is never asked of: the gate covers only the app's procedures.
    expect(all).toContain("wire.handshake")
  })

  it("answers every procedure for each principal as its row says", () => {
    const all = procedures(contract).filter((path) => !path.startsWith("wire."))
    for (const [kind, principal] of Object.entries(principals)) {
      const row = refused[kind as keyof typeof principals]
      const answers = Object.fromEntries(all.map((path) => [path, asked(principal, path)] as const))
      const expected = Object.fromEntries(all.map((path) => [path, row[path] ?? true] as const))
      expect({ kind, answers }).toEqual({ kind, answers: expected })
    }
  })

  it("names only procedures the contract has", () => {
    const all = new Set(procedures(contract))
    for (const row of Object.values(refused))
      for (const path of Object.keys(row)) expect(all).toContain(path)
  })

  it("lets the owner add and revoke devices, and a device only revoke, as before the gate", () => {
    expect(asked(principals.owner, "devices.mint")).toBe(true)
    expect(asked(principals.owner, "devices.revoke")).toBe(true)
    expect(asked(principals.device, "devices.mint")).toEqual({
      forbidden: "Only the owner's connection can add a device.",
    })
    // Which device it may revoke turns on the id it gives: `Devices.revoke` judges that.
    expect(asked(principals.device, "devices.revoke")).toBe(true)
    expect(asked(principals.device, "devices.list")).toBe(true)
  })
})
