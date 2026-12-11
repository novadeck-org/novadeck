import { computer } from "../computers/fake"
import type { AddResult } from "../computers/plugin"
import { context, describe, expect, it } from "../test"
import {
  added,
  asked,
  closed,
  failed,
  initial,
  kept,
  listed,
  removed,
  shown,
  toAdd,
  toRemove,
  type State,
} from "./state"

const studio = computer(1, { name: "Studio" })
const laptop = computer(2, { name: "Laptop", state: "notFinished" })
const withTwo: State = listed(initial, { computers: [studio, laptop] })

describe("the list", () => {
  it("is unknown until native code answers, then what it answered", () => {
    expect(initial.computers).toBeUndefined()
    expect(withTwo.computers).toEqual([studio, laptop])
    expect(listed(initial, { computers: [], blocked: "locked" }).blocked).toBe("locked")
  })

  it("forgets a block once native code no longer reports one", () => {
    const blocked = listed(initial, { computers: [studio], blocked: "updateWebView" })
    expect(listed(blocked, { computers: [studio] }).blocked).toBeUndefined()
  })
})

describe("the screen about one computer", () => {
  it("opens for a listed computer, and not for an id the list doesn't have", () => {
    expect(shown(toRemove(withTwo, studio.id))).toEqual(studio)
    expect(toRemove(withTwo, "nobody").screen).toEqual({ name: "computers" })
  })

  it("asks before removing, and stops asking when the person keeps it", () => {
    const open = toRemove(withTwo, studio.id)
    expect(open.screen).toMatchObject({ asked: false })
    expect(asked(open).screen).toMatchObject({ asked: true })
    expect(kept(asked(open)).screen).toMatchObject({ asked: false })
  })

  it("goes back to the list when its computer leaves it", () => {
    const open = toRemove(withTwo, studio.id)
    expect(listed(open, { computers: [laptop] }).screen).toEqual({ name: "computers" })
    expect(listed(open, { computers: [studio] }).screen).toEqual(open.screen)
  })
})

describe("an Add that ended", () => {
  context("with a computer opened", () => {
    it("leaves the list behind the computer's view", () => {
      const result: AddResult = {
        outcome: "opened",
        id: laptop.id,
        origin: laptop.origin,
        already: false,
      }
      expect(added(toAdd(withTwo), result).screen).toEqual({ name: "computers" })
    })

    it("says so when the computer was added already", () => {
      const result: AddResult = {
        outcome: "opened",
        id: studio.id,
        origin: studio.origin,
        already: true,
      }
      expect(added(toAdd(withTwo), result).screen).toEqual({
        name: "computers",
        note: { kind: "alreadyAdded", name: "Studio" },
      })
    })
  })

  context("with a cancel", () => {
    it("changes nothing", () => {
      const adding = toAdd(withTwo)
      expect(added(adding, { outcome: "cancelled" })).toBe(adding)
    })
  })

  context("with an Add the phone couldn't keep", () => {
    it("goes to the list and says it didn't work", () => {
      expect(added(toAdd(withTwo), { outcome: "failed" }).screen).toEqual({
        name: "computers",
        note: { kind: "wentWrong" },
      })
    })
  })

  context("with a refusal", () => {
    it("stays on Add and says why", () => {
      for (const why of ["notALink", "noCamera"] as const)
        expect(added(toAdd(withTwo), { outcome: "refused", why }).screen).toEqual({
          name: "add",
          note: { kind: why },
        })
    })

    it("names the other relay's host, which is all of the link the shell is told", () => {
      const result = { outcome: "refused", why: "otherRelay", host: "relay.example" } as const
      expect(added(toAdd(withTwo), result).screen).toEqual({
        name: "add",
        note: { kind: "otherRelay", host: "relay.example" },
      })
    })
  })
})

describe("a removed computer", () => {
  it("leaves the list at once, with whether its data went too", () => {
    for (const gone of [true, false]) {
      const after = removed(toRemove(withTwo, studio.id), { id: studio.id, name: "Studio", gone })
      expect(after.computers).toEqual([laptop])
      expect(after.screen).toEqual({
        name: "computers",
        note: { kind: "removed", name: "Studio", gone },
      })
    }
  })

  it("is named as it was, even once the list has dropped it", () => {
    const dropped = listed(toRemove(withTwo, studio.id), { computers: [laptop] })
    expect(dropped.screen).toEqual({ name: "computers" })
    expect(removed(dropped, { id: studio.id, name: "Studio", gone: false }).screen).toEqual({
      name: "computers",
      note: { kind: "removed", name: "Studio", gone: false },
    })
  })
})

describe("a computer's view that closed", () => {
  it("changes nothing when the person left it", () => {
    expect(closed(withTwo, { id: studio.id, why: "back" })).toBe(withTwo)
  })

  it("drops the row and asks for a new link when its pairing failed for good", () => {
    const after = closed(withTwo, { id: laptop.id, why: "unpaired" })
    expect(after.computers).toEqual([studio])
    expect(after.screen).toEqual({ name: "add", note: { kind: "linkFailed" } })
  })
})

describe("a computer's view that couldn't go on", () => {
  it("is named on the list, with how it failed", () => {
    expect(failed(withTwo, { id: studio.id, kind: "load" }).screen).toEqual({
      name: "computers",
      note: { kind: "failed", name: "Studio", how: "load" },
    })
  })

  it("is ignored for a computer the list no longer has", () => {
    expect(failed(withTwo, { id: "nobody", kind: "process" })).toBe(withTwo)
  })
})
