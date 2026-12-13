import { describe, it, expect } from "../test"
import { added, closed, failed, handlesBack, initial, type State } from "./state"

const pool = { id: "p", state: "paired" } as const
const pair: State = { screen: "pair", pool }
const open: State = { screen: "opening", id: pool.id }

describe("one pool", () => {
  it("opens a saved or interrupted pairing and asks for a fresh key after a restore", () => {
    expect(initial({ unconfirmed: false })).toEqual({ screen: "pair" })
    expect(initial({ pool, unconfirmed: false })).toEqual(open)
    expect(initial({ pool: { ...pool, state: "notFinished" }, unconfirmed: false })).toEqual(open)
    expect(initial({ pool: { ...pool, state: "pairAgain" }, unconfirmed: false })).toMatchObject({
      screen: "pair",
      note: "restored",
    })
  })

  it("never opens a row before the marker and sign-out warning are settled", () => {
    expect(initial({ pool, blocked: "locked", unconfirmed: true }).screen).toBe("blocked")
    expect(initial({ pool, unconfirmed: true })).toEqual({ screen: "warning", replace: false })
  })

  it("checks the row being replaced and waits for confirmation", () => {
    expect(added(pair, { outcome: "replace", id: "old" }).screen).toBe("blocked")
    expect(added(pair, { outcome: "replace", id: pool.id })).toEqual({
      screen: "confirm",
      id: pool.id,
      replace: true,
    })
    expect(added(pair, { outcome: "cancelled" })).toBe(pair)
    expect(added(pair, { outcome: "opened", id: pool.id })).toEqual(open)
  })

  it("ignores a stale page and a stale paste while asking for confirmation", () => {
    expect(closed(open, { id: "old", why: "unpaired" })).toBe(open)
    expect(failed(open, { id: "old", kind: "process" })).toBe(open)
    const confirm = closed(open, { id: pool.id, why: "unpair" })
    expect(added(confirm, { outcome: "opened", id: "another" })).toBe(confirm)
    expect(failed(confirm, { id: pool.id, kind: "load" })).toBe(confirm)
  })

  it("leaves Back to the phone at the root and handles it during replacement", () => {
    expect(handlesBack(open)).toBe(false)
    expect(handlesBack({ screen: "pair" })).toBe(false)
    expect(handlesBack(pair)).toBe(true)
    expect(handlesBack({ screen: "confirm", id: pool.id, replace: true })).toBe(true)
    expect(handlesBack({ screen: "warning", replace: true })).toBe(false)
  })
})
