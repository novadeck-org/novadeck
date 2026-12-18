import type { FilesState } from "@novadeck/core/files"
import { createStore } from "@novadeck/core/store"
import type { WorkspaceSession } from "@novadeck/core/types"
import type { Work, WorksState } from "@novadeck/core/works"

import { projectPath, type Owner } from "../sidebar/files-works"
import { absolutePath } from "./commands/files"

// What the Files panel and the file preview share of the backend's files and works.

// Every terminal in the sessions that has a handle, by id: its handle, and the file its
// running agent's turn wrote last.
export const ownersOf = (sessions: readonly WorkspaceSession[]): ReadonlyMap<string, Owner> =>
  new Map(
    sessions.flatMap((session) =>
      session.state.roster.terminals.flatMap((terminal) =>
        terminal.handle
          ? [
              [
                terminal.id,
                {
                  handle: terminal.handle,
                  wrote: terminal.state === "running" ? terminal.agent?.wrote : undefined,
                },
              ] as const,
            ]
          : [],
      ),
    ),
  )

export const sameOwners = (a: ReadonlyMap<string, Owner>, b: ReadonlyMap<string, Owner>): boolean =>
  a.size === b.size &&
  [...a].every(([id, owner]) => {
    const other = b.get(id)
    return other?.handle === owner.handle && other.wrote === owner.wrote
  })

// What a backend that reads no files has in its place; its panel isn't drawn.
export const noFiles = createStore<FilesState>({ projects: {} })

// What a backend without works reads in its place; its panel isn't drawn.
export const noWorks = createStore<WorksState>({ works: [], synced: true, reported: true })

export const sameWorks = (a: readonly Work[], b: readonly Work[]): boolean =>
  a.length === b.length && a.every((work, index) => Object.is(work, b[index]))

const at = (work: Work, file: string): string | undefined => projectPath(work.folder!, file)

// The files of the project's works that a preview of `path` (from the project's folder) is made
// of: those at the path itself, those renamed to it or away from it, and, where a work renamed
// another file to it, the changes of other works to that old file.
export const previewFiles = (
  works: readonly Work[],
  projectId: string,
  path: string,
): readonly { readonly work: Work; readonly file: Work["files"][number] }[] => {
  const mine = works.filter((work) => work.projectId === projectId && work.folder !== undefined)
  const names = new Set([path])
  for (const work of mine)
    for (const file of work.files)
      if (file.status === "renamed" && file.from !== undefined && at(work, file.path) === path) {
        const old = at(work, file.from)
        if (old !== undefined) names.add(old)
      }
  return mine.flatMap((work) =>
    work.files.flatMap((file) => {
      const named = at(work, file.path)
      const from =
        file.status === "renamed" && file.from !== undefined ? at(work, file.from) : undefined
      return (named !== undefined && names.has(named)) || from === path ? [{ work, file }] : []
    }),
  )
}

// A file or folder main lacks: the absolute path in the worktree that last wrote the
// file, or last wrote a file under the folder.
export const copyOf = (
  works: readonly Work[],
  projectId: string,
  path: string,
  kind: "file" | "folder" = "file",
): string | undefined => {
  const copies = works.flatMap((work) =>
    work.projectId === projectId && work.folder !== undefined
      ? work.files.flatMap((file) => {
          if (file.status === "deleted") return []
          const name = at(work, file.path)
          if (name === undefined) return []
          if (kind === "file" ? name !== path : !name.startsWith(`${path}/`)) return []
          // Strip the same tail from the repository path, which can start elsewhere.
          const full = absolutePath(work.root, file.path)
          const end = full.length - (name.length - path.length)
          if (end < work.root.length) return []
          return [{ at: file.changedAt, path: full.slice(0, end) }]
        })
      : [],
  )
  return copies.toSorted((a, b) => b.at - a.at)[0]?.path
}
