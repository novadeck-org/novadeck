import { existsSync } from "node:fs"

import {
  ipcMain,
  Menu,
  webContents,
  type App,
  type GlobalShortcut,
  type WebContents,
  type IpcMainEvent,
} from "electron"

import type { Control } from "../runner-host.js"
import { control } from "./control.js"
import { ComputerGuard } from "./guard.js"
import { InputPages } from "./input-pages.js"

const registerStop = (shortcuts: GlobalShortcut, stop: () => void) => {
  const stopKey = "Ctrl+Shift+F12"
  if (process.env.WAYLAND_DISPLAY) return
  try {
    if (shortcuts.register(stopKey, stop))
      return { stopKey, unregister: () => shortcuts.unregister(stopKey) }
  } catch {
    // The app's Stop button is still available.
  }
}

export const desktopControl = (
  app: App,
  shortcuts: GlobalShortcut,
  helper: () => string,
  pages: () => WebContents[],
  trusted: (event: IpcMainEvent) => boolean,
): Control | undefined => {
  const windows = new InputPages(ipcMain, pages, trusted)
  if (process.platform !== "linux" || !(process.env.DISPLAY || process.env.WAYLAND_DISPLAY)) return
  const path = helper()
  if (!existsSync(path)) return
  const guard = new ComputerGuard(app, windows, {
    menu: () => Menu.getApplicationMenu(),
    pages: () => webContents.getAllWebContents(),
  })
  const shortcut = (stop: () => void) => registerStop(shortcuts, stop)
  return (host, signal) => control(host, { guard, path, shortcut }, signal)
}
