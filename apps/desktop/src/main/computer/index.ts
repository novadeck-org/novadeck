import { existsSync } from "node:fs"

import type { GlobalShortcut } from "electron"

import type { Control } from "../runner-host.js"
import { control } from "./control.js"

const registerStop = (shortcuts: GlobalShortcut, stop: () => void) => {
  const stopKey = "Ctrl+Shift+F12"
  if (process.platform === "linux" && process.env.WAYLAND_DISPLAY) return
  try {
    if (shortcuts.register(stopKey, stop))
      return { stopKey, unregister: () => shortcuts.unregister(stopKey) }
  } catch {
    // The app's Stop button is still available.
  }
}

export const desktopControl = (
  shortcuts: GlobalShortcut,
  helper: () => string,
): Control | undefined => {
  const linux = process.platform === "linux" && (process.env.DISPLAY || process.env.WAYLAND_DISPLAY)
  if (process.platform !== "win32" && process.platform !== "darwin" && !linux) return
  const path = helper()
  if (!existsSync(path)) return
  const shortcut = (stop: () => void) => registerStop(shortcuts, stop)
  return (host, signal) => control(host, { path, shortcut }, signal)
}
