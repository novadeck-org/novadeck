import type { BackendAction } from "@novadeck/core/port"
import type { Workspace } from "@novadeck/core/types"

import { approvalGroups, createDemoApprovals } from "./approvals"
import { describe, expect, it } from "./test"
import type { DemoActionContext } from "./types"

const key = (terminalId: string) => ({ projectId: "p", workspaceSessionId: "s", terminalId })
const terminal = (id: string) => ({
  id,
  state: "running",
  process: "claude",
  handle: id === "b" ? "bee" : "ay",
})
const workspace = {
  projects: [
    {
      id: "p",
      history: [{ id: "s", state: { roster: { terminals: [terminal("a"), terminal("b")] } } }],
    },
  ],
} as unknown as Workspace

const setup = () => {
  const dispatched: BackendAction[] = []
  const notes: string[] = []
  const controls = createDemoApprovals(
    () => (actions) => dispatched.push(...actions),
    () => workspace,
  )
  const [group] = approvalGroups(controls, () => workspace)
  const run = (label: string, selected = true) =>
    void group!.actions
      .find((action) => action.label === label)!
      .run({
        selected: () => (selected ? key("a") : undefined),
        note: (text: string) => void notes.push(text),
      } as unknown as DemoActionContext)
  return { controls, dispatched, notes, run }
}

describe("demo approvals", () => {
  it("leaves an answer to the person until Stop", async () => {
    const { controls, run } = setup()
    run("Answer while an agent acts")
    expect(controls.approvals.answer("approval-1", false)).toContain("press Stop")
    expect(controls.approvals.pending.getSnapshot()).toHaveLength(1)
    await controls.desktop.computer.stop()
    controls.approvals.answer("approval-1", false)
    expect(controls.approvals.pending.getSnapshot()).toHaveLength(0)
  })

  it("asks for the computer at once, and only shows the holder after Allow", async () => {
    const { controls, run } = setup()
    const { computer, computerUse } = controls.desktop
    run("Ask without a reason")
    const first = controls.approvals.pending.getSnapshot()[0]!
    expect(first).toMatchObject({
      stage: "confirm",
      action: { type: "computer" },
      from: "a",
      terminalId: "a",
    })
    expect(first.why).toBeUndefined()
    controls.approvals.answer(first.requestId, false)
    expect(computer.state.getSnapshot().holder).toBeNull()
    run("Ask to use the computer")
    controls.approvals.answer("approval-2", true)
    expect(computer.state.getSnapshot().holder).toEqual({ handle: "ay", terminalId: "a" })
    await computer.stop()
    expect(computer.state.getSnapshot().holder).toBeNull()
    expect(computerUse.enabled.getSnapshot()).toBe(true)
  })

  it("asks for the selected terminal from another one, and queues a second", () => {
    const { controls, run } = setup()
    run("Ask to close selected")
    run("Ask to close selected")
    // In the Inbox first, with a reason, as an agent's ask waits there.
    expect(controls.approvals.pending.getSnapshot()).toEqual([
      expect.objectContaining({
        requestId: "approval-1",
        from: "b",
        terminalId: "a",
        action: { type: "close" },
        stage: "ask",
        why: expect.any(String),
      }),
      expect.objectContaining({ requestId: "approval-2", stage: "ask" }),
    ])
  })

  it("raises what waits in the Inbox to the dialog, as an agent that asks again", () => {
    const { controls, run } = setup()
    run("Ask to close selected")
    run("Raise approvals to the dialog")
    expect(controls.approvals.pending.getSnapshot()).toEqual([
      expect.objectContaining({ requestId: "approval-1", stage: "confirm" }),
    ])
  })

  it("closes the terminal on a confirmation, and leaves it on a refusal", () => {
    const { controls, dispatched, run } = setup()
    run("Ask to close selected")
    controls.approvals.answer("approval-1", false)
    expect(dispatched).toEqual([])
    run("Ask to close selected")
    controls.approvals.answer("approval-2", true)
    expect(dispatched).toEqual([
      {
        type: "terminal/close",
        target: { projectId: "p", workspaceSessionId: "s" },
        terminalId: "a",
      },
    ])
    expect(controls.approvals.pending.getSnapshot()).toEqual([])
  })

  it("makes the asker the lead on a confirmed lead request, and leaves it on a refusal", () => {
    const { controls, dispatched, run } = setup()
    run("Ask to lead selected")
    expect(controls.approvals.pending.getSnapshot()).toMatchObject([
      { requestId: "approval-1", from: "b", terminalId: "a", action: { type: "lead" } },
    ])
    controls.approvals.answer("approval-1", false)
    expect(dispatched).toEqual([])
    run("Ask to lead selected")
    controls.approvals.answer("approval-2", true)
    expect(dispatched).toEqual([
      {
        type: "terminal/update",
        target: { projectId: "p", workspaceSessionId: "s" },
        terminalId: "a",
        ledBy: "b",
      },
    ])
  })

  it("asks to run a command for the selected terminal, and opens nothing in the demo", () => {
    const { controls, dispatched, run } = setup()
    run("Ask to run a command")
    expect(controls.approvals.pending.getSnapshot()).toMatchObject([
      {
        requestId: "approval-1",
        from: "a",
        terminalId: "a",
        action: { type: "run", cwd: "~/projects/billing" },
      },
    ])
    controls.approvals.answer("approval-1", true)
    expect(dispatched).toEqual([])
    expect(controls.approvals.pending.getSnapshot()).toEqual([])
  })

  it("tells whoever asked to run a command whether the person allowed it, declined, or it was taken back", () => {
    const { controls } = setup()
    const heard: boolean[] = []
    controls.askToRun(key("a"), "node dev.mjs 5173", "~/.novadeck/tour", (yes) => heard.push(yes))
    controls.askToRun(key("a"), "node dev.mjs 5173", "~/.novadeck/tour", (yes) => heard.push(yes))
    controls.askToRun(key("a"), "node dev.mjs 5173", "~/.novadeck/tour", (yes) => heard.push(yes))
    controls.approvals.answer("approval-1", true)
    controls.approvals.answer("approval-2", false)
    controls.withdraw()
    expect(heard).toEqual([true, false, false])
  })

  it("asks to take the selected terminal's worktree, and changes nothing in the demo", () => {
    const { controls, dispatched, run } = setup()
    run("Ask to take selected's worktree")
    expect(controls.approvals.pending.getSnapshot()).toMatchObject([
      {
        requestId: "approval-1",
        from: "b",
        terminalId: "a",
        action: { type: "take", branch: "feat/billing-events" },
      },
    ])
    controls.approvals.answer("approval-1", true)
    expect(dispatched).toEqual([])
    expect(controls.approvals.pending.getSnapshot()).toEqual([])
  })

  it("asks to join the selected terminal's team, which makes it the asker's lead on a yes", () => {
    const { controls, dispatched, run } = setup()
    run("Ask to join selected's team")
    expect(controls.approvals.pending.getSnapshot()).toMatchObject([
      { from: "b", terminalId: "a", action: { type: "join", message: expect.any(String) } },
    ])
    controls.approvals.answer("approval-1", false)
    expect(dispatched).toEqual([])
    run("Ask to join selected's team")
    controls.approvals.answer("approval-2", true)
    expect(dispatched).toEqual([
      {
        type: "terminal/update",
        target: { projectId: "p", workspaceSessionId: "s" },
        terminalId: "b",
        ledBy: "a",
      },
    ])
  })

  it("asks to leave the selected terminal's team, which ends the asker's lead on a yes", () => {
    const { controls, dispatched, run } = setup()
    run("Ask to leave selected's team")
    expect(controls.approvals.pending.getSnapshot()).toMatchObject([
      { from: "b", terminalId: "a", action: { type: "leave" } },
    ])
    controls.approvals.answer("approval-1", true)
    expect(dispatched).toEqual([
      {
        type: "terminal/update",
        target: { projectId: "p", workspaceSessionId: "s" },
        terminalId: "b",
        ledBy: null,
      },
    ])
  })

  it("asks to hand its team to the selected terminal, which leads the asker on a yes", () => {
    const { controls, dispatched, run } = setup()
    run("Ask to hand its team to selected")
    expect(controls.approvals.pending.getSnapshot()).toMatchObject([
      { from: "b", terminalId: "a", action: { type: "hand" } },
    ])
    controls.approvals.answer("approval-1", true)
    expect(dispatched).toEqual([
      {
        type: "terminal/update",
        target: { projectId: "p", workspaceSessionId: "s" },
        terminalId: "b",
        ledBy: "a",
      },
    ])
  })

  it("asks for something only a newer Novadeck knows, which a yes or no leaves as it is", () => {
    const { controls, dispatched, run } = setup()
    run("Ask for something newer")
    expect(controls.approvals.pending.getSnapshot()).toMatchObject([
      { from: "b", terminalId: "a", action: { type: "newer" } },
    ])
    controls.approvals.answer("approval-1", true)
    expect(controls.approvals.pending.getSnapshot()).toEqual([])
    expect(dispatched).toEqual([])
  })

  it("ends a lead when the person releases the terminal", () => {
    const { controls, dispatched } = setup()
    controls.release(key("a"))
    expect(dispatched).toEqual([
      {
        type: "terminal/update",
        target: { projectId: "p", workspaceSessionId: "s" },
        terminalId: "a",
        ledBy: null,
      },
    ])
  })

  it("takes the approvals back", () => {
    const { controls, run } = setup()
    run("Ask to close selected")
    run("Withdraw approvals")
    expect(controls.approvals.pending.getSnapshot()).toEqual([])
  })

  it("says what it needs when no terminal is selected", () => {
    const { notes, run } = setup()
    run("Ask to close selected", false)
    expect(notes).toEqual(["Select a terminal first."])
  })
})
