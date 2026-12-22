import type { TerminalMetadata } from "@novadeck/core/types"
import type { Leaves, WorkLeft } from "@novadeck/core/works"
import { render, type Rendered } from "@novadeck/test-kit/render"
import { act, createElement } from "react"
import { afterEach, beforeEach, vi } from "vitest"

import { describe, expect, it } from "../test"
import { closeDescription, CloseTerminalDialog } from "./CloseTerminalDialog"

const mounted: Rendered[] = []
beforeEach(() => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }))
afterEach(() => {
  mounted.splice(0).forEach((page) => page.unmount())
  vi.useRealTimers()
})

const terminal = (parts: Partial<TerminalMetadata>): TerminalMetadata =>
  ({
    id: "01",
    name: "Terminal",
    directory: "~/project",
    command: "claude",
    process: "claude",
    state: "running",
    ...parts,
  }) as TerminalMetadata

describe("what the close question says", () => {
  it("names a turn under way", () => {
    expect(
      closeDescription(terminal({ agent: { working: true }, restorable: true } as never), true),
    ).toMatch(/Closing this terminal stops its turn/)
  })

  it("names the command run in the agent's shell mode, not a turn", () => {
    const text = closeDescription(
      terminal({
        agent: { working: false, shellCommand: { command: "!sleep 15", since: 1 } },
        restorable: true,
      } as never),
      true,
    )
    expect(text).toMatch(/running `sleep 15`.*stops the command/)
    expect(text).not.toMatch(/turn/)
  })

  it("cuts a long command to fit", () => {
    const text = closeDescription(
      terminal({
        agent: { working: false, shellCommand: { command: "x".repeat(4000), since: 1 } },
        restorable: true,
      } as never),
      true,
    )
    expect(text!.length).toBeLessThan(200)
  })

  it("does not claim a program runs once the agent's turn has ended", () => {
    const text = closeDescription(
      terminal({ agent: { working: false }, restorable: true, busy: true } as never),
      true,
    )
    expect(text).not.toMatch(/still running/)
    expect(text).toMatch(/to History/)
  })

  it("names the program of a plain terminal", () => {
    expect(closeDescription(terminal({ process: "vim", busy: true }), true)).toBe(
      "Closing this terminal stops vim.",
    )
  })

  it("says an agent's background jobs end, plainly", () => {
    const text = closeDescription(
      terminal({
        agent: { working: false, background: { agents: 0, tasks: 1 } },
        restorable: true,
      } as never),
      true,
    )
    expect(text).toMatch(/background work/)
    expect(text).toMatch(/Restoring the terminal doesn’t restart/)
  })

  it("says nothing of a lead's team, which the dialog lists, and nothing of a lead with no reason of its own", () => {
    const lead = terminal({ agent: { working: false }, restorable: true, handle: "moth" } as never)
    expect(closeDescription(lead, true, true)).toBeNull()
  })

  it("says only a lead's own reasons", () => {
    const lead = terminal({ agent: { working: true }, restorable: true, handle: "moth" } as never)
    expect(closeDescription(lead, true, true)).toMatch(/Closing this terminal stops its turn/)
  })
})

describe("the worktrees a close leaves", () => {
  const idle = (id: string) =>
    terminal({ id, agent: { working: false }, restorable: true } as never)
  const left = (name: string): WorkLeft => ({
    root: `/work/${name}`,
    terminalId: "01",
    branch: name,
    title: `Work on ${name}`,
    holds: "2 uncommitted or untracked paths",
  })
  const dialog = () => document.querySelector<HTMLElement>("[role=alertdialog]")!
  const settle = () => act(() => vi.advanceTimersByTimeAsync(50))
  const button = (name: string) =>
    [...dialog().querySelectorAll("button")].find((item) => item.textContent === name)!
  const box = () => dialog().querySelector<HTMLInputElement>("input[type=checkbox]")!

  const show = (first: Leaves) => {
    const onConfirm = vi.fn<(scope: "terminal" | "team", trash: boolean) => void>()
    const of = (asked: TerminalMetadata | null, leaves: Leaves) =>
      createElement(CloseTerminalDialog, {
        terminal: asked,
        left: leaves,
        keepsHistory: true,
        team: null,
        teamRows: () => null,
        onConfirm,
        onCancel: () => {},
        returnFocus: () => null,
      })
    const page = render(of(idle("01"), first))
    mounted.push(page)
    return {
      onConfirm,
      next: (asked: TerminalMetadata | null, leaves: Leaves) => page.rerender(of(asked, leaves)),
    }
  }

  it("are each named with what they hold, and stay unless the person ticks the box", async () => {
    const { onConfirm } = show([left("login"), left("search")])
    await settle()
    expect(dialog().textContent).toContain("Work on login")
    expect(dialog().textContent).toContain("Work on search")
    expect(dialog().textContent).toContain("2 uncommitted or untracked paths")
    expect(box().checked).toBe(false)
    act(() => button("Close terminal").click())
    expect(onConfirm).toHaveBeenLastCalledWith("terminal", false)
  })

  it("go too once the box is ticked, and the next question starts without it", async () => {
    const { onConfirm, next } = show([left("login")])
    await settle()
    act(() => box().click())
    expect(dialog().textContent).toContain("refs/novadeck/kept/")
    act(() => button("Close terminal").click())
    expect(onConfirm).toHaveBeenLastCalledWith("terminal", true)
    next(null, [])
    next(idle("02"), [left("search")])
    await settle()
    expect(box().checked).toBe(false)
  })

  it("hold the answer until they are known, and say where they can't be", async () => {
    const { next } = show("checking")
    await settle()
    expect(button("Close terminal").disabled).toBe(true)
    expect(button("Cancel").disabled).toBe(false)
    next(idle("01"), "unknown")
    expect(button("Close terminal").disabled).toBe(false)
    expect(dialog().textContent).toContain("couldn’t check")
    expect(dialog().querySelector("input[type=checkbox]")).toBeNull()
  })

  it("show nothing where there are none", async () => {
    show([])
    await settle()
    expect(dialog().querySelector("input[type=checkbox]")).toBeNull()
  })
})
