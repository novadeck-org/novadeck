import type { Tile } from "@novadeck/core/types"

import { isProjectWindow } from "../../terminals/project-window"
import {
  beginRename,
  changeDraft,
  endRename,
  renameAction,
  type RenameSession,
} from "../../terminals/rename-state"
import { currentContext, currentState, currentTarget, shownView } from "../selectors"
import type { CommandContext } from "./context"

export type RenameCommands = {
  // Saves any other rename in progress first. The project window takes none: its file names it.
  readonly startRename: (terminal: Tile, origin: RenameSession["origin"]) => void
  readonly changeRenameDraft: (id: string, draft: string) => void
  readonly saveRename: (id: string) => void
  readonly cancelRename: (id: string) => void
  readonly finishRename: (rename: RenameSession, save: boolean) => void
  // Hands a terminal's name back to the backend, calling off any rename of it in
  // progress; nothing where the backend can't.
  readonly resetTitle: (id: string) => void
  // The rename in progress in the current session, if any.
  readonly activeRename: () => RenameSession | null
}

export const createRenameCommands = ({
  ui,
  workspace,
  resetTitle,
  effects,
}: Pick<CommandContext, "ui" | "workspace" | "resetTitle" | "effects">): RenameCommands => {
  let request = 0
  const setRename = (change: (rename: RenameSession | null) => RenameSession | null): void =>
    void ui.update((state) => {
      const rename = change(state.rename)
      return rename === state.rename ? state : { ...state, rename }
    })
  const activeRename = (): RenameSession | null => {
    const { rename } = ui.getSnapshot()
    return rename?.context === currentContext(workspace.getSnapshot()) ? rename : null
  }
  const finishRename = (rename: RenameSession, save: boolean): void => {
    const action = renameAction(rename, save)
    if (action) workspace.dispatch(action)
    setRename((current) => endRename(current, rename))
  }
  const finishIf = (id: string, save: boolean): void => {
    const current = activeRename()
    if (current?.id === id) finishRename(current, save)
  }
  return {
    activeRename,
    finishRename,
    startRename: (terminal, origin) => {
      // The project window is named by its file.
      if (isProjectWindow(terminal)) return
      const current = activeRename()
      if (current?.id === terminal.id) return
      if (current) finishRename(current, true)
      const snapshot = workspace.getSnapshot()
      setRename(() =>
        beginRename(terminal, origin, {
          context: currentContext(snapshot),
          view: shownView(currentState(snapshot).view, effects.desktop()),
          target: currentTarget(snapshot),
          request: ++request,
        }),
      )
    },
    changeRenameDraft: (id, draft) =>
      setRename((current) =>
        changeDraft(current, currentContext(workspace.getSnapshot()), id, draft),
      ),
    saveRename: (id) => finishIf(id, true),
    cancelRename: (id) => finishIf(id, false),
    resetTitle: (id) => {
      if (!resetTitle) return
      finishIf(id, false)
      resetTitle({ ...currentTarget(workspace.getSnapshot()), terminalId: id })
    },
  }
}
