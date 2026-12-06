import { randomUUID } from "node:crypto"

import type { TerminalRequest } from "@novadeck/protocol"

import type { Terminals } from "./manager.js"
import type { TerminalOptions } from "./options.js"

/** Where a terminal's create runs: within its project's, so a removal waits for it. */
export type CreatingIn = NonNullable<TerminalOptions["creatingIn"]>

/**
 * Makes the terminal for an agent's request while no client follows, as the client's create
 * would, under `owner`, the runner's own name for the request, as a sleeper's wake does: the
 * terminal takes its opener, and a client that follows later shows it.
 */
export const openAlone = async (
  terminals: Pick<Terminals, "create" | "release">,
  creatingIn: CreatingIn,
  request: TerminalRequest,
  owner: string,
): Promise<void> => {
  const { sessionId, cwd, command, requestId } = request
  const create = () =>
    terminals.create(
      { id: randomUUID(), sessionId, cwd, cols: 80, rows: 24, requestId, command },
      owner,
    )
  try {
    await creatingIn(sessionId, create)
  } finally {
    terminals.release(owner)
  }
}
