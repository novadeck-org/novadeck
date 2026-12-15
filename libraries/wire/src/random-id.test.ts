import { afterEach, describe, expect, it, vi } from "vitest"

import { randomId } from "./random-id.js"

describe("randomId", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("uses crypto.randomUUID when present", () => {
    const randomUUID = vi.fn(() => "11111111-2222-4333-8444-555555555555")
    vi.stubGlobal("crypto", { randomUUID, getRandomValues: vi.fn() })
    expect(randomId()).toBe("11111111-2222-4333-8444-555555555555")
    expect(randomUUID).toHaveBeenCalledOnce()
  })

  it("builds a v4 uuid from getRandomValues when randomUUID is missing", () => {
    const bytes = new Uint8Array(16)
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = i
    vi.stubGlobal("crypto", {
      getRandomValues: (target: Uint8Array) => {
        target.set(bytes)
        return target
      },
    })
    expect(randomId()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    )
  })
})