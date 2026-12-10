// @vitest-environment node
// The list's module loads Vitest's node side, which jsdom's globals break.
import { existsSync } from "node:fs"
import { resolve } from "node:path"

import { describe, expect, it } from "vitest"

import { longFirst } from "../long-first"

describe("the spec files started first", () => {
  it("are spec files that still exist, each listed once", () => {
    const root = resolve(import.meta.dirname, "..")
    expect(longFirst.filter((file) => !existsSync(resolve(root, file)))).toEqual([])
    expect(new Set(longFirst).size).toBe(longFirst.length)
  })
})
