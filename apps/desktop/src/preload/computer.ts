import { contextBridge, ipcRenderer } from "electron"

// This page has no workspace bridge. Its commands reach just this window's hold.
const prefix = "--computer-widget="
const argument = process.argv.find((arg) => arg.startsWith(prefix))
if (process.isMainFrame && argument) {
  const { handle, stopKey, scheme } = JSON.parse(decodeURIComponent(argument.slice(prefix.length)))
  contextBridge.exposeInMainWorld("computerOverlay", {
    handle,
    stopKey,
    scheme,
    stop: () => ipcRenderer.send("computer:stop"),
    ...(process.platform === "linux" && {
      drag: (x: number, y: number) => ipcRenderer.send("computer:drag", x, y),
    }),
    resize: (width: number, height: number) => ipcRenderer.send("computer:size", width, height),
  })
}
