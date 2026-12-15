import { ipcRenderer } from "electron"

// A session preload, including page panes. No bridge or page data crosses here.
// The decision has to be synchronous: the default insertion follows dispatch.
const refuse = (event: DragEvent) => {
  if (!event.isTrusted || ipcRenderer.sendSync("novadeck:guard-drop") === false) return
  event.stopImmediatePropagation()
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = "none"
}
for (const name of ["dragenter", "dragover", "drop"] as const)
  window.addEventListener(name, refuse, true)
