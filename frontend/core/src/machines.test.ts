import { describe, expect, it } from "vitest"

import {
  awayNote,
  defaultMachine,
  isLoopback,
  machineOf,
  machineStateText,
  otherMachines,
  reachable,
  type Machine,
} from "./machines"

const laptopId = "0b9d6c43-6d2e-4b8a-9f51-3c2a7e1d5f60"
const vpsId = "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a"
const gpuId = "a4e2b7c9-1d3f-4e6a-8b5c-7d9e0f1a2b3c"

const laptop: Machine = { id: laptopId, word: "laptop", name: "Laptop", state: "connected" }
const vps: Machine = { id: vpsId, word: "vps", name: "vps-fra-1", state: "connected" }
const gpuBox: Machine = { id: gpuId, word: "gpu-box", name: "gpu-box", state: "unreachable" }
const list: readonly Machine[] = [laptop, vps, gpuBox]

describe("reachable", () => {
  it("is a connected machine alone", () => {
    expect(reachable(vps)).toBe(true)
    for (const state of [
      "connecting",
      "unreachable",
      "partly-linked",
      "refused",
      "incompatible",
      "signed-out",
      "not-from-here",
    ] as const)
      expect(reachable({ ...vps, state })).toBe(false)
  })
})

describe("otherMachines", () => {
  it("leaves this one out", () => {
    expect(otherMachines(list, laptopId)).toEqual([vps, gpuBox])
  })
})

describe("defaultMachine", () => {
  it("opens beside the selected terminal, on its machine, by its runner's id", () => {
    expect(defaultMachine(list, vpsId)).toBe(vpsId)
  })

  it("opens on the project's machine beside a terminal that runs here", () => {
    expect(defaultMachine(list, undefined)).toBeUndefined()
    expect(defaultMachine(list, undefined, vpsId)).toBe(vpsId)
  })

  it("opens on the project's machine while the selected terminal's isn't connected", () => {
    expect(defaultMachine(list, gpuId)).toBeUndefined()
    expect(defaultMachine([laptop, { ...vps, state: "connecting" }], vpsId)).toBeUndefined()
  })

  it("opens on the project's machine once the backend no longer lists the selected one", () => {
    expect(defaultMachine(list, "c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f", laptopId)).toBe(laptopId)
  })

  it("never takes a machine's word for its id", () => {
    expect(defaultMachine(list, "vps")).toBeUndefined()
  })
})

describe("machineOf", () => {
  it("is nothing for a terminal that runs here, with no machine or this one's", () => {
    expect(machineOf(list, undefined, laptopId)).toBeUndefined()
    expect(machineOf(list, laptopId, laptopId)).toBeUndefined()
  })

  it("is the machine as the backend lists it, by its runner's id", () => {
    expect(machineOf(list, gpuId, laptopId)).toBe(gpuBox)
  })

  it("reads a machine the backend no longer lists as unreachable", () => {
    const id = "c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e5f"
    expect(machineOf(list, id, laptopId)).toEqual({
      id,
      word: "another machine",
      name: "another machine",
      state: "unreachable",
    })
  })
})

describe("machineStateText", () => {
  it("names the machine by its word", () => {
    expect(machineStateText(vps)).toBe("Runs on vps")
  })

  it("says which side needs an update", () => {
    expect(machineStateText({ ...vps, state: "incompatible", update: "app" })).toMatch(
      /Update this app/,
    )
    expect(machineStateText({ ...vps, state: "incompatible", update: "there" })).toMatch(
      /Update Novadeck on vps/,
    )
  })

  it("says a machine out of reach keeps its terminals running", () => {
    expect(machineStateText(gpuBox)).toMatch(/can't be reached\. It keeps running there/)
  })
})

describe("awayNote", () => {
  it("says why a project's machine can't be reached, in the switcher's words", () => {
    expect(awayNote(gpuBox)).toBe("on gpu-box · can't be reached")
    expect(awayNote({ ...vps, state: "not-from-here" })).toBe("on vps · open it there")
    expect(awayNote({ ...vps, state: "incompatible" })).toBe("on vps · needs an update")
    expect(awayNote({ ...vps, state: "signed-out" })).toBe("on vps · signed out here")
    expect(awayNote({ ...vps, state: "connecting" })).toBe("on vps · connecting")
  })

  it("names a machine no longer listed another machine", () => {
    expect(awayNote(undefined)).toBe("on another machine · can't be reached")
  })
})

describe("isLoopback", () => {
  it("is a page served on its machine's own loopback", () => {
    for (const url of [
      "http://localhost:5173/",
      "http://app.localhost/",
      "http://127.0.0.1:3000/x",
      "http://127.1.2.3/",
      "http://[::1]:8080/",
      "http://0.0.0.0:4321/",
    ])
      expect(isLoopback(url), url).toBe(true)
  })

  it("isn't a page another computer can reach, nor text that isn't an address", () => {
    for (const url of [
      "https://example.com/",
      "http://192.168.1.4:3000/",
      "http://localhost.example.com/",
      "not a url",
    ])
      expect(isLoopback(url), url).toBe(false)
  })
})
