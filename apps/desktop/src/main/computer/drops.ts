import type { App, IpcMain, Session } from "electron"

import type { ComputerGuard } from "./guard.js"

// Chromium handles external drops without a before-mouse-event. Register once
// per partition, before its first document loads, including the pages' session.
export const guardDrops = (app: App, ipc: IpcMain, guard: ComputerGuard, filePath: string) => {
  const installed = new WeakSet<Session>()
  app.on("web-contents-created", (_event, page) => {
    const { session } = page
    if (installed.has(session)) return
    session.registerPreloadScript({ type: "frame", filePath })
    installed.add(session)
  })
  ipc.on("novadeck:guard-drop", (event) => {
    event.returnValue = guard.blockDrop()
  })
}
