import type { WorkLeft } from "@novadeck/core/works"
import { render } from "@novadeck/test-kit/render"
import { act, createElement } from "react"
import { afterEach, vi } from "vitest"

import { describe, expect, it } from "../test"
import { SessionsPanel, type SessionGlance } from "./SessionsPanel"

const unmounts: (() => void)[] = []
afterEach(() => unmounts.splice(0).forEach((unmount) => unmount()))

const mark = (extra: Partial<SessionGlance>): SessionGlance => ({
  status: undefined,
  label: undefined,
  need: undefined,
  lines: [],
  ...extra,
})

const panel = (extra: Partial<Parameters<typeof SessionsPanel>[0]> = {}) => {
  const view = render(
    createElement(SessionsPanel, {
      sessions: [
        {
          id: "a",
          name: "Release",
          visitedAt: null,
          terminalNames: ["One", "Two"],
          running: 1,
          mark: mark({
            status: "unblock",
            label: "Needs you",
            need: "1 needs you",
            lines: ["Needs you: @glint · Polish"],
          }),
        },
        { id: "b", name: "Quiet", visitedAt: null, terminalNames: [], running: 0 },
        {
          id: "d",
          name: "Earlier",
          visitedAt: Date.now() - 4 * 60_000 - 5_000,
          terminalNames: [],
          running: 0,
        },
        {
          id: "c",
          name: "Spinning",
          visitedAt: null,
          terminalNames: ["x"],
          running: 1,
          mark: mark({ status: "running", label: "Working" }),
        },
      ],
      activeId: "a",
      onSelect: () => {},
      onFresh: () => {},
      ...extra,
    }),
  )
  unmounts.push(view.unmount)
  return view.container
}
const row = (container: Element, id: string) =>
  container.querySelector(`[data-workspace-session="${id}"]`)!
// What a screen reader hears of the row: its own description, ahead of how to reorder it.
const heard = (container: Element, id: string): string => {
  const ids = row(container, id)
    .querySelector(".sidebar-item-select")!
    .getAttribute("aria-describedby")!
    .split(" ")
  return container.ownerDocument.getElementById(ids[0]!)!.textContent!
}

describe("The Sessions panel's marks", () => {
  it("marks each session with its status, the open one too, and a quiet one with none", () => {
    const container = panel()
    expect(
      row(container, "a").querySelector("[data-project-status] > .project-status-mark"),
    ).not.toBeNull()
    expect(
      row(container, "a")
        .querySelector("[data-project-status]")!
        .getAttribute("data-project-status"),
    ).toBe("unblock")
    expect(row(container, "b").querySelector("[data-project-status]")).toBeNull()
    expect(
      row(container, "c")
        .querySelector("[data-project-status]")!
        .getAttribute("data-project-status"),
    ).toBe("running")
  })

  // What the detail line says, before when the session was last open.
  const state = (id: string) => row(panel(), id).querySelector(".session-state")!.textContent

  it("says what needs the person in the detail line, before what runs or how many there are", () => {
    expect(state("a")).toBe("1 needs you")
    expect(state("b")).toBe("0 terminals")
  })

  it("shows the running count only where nothing needs the person", () => {
    expect(state("c")).toBe("1 running")
  })

  it("says how long ago a session was last open where a tab holds its handle, now for the open one", () => {
    expect(row(panel(), "a").querySelector(".session-when")!.textContent).toBe("now")
    expect(row(panel(), "b").querySelector(".session-when")!.textContent).toBe("")
    expect(row(panel(), "d").querySelector(".session-when")!.textContent).toBe("4m")
  })

  it("says the status first in the row's description, for a screen reader", () => {
    const description = (id: string) => heard(panel(), id)
    expect(description("a")).toMatch(/^Needs you\. Open now\./)
    expect(description("b")).toMatch(/^Not opened yet\./)
    expect(
      row(panel(), "a").querySelector("[data-project-status]")!.getAttribute("aria-hidden"),
    ).toBe("true")
  })

  it("names those terminals in the row's description before the terminal list", () => {
    const description = heard(panel(), "a")
    expect(description).toContain("Needs you: @glint · Polish. 2 terminals: One, Two")
  })
})

describe("The Sessions panel's picks", () => {
  const picking = () => {
    const picked: string[] = []
    const selected: string[] = []
    const container = panel({
      onSelect: (id) => selected.push(id),
      onPicked: () => picked.push("terminals"),
      onRename: () => {},
    })
    const select = row(container, "b").querySelector<HTMLElement>(".sidebar-item-select")!
    const click = (detail: number): boolean =>
      select.dispatchEvent(new MouseEvent("click", { bubbles: true, detail }))
    return { select, click, picked, selected }
  }

  it("opens the session at once, and turns to its terminals once a double-click has had its time", () => {
    vi.useFakeTimers()
    try {
      const { click, picked, selected } = picking()
      click(1)
      expect(selected).toEqual(["b"])
      expect(picked).toEqual([])
      vi.advanceTimersByTime(300)
      expect(picked).toEqual(["terminals"])
    } finally {
      vi.useRealTimers()
    }
  })

  it("turns to its terminals at once when picked from the keyboard", () => {
    const { click, picked } = picking()
    click(0)
    expect(picked).toEqual(["terminals"])
  })

  it("stays on the sessions when a double-click renames it", () => {
    vi.useFakeTimers()
    try {
      const { select, click, picked } = picking()
      click(1)
      click(2)
      select.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, detail: 2 }))
      vi.advanceTimersByTime(1000)
      // The double-click begins the rename, which keeps the pick from settling.
      expect(picked).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("Deleting a session", () => {
  it("names the worktrees it leaves, and trashes them where the person says so", async () => {
    const onRemove = vi.fn<(id: string, left?: readonly WorkLeft[], trash?: boolean) => void>()
    const left = { root: "/work/a", terminalId: "t", branch: "fix/a", holds: "1 commit" }
    let tell: (left: readonly WorkLeft[]) => void = () => {}
    const container = panel({
      onRemove,
      leavesOf: () => new Promise((resolve) => void (tell = resolve)),
      drawLeft: (leaves, trash, onTrash) =>
        typeof leaves === "string"
          ? leaves
          : createElement("input", {
              type: "checkbox",
              "aria-label": leaves[0]!.branch!,
              checked: trash,
              onChange: () => onTrash(!trash),
            }),
    })
    act(() =>
      row(container, "a").querySelector<HTMLElement>("[aria-label='Delete Release']")!.click(),
    )
    const dialog = () => document.querySelector<HTMLElement>("[role=alertdialog]")!
    const confirm = () =>
      [...dialog().querySelectorAll("button")].find(
        (each) => each.textContent === "Delete session",
      )!
    await vi.waitFor(() => expect(confirm().disabled).toBe(true))
    await act(async () => tell([left]))
    expect(dialog().querySelector("[aria-label='fix/a']")).not.toBeNull()
    act(() => dialog().querySelector<HTMLInputElement>("input[type=checkbox]")!.click())
    act(() => confirm().click())
    expect(onRemove).toHaveBeenCalledWith("a", [left], true)
  })
})
