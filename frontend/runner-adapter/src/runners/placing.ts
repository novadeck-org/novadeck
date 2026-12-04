import type { Machine, MachinePlacing } from "@novadeck/core/machines"
import type { Store } from "@novadeck/core/store"
import { hasCode, type Runner } from "@novadeck/runner-client"

import type { GrowingBackend } from "./composite"

// Putting things on a machine this frontend follows (architecture/multi-runner-frontend.md, 5,
// "Putting things on a machine"; step 3.7): a new project, made on that machine's runner in the
// folder typed, and its harnesses' installs.

export type PlacingOptions = {
  readonly composite: Pick<GrowingBackend, "projectOf" | "place" | "backendOf">
  // The machines followed and reached now: each one's id and runner.
  readonly reached: () => readonly {
    readonly id: string
    readonly runner: Pick<Runner, "projects">
  }[]
  // The machines followed, for their words.
  readonly machines: Store<readonly Machine[]>
}

export const machinePlacing = ({
  composite,
  reached,
  machines,
}: PlacingOptions): MachinePlacing => ({
  projectOf: composite.projectOf,
  // The project is made on that machine's runner first: one refused there (a folder it doesn't
  // have) is never listed. The page then adds it, and the backend's own create finds it made
  // (CONFLICT, which it takes as done).
  place: async (project, machine) => {
    const word = machines.getSnapshot().find(({ id }) => id === machine)?.word ?? "that machine"
    const unreached = `Novadeck can't reach ${word} now. Try again once it can.`
    const there = reached().find(({ id }) => id === machine)
    if (there === undefined) throw new Error(unreached)
    try {
      await there.runner.projects.create({
        id: project.id,
        name: project.name,
        cwd: project.directory,
      })
    } catch (error) {
      if (hasCode(error, "INVALID_DIRECTORY"))
        throw new Error(`There's no folder ${project.directory} on ${word}. Check the path.`, {
          cause: error,
        })
      // A link down, or closing as the runner restarts.
      if (hasCode(error, "DISCONNECTED", "CLOSING", "CLOSED"))
        throw new Error(unreached, { cause: error })
      const why = error instanceof Error ? ` ${error.message}` : ""
      throw new Error(`${word} didn't open that folder.${why}`, { cause: error })
    }
    // Made there, then its link dropped: it joins the page once that machine is back.
    if (!composite.place(project.id, machine))
      throw new Error(
        `${word} dropped as the project opened. It shows up here once ${word} is back.`,
      )
  },
  agents: (machine) => composite.backendOf(machine)?.agents,
})
