import { describe, expect, it } from "vitest"

import { inviteCode, readInviteCode } from "./machines.js"

describe("an invite code", () => {
  it("holds the address and the invite on one line, read back as they were", () => {
    const invite = { url: "wss://vps.example/api/link", invite: "ndi_abc_def" }
    expect(inviteCode(invite)).toBe("wss://vps.example/api/link#ndi_abc_def")
    expect(readInviteCode(`  ${inviteCode(invite)}\n`)).toEqual(invite)
  })

  it("reads nothing from text that isn't one", () => {
    for (const text of ["", "ndi_abc", "#ndi_abc", "wss://vps/api/link#", "vps#ndi", "wss://a b#x"])
      expect(readInviteCode(text)).toBeUndefined()
  })
})
