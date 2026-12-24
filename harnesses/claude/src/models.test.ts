import { describe, expect, it } from "vitest"

import { claude } from "./index.js"

const install = { env: {}, home: "/home/user", platform: "linux", plugin: "" } as const

describe("Claude Code's models", () => {
  it("are its aliases and the latest full names, each with every effort", async () => {
    const models = await claude.launch.models(install)
    expect(models.map(({ id }) => id)).toEqual([
      "opus",
      "sonnet",
      "haiku",
      "fable",
      "claude-opus-5-6",
      "claude-sonnet-5-6",
      "claude-haiku-5-5",
      "claude-fable-5-2",
    ])
    for (const model of models)
      expect(model.efforts).toEqual(["low", "medium", "high", "xhigh", "max"])
  })

  it("take every effort on a model they don't list", async () => {
    expect(await claude.launch.unlistedEfforts(install, "claude-opus-4-8")).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ])
  })

  it("start with the model and the effort as flags", () => {
    const { choose } = claude.launch
    expect(choose({})).toEqual([])
    expect(choose({ model: "opus", effort: "xhigh" })).toEqual([
      "--model",
      "opus",
      "--effort",
      "xhigh",
    ])
    expect(choose({ model: "sonnet" })).toEqual(["--model", "sonnet"])
  })
})
