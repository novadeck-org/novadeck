import type { InboxEntry } from "@novadeck/core/inbox"
import { vi } from "vitest"

import type { BesideOpener, SheetPlace } from "../inbox/InboxProvider"
import { context, describe, expect, it } from "../test"
import { markOfEntry, openBesideTab } from "./toast-beside"

const source: InboxEntry["source"] = {
  projectId: "p",
  workspaceSessionId: "s",
  terminalId: "t1",
  handle: "moth",
  agent: "claude",
  title: "Checkout",
  projectName: "Project",
}

const base = { id: "e1", source, at: 1, stopped: true, seen: false } as const

const ask: InboxEntry = {
  ...base,
  kind: "ask",
  ask: { subject: "Which?", body: "", details: null, hardToUndo: null, shape: { type: "text" } },
}

// The trip's commands, recorded in order, with frames run by hand.
const setup = ({ tabAfter = 0, handsOff = false, closed = false, movedOn = false } = {}) => {
  const calls: string[] = []
  const frames: (() => void)[] = []
  const opened: { entry: InboxEntry | undefined; place: SheetPlace; toggle: unknown }[] = []
  let frame = 0
  const tab = document.createElement("div")
  const beside: BesideOpener = {
    open: (pick, place, options) => {
      opened.push({ entry: pick([ask]), place, toggle: options?.toggle })
      return true
    },
    leave: () => {},
  }
  const fallback = vi.fn<() => void>()
  const go = (entry: InboxEntry = ask): void =>
    openBesideTab(
      entry,
      {
        handOffEntry: () => {
          calls.push("hand off")
          return handsOff
        },
        open: () => !closed,
        here: () => !movedOn,
        reveal: (id, panel) => calls.push(`reveal ${id} on ${panel}`),
        showTerminals: () => calls.push("terminals"),
        beside,
        tabOf: () => (frame >= tabAfter ? tab : null),
        frame: (next) => void frames.push(next),
        tries: 5,
      },
      fallback,
    )
  const runFrames = (): void => {
    while (frames.length > 0) {
      frame += 1
      frames.shift()!()
    }
  }
  return { calls, opened, fallback, go, runFrames }
}

describe("A toast's trip to its terminal's tab", () => {
  it("shows the terminal and the Terminals panel, then opens the entry beside its mark", () => {
    const trip = setup()

    trip.go()
    expect(trip.calls).toEqual(["hand off", "reveal t1 on terminals", "terminals"])
    // Not before the tab is drawn, a frame on at the least.
    expect(trip.opened).toEqual([])
    trip.runFrames()

    expect(trip.opened).toHaveLength(1)
    expect(trip.opened[0]!.entry).toBe(ask)
    expect(trip.opened[0]!.place.key).toBe("tab:t1:ask")
    // A toast only ever opens its sheet, never closes it.
    expect(trip.opened[0]!.toggle).toBe(false)
    expect(trip.fallback).not.toHaveBeenCalled()
  })

  it("waits a few frames for a tab drawn late, as after a project switch", () => {
    const trip = setup({ tabAfter: 3 })

    trip.go()
    trip.runFrames()

    expect(trip.opened).toHaveLength(1)
    expect(trip.fallback).not.toHaveBeenCalled()
  })

  context("where the tab never shows", () => {
    it("opens the entry as before, in the Inbox", () => {
      const trip = setup({ tabAfter: 99 })

      trip.go()
      trip.runFrames()

      expect(trip.opened).toEqual([])
      expect(trip.fallback).toHaveBeenCalledOnce()
    })
  })

  context("where another toast is clicked while it waits for the tab", () => {
    it("gives up, and leaves the newer one alone", () => {
      const first = setup({ tabAfter: 99 })
      const second = setup()

      first.go()
      second.go()
      first.runFrames()
      second.runFrames()

      expect(first.opened).toEqual([])
      expect(first.fallback).not.toHaveBeenCalled()
      expect(second.opened).toHaveLength(1)
    })
  })

  context("where the person moved on while it waited for the tab", () => {
    it("gives up, and opens nothing over where they went", () => {
      const trip = setup({ tabAfter: 99, movedOn: true })

      trip.go()
      trip.runFrames()

      expect(trip.opened).toEqual([])
      expect(trip.fallback).not.toHaveBeenCalled()
    })
  })

  context("where its terminal has closed since", () => {
    it("opens the entry in the Inbox, and moves nothing", () => {
      const trip = setup({ closed: true })

      trip.go()
      trip.runFrames()

      expect(trip.calls).toEqual(["hand off"])
      expect(trip.fallback).toHaveBeenCalledOnce()
    })
  })

  context("where another window shows its project", () => {
    it("hands it there and changes nothing here", () => {
      const trip = setup({ handsOff: true })

      trip.go()
      trip.runFrames()

      expect(trip.calls).toEqual(["hand off"])
      expect(trip.opened).toEqual([])
      expect(trip.fallback).not.toHaveBeenCalled()
    })
  })
})

describe("The mark an entry's sheet points at", () => {
  it("is the mark its tab shows for it", () => {
    expect(markOfEntry(ask)).toBe("ask")
    expect(
      markOfEntry({
        ...base,
        kind: "ask",
        ask: { ...(ask.kind === "ask" ? ask.ask : ({} as never)), shape: { type: "action" } },
      } as InboxEntry),
    ).toBe("unblock")
    expect(
      markOfEntry({ ...base, kind: "trouble", trouble: { type: "failed", error: null } }),
    ).toBe("failed")
    expect(
      markOfEntry({ ...base, kind: "update", update: { type: "done", subject: "", body: "" } }),
    ).toBe("done")
  })
})
