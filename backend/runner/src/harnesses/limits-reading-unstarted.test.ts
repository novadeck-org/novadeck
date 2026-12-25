import { EventEmitter } from "node:events"

import { vi } from "vitest"

import { describe, expect, it } from "../test.js"
import { askProgram } from "./limits-reading.js"

// A program the system couldn't start for want of a file descriptor: Node gives a child
// with no streams, and tells its error a moment later.
vi.mock("node:child_process", () => ({
  spawn: () => {
    const child = new EventEmitter()
    setImmediate(() => child.emit("error", new Error("spawn EMFILE")))
    return child
  },
}))

describe("asking a program the system couldn't start", () => {
  it("gives no answer, and takes its late error", async () => {
    const ask = { args: [], input: "ask\n", read: (line: string) => line }
    expect(await askProgram("/bin/agent", ask, {}, "linux", 1_000)).toBeNull()
    // The error it tells once the ask is over is taken too, not thrown.
    await new Promise((resolve) => setImmediate(resolve))
  })
})
