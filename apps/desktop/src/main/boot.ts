import { app } from "electron"

// Only the little X11 window runs in a separate process on Wayland. Never start a
// second workspace, acquire its lock or connect to its runner in that process.
if (process.platform === "linux" && app.commandLine.hasSwitch("novadeck-computer-overlay")) {
  const { runXwaylandOverlay } = await import("./computer/xwayland.js")
  runXwaylandOverlay()
} else {
  await import("./index.js")
}
