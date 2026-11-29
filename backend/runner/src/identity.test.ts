import { describe, expect, it } from "vitest"

import { runnerIdentity, runnerNameMost, runnerNameOf } from "./identity.js"

const id = "6f1c2b9e-3d4a-4b5c-8d6e-7f8091a2b3c4"

describe("runnerIdentity", () => {
  it("names the runner as set, else as its machine is, else Novadeck", () => {
    expect(runnerIdentity(id, "vps", () => "box")).toEqual({ id, name: "vps" })
    expect(runnerIdentity(id, undefined, () => "box")).toEqual({ id, name: "box" })
    expect(runnerIdentity(id, " \n ", () => "box")).toEqual({ id, name: "box" })
    expect(runnerIdentity(id, undefined, () => "")).toEqual({ id, name: "Novadeck" })
    expect(
      runnerIdentity(id, undefined, () => {
        throw new Error("No host name.")
      }),
    ).toEqual({ id, name: "Novadeck" })
  })
})

describe("runnerNameOf", () => {
  it("makes a name one line, its white space and control characters one space", () => {
    expect(runnerNameOf("  build\tbox\n2 \u0007")).toBe("build box 2")
  })

  it("folds format characters too, so no name looks empty or reads turned round", () => {
    expect(runnerNameOf("\u200b")).toBe("")
    expect(runnerNameOf("box\u202e2")).toBe("box 2")
    expect(runnerIdentity(id, "\u200b\u2060", () => "box")).toEqual({ id, name: "box" })
  })

  it("cuts a long name to the most the handshake takes, never inside a character", () => {
    // Two UTF-16 units each, as the handshake's limit counts them.
    expect(runnerNameOf("🦊".repeat(runnerNameMost))).toBe("🦊".repeat(runnerNameMost / 2))
    expect(runnerNameOf(`a${"🦊".repeat(runnerNameMost)}`)).toHaveLength(runnerNameMost - 1)
    expect(runnerNameOf(`${"a".repeat(runnerNameMost - 1)} b`)).toBe("a".repeat(runnerNameMost - 1))
  })
})
