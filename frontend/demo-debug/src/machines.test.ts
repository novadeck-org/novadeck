import type { WorkspaceAction } from "@novadeck/core/state"
import { createDemoMachineLinks, createDemoMachines } from "@novadeck/demo/machines"

import { machinesGroups } from "./machines"
import { describe, expect, it } from "./test"
import type { DemoActionContext } from "./types"

const key = { projectId: "p", workspaceSessionId: "s", terminalId: "01" }

const setup = (selected: typeof key | null = key) => {
  const machines = createDemoMachines()
  const [group] = machinesGroups({ machines })
  const dispatched: WorkspaceAction[] = []
  const notes: string[] = []
  const run = (label: string) =>
    group!.actions
      .find((action) => action.label === label)!
      .run({
        selected: () => selected ?? undefined,
        dispatch: (actions: readonly WorkspaceAction[]) => dispatched.push(...actions),
        note: (text: string) => notes.push(text),
      } as unknown as DemoActionContext)
  return { machines, run, dispatched, notes }
}

describe("the debug panel's Machines group", () => {
  it("is absent where the machines aren't the demo's", () => {
    expect(machinesGroups({})).toEqual([])
  })

  it("lists other machines, one that can't be reached, and none again", () => {
    const { machines, run } = setup()
    expect(machines.list.getSnapshot()).toEqual([])
    void run("Two other machines")
    expect(machines.list.getSnapshot().map((machine) => machine.name)).toEqual(["vps", "gpu-box"])
    void run("gpu-box can't be reached")
    expect(machines.list.getSnapshot()).toContainEqual({ name: "gpu-box", reachable: false })
    void run("No other machines")
    expect(machines.list.getSnapshot()).toEqual([])
  })

  it("moves the selected terminal to a machine, listing it where it isn't", () => {
    const { machines, run, dispatched } = setup()
    void run("Selected runs on gpu-box")
    expect(machines.list.getSnapshot()).toEqual([{ name: "gpu-box", reachable: true }])
    expect(dispatched).toEqual([
      {
        type: "terminal/update",
        target: { projectId: "p", workspaceSessionId: "s" },
        terminalId: "01",
        machine: "gpu-box",
      },
    ])
  })

  it("links vps, has it out of reach with messages waiting, and unlinks it", () => {
    const links = createDemoMachineLinks()
    const [, group] = machinesGroups({ machines: createDemoMachines(), machineLinks: links })
    expect(group?.title).toBe("Linked machines")
    const run = (label: string) =>
      void group!.actions
        .find((action) => action.label === label)!
        .run({} as unknown as DemoActionContext)
    run("vps linked")
    expect(links.list.getSnapshot()).toMatchObject([{ word: "vps", state: "connected" }])
    run("vps can't be reached, 3 messages waiting")
    expect(links.list.getSnapshot()).toMatchObject([{ state: "unreachable", waiting: 3 }])
    run("No linked machines")
    expect(links.list.getSnapshot()).toEqual([])
  })

  it("asks for a selected terminal first", () => {
    const { run, dispatched, notes } = setup(null)
    void run("Selected runs on vps")
    expect(dispatched).toEqual([])
    expect(notes).toEqual(["Select a terminal first."])
  })
})
