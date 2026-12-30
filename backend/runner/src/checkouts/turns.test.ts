import { setImmediate as turned } from "node:timers/promises"

import { describe, expect, it } from "vitest"

import { oneATurn } from "./turns.js"

describe("starting work one to a turn", () => {
  it("starts a lone one at once, and the rest a turn apart, in order", async () => {
    const start = oneATurn()
    const begun: number[] = []
    const all = Promise.all(
      [0, 1, 2, 3].map((at) =>
        start(async () => {
          begun.push(at)
          return at
        }),
      ),
    )
    expect(begun).toEqual([0])
    await turned()
    expect(begun.length).toBeLessThanOrEqual(2)
    expect(await all).toEqual([0, 1, 2, 3])
    expect(begun).toEqual([0, 1, 2, 3])
    // Nothing left waiting: the next starts at once again.
    await turned()
    await turned()
    void start(async () => begun.push(4))
    expect(begun).toEqual([0, 1, 2, 3, 4])
  })

  it("never waits for one to end, and passes a failure on to its caller alone", async () => {
    const start = oneATurn()
    void start(() => new Promise(() => {}))
    const failing = start(() => Promise.reject(new Error("no")))
    const throwing = start(() => {
      throw new Error("thrown")
    })
    const after = start(async () => "after")
    await expect(failing).rejects.toThrow("no")
    await expect(throwing).rejects.toThrow("thrown")
    expect(await after).toBe("after")
  })
})
