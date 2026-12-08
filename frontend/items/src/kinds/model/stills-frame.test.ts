import type { ModelContent } from "@novadeck/viewers/model"
import { vi } from "vitest"

import { describe, expect, it } from "../../test"

// Over the tunnel, from a relay without this release's frame: no frame is made to draw stills,
// which would load the relay's 404 page and wait out every still.

const made = vi.hoisted(() => ({ frames: 0 }))
vi.mock("../viewer-frame", async (real) => ({
  ...(await real<typeof import("../viewer-frame")>()),
  frameServed: async () => false,
}))
vi.mock("@novadeck/viewers/model", () => ({
  modelStills: () => {
    made.frames += 1
    return { still: async () => new Blob(["png"]), stopped: () => false, destroy: () => {} }
  },
}))

const { stillBlob, stillOf } = await import("./stills")

describe("model stills on a relay without the frame", () => {
  it("draws none, and starts no frame", async () => {
    const model = {
      format: "glb",
      bytes: new Blob([]),
      files: [],
      refused: [],
    } as unknown as ModelContent
    expect(await stillBlob(model, 96, new AbortController().signal)).toBeNull()
    expect(await stillOf("item\n1", model, 96)).toBeNull()
    expect(made.frames).toBe(0)
  })
})
