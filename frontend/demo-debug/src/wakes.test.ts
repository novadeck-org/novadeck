import type { BackendAction } from "@novadeck/core/port"
import type { Workspace } from "@novadeck/core/types"
import { vi } from "vitest"

import { describe, expect, it } from "./test"
import type { DemoActionContext } from "./types"
import { createDemoWakes, wakeGroups } from "./wakes"

const key = (terminalId: string) => ({ projectId: "p", workspaceSessionId: "s", terminalId })
const terminal = (id: string) => ({ id, state: "running", process: "claude", handle: id })
const workspaceOf = (...ids: string[]) =>
  ({
    projects: [
      { id: "p", history: [{ id: "s", state: { roster: { terminals: ids.map(terminal) } } }] },
    ],
  }) as unknown as Workspace

const setup = (...ids: string[]) => {
  const dispatched: BackendAction[] = []
  const notes: string[] = []
  const controls = createDemoWakes(() => (actions) => dispatched.push(...actions))
  const [group] = wakeGroups(controls, () => workspaceOf(...ids))
  const run = (label: string, selected = true) =>
    void group!.actions
      .find((action) => action.label === label)!
      .run({
        selected: () => (selected ? key("a") : undefined),
        note: (text: string) => void notes.push(text),
      } as unknown as DemoActionContext)
  const pending = () => controls.wakes.pending.getSnapshot()
  return { controls, dispatched, notes, pending, run }
}

describe("demo wakes", () => {
  it("asks about the selected terminal's agent, and leaves it asleep", () => {
    const { controls, dispatched, pending, run } = setup("a", "b")
    run("Ask to wake selected")
    expect(pending()).toEqual([{ terminalId: "a", why: "running" }])
    const asked = dispatched.length
    expect(asked).toBeGreaterThan(0)
    controls.wakes.answer(["a"], false)
    expect(pending()).toEqual([])
    expect(dispatched).toHaveLength(asked)
  })

  it("asks about three at most, and starts those woken", () => {
    vi.useFakeTimers()
    try {
      const { controls, dispatched, pending, run } = setup("a", "b", "c", "d")
      run("Ask to wake several")
      expect(pending().map(({ terminalId }) => terminalId)).toEqual(["a", "b", "c"])
      const asked = dispatched.length
      controls.wakes.answer(["a", "b"], true)
      expect(pending().map(({ terminalId }) => terminalId)).toEqual(["c"])
      const started = dispatched.length
      expect(started).toBeGreaterThan(asked)
      vi.runAllTimers()
      expect(dispatched.length).toBeGreaterThan(started)
    } finally {
      vi.useRealTimers()
    }
  })

  it("says what is missing where it can't ask", () => {
    const { notes, pending, run } = setup("a")
    run("Ask to wake selected", false)
    run("Ask to wake several")
    expect(notes).toEqual(["Select a terminal first.", "Add a second terminal first."])
    expect(pending()).toEqual([])
  })
})
