import type { TerminalChange, TerminalSummary } from "@novadeck/protocol"

/** What `watchAgentRan` reads of a terminal change: `terminals.watch`'s, or as little as that. */
export type AgentRanChange =
  | {
      readonly type: "changed"
      readonly terminal: Pick<TerminalSummary, "id" | "agentRan" | "agent" | "ready">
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
 * Follows the terminals until an agent has run in one that isn't `skipped` (the tour's, whose
 * agent Novadeck runs on its own), then tells it once and stops following. A terminal kept
 * from an earlier run, whose agent ran then, counts as soon as it is listed.
 */
export const watchAgentRan = async (
  changes: AsyncIterable<AgentRanChange>,
  tell: () => void,
  skipped: (terminalId: string) => boolean = () => false,
): Promise<void> => {
  for await (const change of changes) {
    if (change.type !== "changed") continue
    const { terminal } = change
    if (agentRanIn(terminal) && !skipped(terminal.id)) {
      tell()
      return
    }
  }
}
