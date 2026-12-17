import type { WorkspaceAction } from "@novadeck/core/state"
import {
  createDemoMachineLinks,
  createDemoMachines,
  demoGpuBox,
  demoLaptop,
  demoVpsMachine,
} from "@novadeck/demo/machines"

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
  it("reaches host capacity, new-address limits, and both relay update states", () => {
    const links = createDemoMachineLinks()
    const group = machinesGroups({ machineLinks: links }).find(
      (candidate) => candidate.title === "Connect a device",
    )!
    const run = (label: string) =>
      void group.actions.find((action) => action.label === label)!.run({} as DemoActionContext)
    run("Tunnel: address full")
    expect(links.tunnel.view.getSnapshot()).toMatchObject({ reason: "slot-full", connected: false })
    run("Tunnel: relay takes no new addresses")
    expect(links.tunnel.view.getSnapshot()).toMatchObject({ reason: "full" })
    run("Tunnel: older relay, awaiting admission")
    expect(links.tunnel.view.getSnapshot()).toMatchObject({
      connected: false,
      reason: "update-relay",
    })
    expect(links.tunnel.view.getSnapshot()).not.toHaveProperty("relayProtocol")
    run("Tunnel: unknown relay protocol")
    expect(links.tunnel.view.getSnapshot()).toMatchObject({ relayProtocol: "unknown" })
  })

  it("is absent where the machines aren't the demo's", () => {
    expect(machinesGroups({})).toEqual([])
  })

  it("lists this machine and others, one that can't be reached, and none again", () => {
    const { machines, run } = setup()
    expect(machines.here).toBe(demoLaptop.id)
    expect(machines.list.getSnapshot()).toEqual([])
    void run("Two other machines")
    expect(machines.list.getSnapshot().map((machine) => machine.word)).toEqual([
      "laptop",
      "vps",
      "gpu-box",
    ])
    void run("gpu-box can't be reached")
    expect(machines.list.getSnapshot()).toContainEqual({ ...demoGpuBox, state: "unreachable" })
    void run("vps needs an update")
    expect(machines.list.getSnapshot()).toContainEqual({
      ...demoVpsMachine,
      state: "incompatible",
      update: "there",
    })
    void run("No other machines")
    expect(machines.list.getSnapshot()).toEqual([])
  })

  it("moves the selected terminal to a machine by its id, listing it where it isn't", () => {
    const { machines, run, dispatched } = setup()
    void run("Selected runs on gpu-box")
    expect(machines.list.getSnapshot()).toEqual([demoLaptop, demoGpuBox])
    expect(dispatched).toEqual([
      {
        type: "terminal/update",
        target: { projectId: "p", workspaceSessionId: "s" },
        terminalId: "01",
        machine: demoGpuBox.id,
      },
    ])
  })

  it("lists vps's kept projects while it can't be reached, and takes them away once it's back", () => {
    const { machines, run, dispatched } = setup()
    void run("vps away, with its projects")
    expect(machines.list.getSnapshot()).toEqual([
      demoLaptop,
      { ...demoVpsMachine, state: "unreachable" },
    ])
    expect(dispatched).toEqual([
      {
        type: "machine/away",
        machine: demoVpsMachine.id,
        projects: [
          { id: "demo-away-api", name: "api" },
          { id: "demo-away-web", name: "web" },
        ],
      },
    ])
    void run("vps back")
    expect(machines.list.getSnapshot()).toEqual([demoLaptop, demoVpsMachine])
    expect(dispatched.at(-1)).toEqual({
      type: "machine/away",
      machine: demoVpsMachine.id,
      projects: [],
    })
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

  it("has this window follow the machines or not, as one Machines came on in after it opened", () => {
    const machines = createDemoMachines()
    const [, group] = machinesGroups({ machines, machineLinks: createDemoMachineLinks() })
    const notes: string[] = []
    const run = () =>
      group!.actions
        .find((action) => action.label === "Machines on after this window opened")!
        .run({ note: (text: string) => notes.push(text) } as unknown as DemoActionContext)
    expect(machines.follow).toBeDefined()
    void run()
    expect(machines.follow).toBeUndefined()
    void run()
    expect(machines.follow).toBeDefined()
    expect(notes).toEqual([
      "This window opened before Machines came on.",
      "This window follows the machines again.",
    ])
  })

  it("asks for a selected terminal first", () => {
    const { run, dispatched, notes } = setup(null)
    void run("Selected runs on vps")
    expect(dispatched).toEqual([])
    expect(notes).toEqual(["Select a terminal first."])
  })
})

describe("the Machine sharing debug scenes", () => {
  it("makes every new machine-list review reachable without changing legacy defaults", () => {
    const links = createDemoMachineLinks()
    const machines = createDemoMachines()
    const group = machinesGroups({ machines, machineLinks: links }).find(
      (g) => g.title === "Machine sharing",
    )!
    expect(links.pool!.getSnapshot()?.members).toEqual([])
    expect(group.actions.map((a) => a.label)).toEqual([
      "Healthy direct and indirect list",
      "Join: this machine has phones",
      "Join: invited machine has phones",
      "Machine needs an update",
      "All sharing exceptions",
      "Confirmation waiting",
      "Remove an indirect machine",
      "Remove splits both sides",
      "Forget: Leave out and away",
    ])
    for (const action of group.actions) {
      void action.run({} as DemoActionContext)
      expect(links.pool!.getSnapshot()).not.toBeNull()
      expect(machines.list.getSnapshot().length).toBeGreaterThan(0)
    }
    expect(links.tunnel.view.getSnapshot()).toMatchObject({ connected: true, phones: 3 })
  })
})
