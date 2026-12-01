import type { TerminalChange, TerminalSummary } from "@novadeck/protocol"

/** What `watchAgentRan` reads of a terminal change: `terminals.watch`'s, or as little as that. */
export type AgentRanChange =
  | {
      readonly type: "changed"
      readonly terminal: Pick<TerminalSummary, "id" | "cwd" | "agentRan" | "agent" | "ready">
    }
  | Exclude<TerminalChange, { readonly type: "changed" }>

/**
 * Whether an agent has run in the terminal: one reported a session there (`agentRan`, `agent`),
 * or its own prompt showed with Novadeck's hooks running for it (`ready`), as Codex and
 * Antigravity report a session only with their first prompt. Every harness says one of these.
 */
export const agentRanIn = (
  terminal: Pick<TerminalSummary, "agentRan" | "agent" | "ready">,
): boolean => terminal.agentRan || terminal.agent !== null || terminal.ready !== null

/**
 * Tells once that an agent has run in a folder that isn't `skipped` (the tour's, whose agents
 * Novadeck runs on its own): at once where History keeps a terminal an agent ran in
 * (`closedAgentFolders`), as a copy used before this build closed them; else on the first
 * terminal listed or changed with one, a terminal kept from an earlier run counting as soon as
 * it is listed. It stops following the terminals once it told.
 */
export const watchAgentRan = async (
  changes: AsyncIterable<AgentRanChange>,
  tell: () => void,
  {
    skipped = () => false,
    closedAgentFolders = () => [],
  }: {
    readonly skipped?: (folder: string) => boolean
    readonly closedAgentFolders?: () => readonly string[]
  } = {},
): Promise<void> => {
  if (closedAgentFolders().some((folder) => !skipped(folder))) {
    tell()
    return
  }
  for await (const change of changes) {
    if (change.type !== "changed") continue
    const { terminal } = change
    if (agentRanIn(terminal) && !skipped(terminal.cwd)) {
      tell()
      return
    }
  }
}
