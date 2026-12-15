import { existsSync } from "node:fs"
import { join } from "node:path"

import type { App, GlobalShortcut } from "electron"

import type { Control } from "../runner-host.js"
import { control } from "./control.js"
import { ComputerGuard } from "./guard.js"

const stopKey = "Control+Shift+F12"

export const desktopControl = (
  app: App,
  shortcuts: GlobalShortcut,
  helper: () => string,
): Control | undefined => {
  const linux = process.platform === "linux" && (process.env.DISPLAY || process.env.WAYLAND_DISPLAY)
  if (!linux && process.platform !== "darwin") return
  const path = helper()
  if (!existsSync(path)) return
  const guard = new ComputerGuard(app)
  const tokenFile = join(app.getPath("userData"), "computer-use-token")
  const shortcut = (stop: () => void) => {
    if ((!linux || !process.env.WAYLAND_DISPLAY) && shortcuts.register(stopKey, stop))
      return () => shortcuts.unregister(stopKey)
    return () => {}
  }
  return (host, signal) => control(host, { guard, path, tokenFile, shortcut }, signal)
}
