// A separate application on the private X11 display, outside Novadeck's guard.
import { app, BrowserWindow } from "electron"

app.disableHardwareAcceleration()
app.whenReady().then(async () => {
  const window = new BrowserWindow({ x: 0, y: 0, width: 500, height: 300, frame: false })
  const page = `<div draggable="true" style="height:280px"
    ondragstart="event.dataTransfer.setData('text/plain','DROPPED')">Drag me</div>`
  await window.loadURL("data:text/html," + encodeURIComponent(page))
  process.stdout.write("ready")
  process.on("SIGTERM", () => window.destroy())
})
