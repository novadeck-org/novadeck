import { describe, expect, it } from "vitest"

import { deviceInvite, pageOrigin, readSignInCode, signInCode } from "./devices.js"

describe("a sign-in code", () => {
  const code = "K7QM-2D9X-PR4T-HV8N"

  it("is 16 of Crockford's base32 letters in four groups", () => {
    expect(signInCode.safeParse(code).success).toBe(true)
    for (const other of [
      "K7QM2D9XPR4THV8N",
      "k7qm-2d9x-pr4t-hv8n",
      "K7QM-2D9X-PR4T-HV8",
      "I7QM-2D9X-PR4T-HV8N",
    ])
      expect(signInCode.safeParse(other).success).toBe(false)
    expect(
      deviceInvite.safeParse({ url: `https://vps.test/#sign-in=${code}`, code, expiresAt: 1 })
        .success,
    ).toBe(true)
  })

  it("is read as the person types it, or from the whole link", () => {
    expect(readSignInCode(code)).toBe(code)
    expect(readSignInCode(" k7qm 2d9x-pr4t hv8n ")).toBe(code)
    // Letters it leaves out read as those they look like.
    expect(readSignInCode("1OIL-0000-0000-0000")).toBe("1011-0000-0000-0000")
    expect(readSignInCode(`https://vps.test/#sign-in=${code}`)).toBe(code)
    expect(readSignInCode(`https://vps.test/#sign-in=${code.toLowerCase()}`)).toBe(code)
  })

  it("reads nothing else as one", () => {
    for (const text of [
      "",
      "K7QM-2D9X-PR4T",
      `${code}-AAAA`,
      "K7QM-2D9X-PR4T-HV8U",
      "https://vps.test/",
      "ndd_x",
    ])
      expect(readSignInCode(text)).toBeUndefined()
  })
})

describe("a page's origin", () => {
  it("is a scheme and host, with no path", () => {
    for (const origin of ["https://vps.example.com", "http://127.0.0.1:8787", "https://[::1]:443"])
      expect(pageOrigin.safeParse(origin).success).toBe(true)
    for (const other of [
      "https://vps.example.com/",
      "wss://vps.example.com",
      "null",
      "https://a b",
      "file://x",
    ])
      expect(pageOrigin.safeParse(other).success).toBe(false)
  })
})
