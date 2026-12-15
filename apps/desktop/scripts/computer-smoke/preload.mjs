import { contextBridge, ipcRenderer } from "electron"

import { computerBridge } from "../../src/preload/computer.ts"

contextBridge.exposeInMainWorld("novadeck", {
  ...computerBridge(ipcRenderer),
  roundTrip: () => ipcRenderer.invoke("smoke:round-trip"),
})
