import { describe, expect, it } from "vitest"

import { computerRequest } from "./computer.js"

describe("computer requests", () => {
  const request = {
    type: "act",
    lease: "3f1c2b1e-0000-4000-8000-000000000001",
    requestId: "3f1c2b1e-0000-4000-8000-000000000002",
    action: { action: "screenshot" },
    deadline: 1000,
  }

  it("accepts an optional screenshot limit on the request only", () => {
    expect(computerRequest.parse(request)).toEqual(request)
    for (const screenshotLongest of [1024, 1280, 1536]) {
      const limited = { ...request, screenshotLongest }
      expect(computerRequest.parse(limited)).toEqual(limited)
    }
    const action = { ...request.action, screenshotLongest: 1024 }
    expect(computerRequest.safeParse({ ...request, action }).success).toBe(false)
    expect(computerRequest.safeParse({ ...request, screenshotLongest: 1200 }).success).toBe(false)
  })
})
