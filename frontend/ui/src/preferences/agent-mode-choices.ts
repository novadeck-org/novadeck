import type { AgentMode } from "@novadeck/core/port"

// One way agents may work with each other, as Preferences offers it: its name, when it's the
// right pick, what agents then do, and what its map shows, read in its place.
export type AgentModeChoice = {
  readonly mode: AgentMode
  readonly label: string
  readonly lead: string
  readonly facts: readonly string[]
  readonly map: string
}

// The modes in the order Preferences offers them.
export const agentModeChoices: readonly AgentModeChoice[] = [
  {
    mode: "solo",
    label: "Solo",
    lead: "Best when you run one or two agents and steer each yourself.",
    facts: [
      "Overlaps between agents come to you.",
      "Agents answer each other, but message, open or lead an agent only when you ask.",
    ],
    map: "@owl and @fern both want port 5173, and each asks you rather than the other.",
  },
  {
    mode: "herd",
    label: "Herd",
    lead: "Best when you run several agents side by side.",
    facts: [
      "Agents settle shared files, ports and CI between them.",
      "Agents open other agents only when you ask them to or allow it. Leading, joining or closing another agent's terminal asks you first.",
    ],
    map: "Agents are linked to each other, and @owl tells @fern it holds port 5173. Nothing reaches you.",
  },
  {
    mode: "swarm",
    label: "Swarm",
    lead: "Best for a big goal you want split up and finished without managing it.",
    facts: [
      "Agents open agents for parts of a task on their own, and lead, release and close them without asking.",
      "An agent opened by another agent closes itself when it's done.",
      "Agents don't close terminals you opened.",
      "Agents make the choices you left to them instead of waiting for you.",
    ],
    map: "@owl opened @wren and @lark for parts of its task, and settles the port with @fern as a peer.",
  },
]

// The choice of a mode; Herd's for one the list lacks.
export const agentModeChoice = (mode: AgentMode): AgentModeChoice =>
  agentModeChoices.find((choice) => choice.mode === mode) ?? agentModeChoices[1]!
