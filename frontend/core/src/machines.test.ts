import { describe, expect, it } from "vitest"

import { defaultMachine, machineOf, type Machine } from "./machines"

const list: readonly Machine[] = [
  { name: "vps", reachable: true },
  { name: "gpu-box", reachable: false },
]

describe("defaultMachine", () => {
  it("opens beside the selected terminal, on its machine", () => {
    expect(defaultMachine(list, "vps")).toBe("vps")
  })

  it("opens here beside a terminal that runs here", () => {
    expect(defaultMachine(list, undefined)).toBeUndefined()
  })

  it("opens here while the selected terminal's machine can't be reached", () => {
    expect(defaultMachine(list, "gpu-box")).toBeUndefined()
  })

  it("opens here once the backend no longer lists that machine", () => {
    expect(defaultMachine(list, "nas")).toBeUndefined()
  })
})

describe("machineOf", () => {
  it("is nothing for a terminal that runs here", () => {
    expect(machineOf(list, undefined)).toBeUndefined()
  })

  it("is the machine as the backend lists it", () => {
    expect(machineOf(list, "gpu-box")).toEqual({ name: "gpu-box", reachable: false })
  })

  it("reads a machine the backend no longer lists as unreachable", () => {
    expect(machineOf(list, "nas")).toEqual({ name: "nas", reachable: false })
  })
})
