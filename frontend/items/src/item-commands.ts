import { createContext, useContext } from "react"

import type { CompanionActions } from "./actions"

// What a body may do with its own item, or one beside it, that only the place showing it can:
// close it, bring another item of the session forward (open it on its bar, or raise its window).
// A pane provides it; where none does (a window, which has its own close), it is undefined.
export type BodyCommands = Pick<CompanionActions, "closeItem" | "openBarTab" | "undock">

export const ItemCommandsContext = createContext<BodyCommands | undefined>(undefined)

// Opens the file at an absolute path in place of the one shown, for a place that has no bar to
// open one beside it: the project window. Rejects where it can't be opened.
export type OpenFile = (path: string) => Promise<unknown>

export const OpenFileContext = createContext<OpenFile | undefined>(undefined)

export const useOpenFile = (): OpenFile | undefined => useContext(OpenFileContext)

export const useItemCommands = (): BodyCommands | undefined => useContext(ItemCommandsContext)
