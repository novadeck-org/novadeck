import type { Machine } from "@novadeck/core/machines"
import type { Backend } from "@novadeck/core/port"
import { demoVps, isDemoMachineLinks, isDemoMachines } from "@novadeck/demo/machines"

import { sessionTarget } from "./terminals"
import type { DemoActionContext, DemoActionGroup } from "./types"

const vps: Machine = { name: "vps", reachable: true }
const gpuBox: Machine = { name: "gpu-box", reachable: true }

// The panel's groups for other machines: those a terminal can run on, and the linked runners.
export const machinesGroups = (
  backend: Partial<Pick<Backend, "machines" | "machineLinks">>,
): readonly DemoActionGroup[] => [...otherMachinesGroups(backend), ...linkedMachinesGroups(backend)]

// The panel's Linked machines group: the runners this one is linked to, as Preferences >
// Machines lists them once Experimental and its Machines switch are on.
const linkedMachinesGroups = (
  backend: Partial<Pick<Backend, "machineLinks">>,
): readonly DemoActionGroup[] => {
  const links = isDemoMachineLinks(backend.machineLinks) ? backend.machineLinks : undefined
  if (!links) return []
  return [
    {
      section: "App",
      title: "Linked machines",
      actions: [
        {
          label: "vps linked",
          hint: 'Preferences > Machines (Experimental, Machines on) lists vps: "Connected · Dialled at wss://vps.example/api/link"',
          run: () => links.set([demoVps]),
        },
        {
          label: "vps can't be reached, 3 messages waiting",
          hint: "vps's row says \"Can't be reached · 3 messages waiting · Dialled at …\": messages this runner's agents sent its agents, kept until it accepts them",
          run: () => links.set([{ ...demoVps, state: "unreachable", waiting: 3 }]),
        },
        {
          label: "No linked machines",
          hint: 'Preferences > Machines says "No machine is linked yet."',
          run: () => links.set([]),
        },
      ],
    },
  ]
}

// The panel's Machines group: other machines a project's terminals can run on, which no runner
// offers yet. Listing some gives "+ Terminal" its menu of them; a terminal opened from it, or one
// the panel moves there, carries a server in its icon's corner and says so in its header.
const otherMachinesGroups = (
  backend: Partial<Pick<Backend, "machines">>,
): readonly DemoActionGroup[] => {
  const machines = isDemoMachines(backend.machines) ? backend.machines : undefined
  if (!machines) return []
  // The selected terminal as running on `machine`, a display-only fixture: the demo runs it here.
  const runOn = (machine: string) => (context: DemoActionContext) => {
    const key = context.selected()
    if (!key) return context.note("Select a terminal first.")
    const listed = machines.list.getSnapshot()
    if (!listed.some((each) => each.name === machine))
      machines.set([...listed, machine === vps.name ? vps : gpuBox])
    context.dispatch?.([
      { type: "terminal/update", target: sessionTarget(key), terminalId: key.terminalId, machine },
    ])
  }
  return [
    {
      section: "App",
      title: "Machines",
      actions: [
        {
          label: "One other machine",
          hint: '"+ Terminal" gets a ⌄ beside it: New terminal on laptop (this computer) or vps; vps opens one whose icon has a server in its corner and whose header says "on vps"',
          run: () => machines.set([vps]),
        },
        {
          label: "Two other machines",
          hint: "The ⌄ menu lists laptop, vps and gpu-box; Ctrl Shift T's keys sit on the row it opens on: the selected terminal's machine",
          run: () => machines.set([vps, gpuBox]),
        },
        {
          label: "gpu-box can't be reached",
          hint: 'gpu-box\'s row in the ⌄ menu is greyed out with "can\'t reach"; its terminals\' icons dim, their server and "on gpu-box" turn the warning ink',
          run: () => machines.set([vps, { ...gpuBox, reachable: false }]),
        },
        {
          label: "No other machines",
          hint: '"+ Terminal" alone, as on every runner yet; terminals the panel moved keep their server, dimmed',
          run: () => machines.set([]),
        },
        {
          label: "Selected runs on vps",
          hint: 'The selected tab\'s icon gets a server in its corner, its header says "on vps", and a new terminal opens beside it on vps',
          run: runOn(vps.name),
        },
        {
          label: "Selected runs on gpu-box",
          hint: 'As on vps, for gpu-box; with gpu-box unreachable its icon dims and "on gpu-box" turns the warning ink',
          run: runOn(gpuBox.name),
        },
      ],
    },
  ]
}
