import { describe, expect, it } from "vitest"

import { agy } from "./index.js"

const install = { env: {}, home: "/home/user", platform: "linux", plugin: "" } as const

describe("Antigravity's models", () => {
  it("are its listed ids, each with the one effort its id ends in", async () => {
    const models = await agy.launch.models(install)
    expect(models).toContainEqual({ id: "gemini-4-hydrogen-xhigh", efforts: ["xhigh"] })
    expect(models).toContainEqual({ id: "gemini-4-hydrogen-low", efforts: ["low"] })
    expect(models).toContainEqual({ id: "gemini-helium-xhigh", efforts: ["xhigh"] })
    expect(models).toContainEqual({ id: "gemini-3.8-flash-high", efforts: ["high"] })
    expect(models).toContainEqual({ id: "gemini-3.8-flash-low", efforts: ["low"] })
    expect(models).toContainEqual({ id: "claude-opus-5-5-max", efforts: ["max"] })
    expect(models).toContainEqual({ id: "claude-sonnet-5-5-medium", efforts: ["medium"] })
  })

  it("take on a model they don't list only the effort its id ends in", async () => {
    const { unlistedEfforts } = agy.launch
    expect(await unlistedEfforts(install, "gemini-4-neon-xhigh")).toEqual(["xhigh"])
    expect(await unlistedEfforts(install, "gemini-4-neon")).toEqual([])
  })

  it("start with the model and the effort as flags", () => {
    const { choose } = agy.launch
    expect(choose({})).toEqual([])
    expect(choose({ model: "gemini-3.8-flash-low", effort: "low" })).toEqual([
      "--model",
      "gemini-3.8-flash-low",
      "--effort",
      "low",
    ])
  })
})
