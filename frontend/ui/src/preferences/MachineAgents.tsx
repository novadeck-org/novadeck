import type { AgentName } from "@novadeck/core/harnesses"
import type { Backend } from "@novadeck/core/port"
import { useEffect, useSyncExternalStore } from "react"

import { AddonFailure } from "./addon-parts"
import { AgentSwitches } from "./AgentSwitches"

// Another machine's harnesses, as Preferences > Agents groups them by machine
// (architecture/multi-runner-frontend.md, 3 and 5): what is installed and connected there, and
// installing one there, in a terminal of a project on it.
export type MachineAgents = {
  readonly id: string
  readonly word: string
  readonly agents: NonNullable<Backend["agents"]>
  // Absent where an install can't run there now: it has no project for its terminal.
  readonly onInstall?: ((agent: AgentName, command: string) => void) | undefined
  readonly installing: ReadonlySet<AgentName>
  // Why the last install of an agent there didn't end with it installed and connected.
  readonly failures?: ReadonlyMap<AgentName, string>
}

// What the machine's group says under its title.
export const machineAgentsNote = ({ word, onInstall }: MachineAgents): string =>
  onInstall
    ? `The agents installed on ${word}, which its terminals run. An install opens its terminal there.`
    : `The agents installed on ${word}, which its terminals run. To install one there, open a folder on ${word} first: its installer runs in a project there.`

// The machine's harnesses, looked at again as the page opens, as this computer's are.
export const MachineAgentSwitches = ({
  machine,
}: {
  readonly machine: MachineAgents
}): React.JSX.Element => {
  const { agents } = machine
  const list = useSyncExternalStore(agents.state.subscribe, agents.state.getSnapshot)
  const { refresh } = agents
  useEffect(() => {
    void refresh().catch(() => {})
  }, [refresh])
  return (
    <>
      <AgentSwitches
        agents={list}
        onChange={agents.set}
        onInstall={machine.onInstall}
        installing={machine.installing}
        idPrefix={`agent-on-${machine.id}`}
        listLabel={`Agents on ${machine.word}`}
      />
      {[...(machine.failures ?? [])].map(([agent, why]) => (
        <AddonFailure key={agent}>{why}</AddonFailure>
      ))}
    </>
  )
}
