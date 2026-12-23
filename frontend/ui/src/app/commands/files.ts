import { activeProject } from "@novadeck/core/state"
import type { Workspace, WorkspaceState, WorkspaceTarget } from "@novadeck/core/types"

import { currentContext, currentTarget } from "../selectors"
import type { CommandContext } from "./context"
import { shellEdits } from "./shell"

export type FileCommands = {
  // Opens a folder of the active project, by its path from the project's root, in the pane of the
  // selected terminal (the session's first when a window is selected): listed there as a folder
  // item, read-only. Rejects when the backend can't open it, or the session has no terminal.
  readonly openFolderInPane: (path: string) => Promise<void>
  // Opens a file of the active project, by its path from the project's root, in the
  // session's project window: re-pointed to it when it is open, made when it is not, and
  // selected, with or without a terminal. Nothing happens where the backend can't open
  // files there. Rejects when the backend can't open the file. With `preview` the window shows
  // the file as it would be once the agents' work merges onto main, which starts over (everyone
  // merged) each time; without, as it is in main.
  // A file main lacks (an agent added it) opens at `copy` instead, an absolute path of an agent's
  // own copy, which `openInProject` takes wherever it is.
  // With `keep`, a preview of the file the window already previews goes on as it was rather than
  // starting over, as when the person clicks its row again.
  readonly openProjectFile: (
    path: string,
    options?: {
      readonly preview?: boolean
      readonly copy?: string | undefined
      readonly keep?: boolean
    },
  ) => Promise<void>
}

type SourceDependencies = {
  readonly markCreated: (created: { readonly context: string; readonly id: string }) => void
  readonly pulse: () => void
}

// The path of a file from a project's directory, in the separator the directory is written in;
// one absolute already, as a document's link gives, is itself.
export const absolutePath = (directory: string, path: string): string => {
  if (/^(?:~?[\\/]|[a-z]:[\\/])/i.test(path)) return path
  const windows = directory.includes("\\") && !directory.includes("/")
  const base = directory.replace(/[\\/]+$/, "")
  return windows ? `${base}\\${path.replaceAll("/", "\\")}` : `${base}/${path}`
}

const sessionState = (workspace: Workspace, target: WorkspaceTarget): WorkspaceState | undefined =>
  workspace.projects
    .find((project) => project.id === target.projectId)
    ?.history.find((session) => session.id === target.workspaceSessionId)?.state

export const createFileCommands = (
  { workspace, navigation, effects, companions, ui }: CommandContext,
  { markCreated, pulse }: SourceDependencies,
): FileCommands => ({
  openFolderInPane: async (path) => {
    const attach = companions?.attach
    if (!attach) return
    const before = workspace.getSnapshot()
    const target = currentTarget(before)
    const state = sessionState(before, target)
    const terminal =
      state?.roster.terminals.find((each) => each.id === state.selected) ??
      state?.roster.terminals[0]
    if (!terminal) throw new Error("There is no terminal to show the folder beside")
    await attach(target, terminal.id, absolutePath(activeProject(before)!.directory, path))
    // A phone's sidebar makes way for what it opened, as for a terminal picked in it.
    shellEdits({ ui }).set("sidebar", false)
    // The item opens on the terminal's bar as the backend reports it; the person sees it there.
    if (state?.selected !== terminal.id)
      navigation.navigateWorkspace([{ type: "terminal/select", target, terminalId: terminal.id }])
  },
  openProjectFile: async (path, options) => {
    const open = companions?.openInProject
    if (!open) return
    const before = workspace.getSnapshot()
    const target = currentTarget(before)
    const known = sessionState(before, target)?.roster.windows
    const had = known?.find((each) => each.home === "project")
    const asked = effects.newId()
    let backed = false
    const { item, window } = await open(
      target,
      absolutePath(activeProject(before)!.directory, path),
      asked,
    ).catch((error: unknown) => {
      // Main has no such file: an agent's copy of it stands behind the window.
      if (options?.copy === undefined) throw error
      backed = true
      return open(target, options.copy, asked)
    })
    const snapshot = workspace.getSnapshot()
    const state = sessionState(snapshot, target)
    // The person closed the window meanwhile, and the backend's close, queued behind this
    // open, removes it again: it isn't brought back to be selected and removed. A window the
    // backend made anew, as when another client closed that one, is a different window.
    if (had && window.id === had.id && !state?.roster.windows.some((each) => each.id === had.id))
      return
    // Whether the window previews the file or shows main's copy, kept by the session.
    const context = `${target.projectId}/${target.workspaceSessionId}`
    ui.update((now) => {
      const { [context]: was, ...rest } = now.filePreviews
      const same = options?.keep && was?.path === path && was.itemId === item.id
      return {
        ...now,
        filePreviews: options?.preview
          ? {
              ...rest,
              [context]: same
                ? was
                : {
                    itemId: item.id,
                    projectId: target.projectId,
                    path,
                    backed,
                    opened: effects.newId(),
                  },
            }
          : rest,
      }
    })
    // Made by this open, not by what the watch reported first: whichever came first, it is
    // placed the same. It is the window this open asked for the id of; where two opens began
    // with no window, the second is answered with the first's.
    const made = window.id === asked
    // The person may have moved on while the backend read the file. The window belongs to the
    // session it was opened for: it goes there, and only if they are still in it is it
    // selected, placed beside what they have selected, and pulsed.
    const now = currentTarget(snapshot)
    if (
      now.projectId !== target.projectId ||
      now.workspaceSessionId !== target.workspaceSessionId
    ) {
      workspace.dispatch({
        type: "project/open",
        target,
        item,
        window,
        made,
      })
      return
    }
    // A new window goes where an undocked one would: beside the selected tile, compactly.
    if (made) markCreated({ context: currentContext(snapshot), id: window.id })
    // The person stays in the panel they opened it from; a phone's sidebar makes way for the file,
    // as for a terminal picked in it.
    shellEdits({ ui }).set("sidebar", false)
    navigation.navigateWorkspace([
      {
        type: "project/open",
        target,
        item,
        window,
        made,
      },
    ])
    pulse()
  },
})
