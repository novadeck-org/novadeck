import type { Machine } from "@novadeck/core/machines"
import { describe, expect, it } from "vitest"

import { machineWords } from "./MachineIcon"

const vps: Machine = {
  id: "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a",
  word: "vps",
  name: "vps-fra-1",
  state: "connected",
}

describe("machineWords", () => {
  it("says nothing of a terminal that runs here", () => {
    expect(machineWords(undefined)).toBeUndefined()
  })

  it("names the machine a terminal runs on", () => {
    expect(machineWords(vps)).toBe("runs on vps")
  })

  it("says why its machine can't be reached now, as the header does", () => {
    expect(machineWords({ ...vps, state: "unreachable" })).toBe(
      "runs on vps, which can't be reached",
    )
    expect(machineWords({ ...vps, state: "incompatible" })).toBe("runs on vps, needs an update")
    expect(machineWords({ ...vps, state: "connecting" })).toBe("runs on vps, connecting")
    expect(machineWords({ ...vps, state: "signed-out" })).toBe("runs on vps, signed out")
  })
})
