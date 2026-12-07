import { existsSync } from "node:fs"

import type { Record } from "./record.js"

/**
 * Directory reports from a shell whose startup command still waits in its file. The shell's
 * integration reports no prompt before it takes the command, and says when it does (the
 * terminal's `taken`), so a report before that is another's: fish 4's own at its first prompt,
 * vte.sh's from bash's and zsh's, or a terminal's snippet's, each sent ahead of the
 * integration's resume. Taken for the prompt, it cancelled the command before the shell read
 * it, and the agent the terminal was opened for never started.
 *
 * A shell that never takes it, as one whose integration never loaded (a `.bashrc` that `exec`s
 * another shell), would wait for good, though: once `waitMs()` passes with the command still in
 * its file, the last report held goes through, and the terminal is a plain shell, as before.
 */
export class EarlyReports {
  private readonly held = new WeakMap<object, () => void>()

  constructor(private readonly waitMs: () => number) {}

  /** Whether `record`'s report waits: `report` is then called later, if it still applies. */
  hold(record: Pick<Record, "startupRuns" | "resumeFile">, report: () => void): boolean {
    if (!record.startupRuns || record.resumeFile === undefined) return false
    const waiting = this.held.has(record)
    this.held.set(record, report)
    if (!waiting)
      setTimeout(() => {
        const last = this.held.get(record)
        this.held.delete(record)
        const file = record.resumeFile
        if (last && record.startupRuns && file !== undefined && existsSync(file)) last()
      }, this.waitMs()).unref()
    return true
  }
}
