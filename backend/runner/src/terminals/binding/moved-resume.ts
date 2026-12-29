import { access } from "node:fs/promises"

import type { AgentName } from "@novadeck/protocol"
import { processListing, sameProcess, type Listing } from "@novadeck/terminal/pty"

import { harnesses } from "../../harnesses/registry.js"
import { alive } from "../sampling.js"
import type { AgentReport } from "../saved-terminals.js"

/** How a session comes back where not by its harness's plain resume of the one reported last. */
export type Resuming = {
  /** The command that shows it, as the harness's service still runs it. */
  readonly argv?: readonly string[]
  /** The session to resume in its place. */
  readonly session?: string
}

const exists = (path: string): Promise<boolean> =>
  access(path).then(
    () => true,
    () => false,
  )

/**
 * How `agent`'s session moved into its harness's background service (`AgentReport.job`) comes
 * back in a terminal. While the service runs it, the terminal shows it there again: it may be
 * working, or open elsewhere, and Novadeck ends nothing of the harness's. Once it doesn't, the
 * session resumes as any other, but for one that took no prompt since the move, which its
 * harness has saved nothing of: then the session it was moved from, the same conversation.
 */
export const resumeOf = async (
  agent: AgentName | undefined,
  agents: { readonly [agent in AgentName]?: AgentReport } | undefined,
  platform: NodeJS.Platform,
  listing: Listing = processListing(),
): Promise<Resuming> => {
  const report = agent && agents?.[agent]
  const said = agent && harnesses[agent].background
  if (!report?.job || !said) return {}
  const process = await said.running(report.job)
  if (process && alive(String(process.pid))) {
    // Windows lists no processes to check it by: there one that runs is taken for the session's.
    const rows = platform === "win32" ? undefined : await listing()
    if (!rows || rows.some((row) => sameProcess(row, process, platform)))
      return { argv: said.attach(report.job) }
  }
  const unsaved = report.before !== undefined && report.transcript !== undefined
  return unsaved && !(await exists(report.transcript!)) ? { session: report.before! } : {}
}
