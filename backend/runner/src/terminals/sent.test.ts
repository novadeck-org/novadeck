import { describe, expect, it } from "vitest"

import { afterKeys, sentAt, type Sending } from "./sent.js"

/** The Enters left by `keys`, each written at its index and an Enter where it ends in one. */
const enters = (...keys: readonly string[]) =>
  keys.reduce<Sending | undefined>(
    (sending, data, at) => afterKeys(sending, data, data.endsWith("\r"), at),
    undefined,
  )!.enters

const pasted = (text: string) => `\u001b[200~${text}\u001b[201~`

describe("when the person sent a prompt", () => {
  it("is their Enter on its words, whatever they sent before it", () => {
    const sent = enters("/ps", "\r", "Green please", "\r")
    expect(sentAt(sent, "Green please", 9)).toEqual({ at: 3, left: [] })
    // A picker's digit stays before the words, and a prompt of two lines ends in its last.
    expect(sentAt(enters("2", "Green", "\r"), "Green", 9).at).toBe(2)
    expect(sentAt(enters("one\n", "two", "\r"), "one\ntwo", 9).at).toBe(2)
  })

  it("is each prompt's own Enter where several wait, in the order they were sent", () => {
    const typed = enters("One", "\r", "Two", "\r")
    const first = sentAt(typed, "One", 9)
    expect(first.at).toBe(1)
    expect(sentAt(first.left, "Two", 9)).toEqual({ at: 3, left: [] })
    const unknown = enters(pasted("One"), "\r", pasted("Two"), "\r")
    const oldest = sentAt(unknown, "One", 9)
    expect(oldest.at).toBe(1)
    expect(sentAt(oldest.left, "Two", 9)).toEqual({ at: 3, left: [] })
  })

  it("isn't known from an Enter on other words, or one after its hook", () => {
    const other = enters("/ps", "\r")
    expect(sentAt(other, "Green", 9)).toEqual({ at: undefined, left: other })
    const later = enters("Green", "\r")
    expect(sentAt(later, "Green", 0)).toEqual({ at: undefined, left: later })
    expect(sentAt(enters("\r"), "Green", 9).at).toBeUndefined()
  })
})
