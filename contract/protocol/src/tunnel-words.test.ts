import { describe, expect, it } from "vitest"

import { localPairingWarning, pairingWarning, promiseText } from "./tunnel-words.js"

describe("pairing words for a shared or single computer", () => {
  it("keeps shared UI words as the default", () => {
    expect(pairingWarning).toContain("all your machines")
    expect(promiseText(null)).toContain("access to your machines, terminals included")
  })

  for (const relay of [null, "https://relay.example.com"])
    it(`scopes the original promise to one computer on ${relay}`, () => {
      expect(localPairingWarning).toBe(
        "Whoever uses it first gets this computer's terminals. Treat it like a password.",
      )
      expect(promiseText(relay, false)).toContain("access to this computer, terminals included")
      expect(promiseText(relay, false)).not.toContain("your machines")
      expect(promiseText(relay, true)).toContain("access to your machines, terminals included")
      expect(promiseText(relay, false)).toContain(
        `whoever runs ${relay === null ? "the relay" : "relay.example.com"}`,
      )
    })
})
