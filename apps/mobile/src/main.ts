import "./shell/shell.css"
import { Capacitor } from "@capacitor/core"

import { computerView } from "./computers/plugin"
import type { Platform } from "./shell/render"
import { startShell } from "./shell/shell"

// The shell's page: the app's own web view loads it from the binary, and nothing else. It
// never loads anything from a relay, and a computer's page never loads this.

const platform = Capacitor.getPlatform()
const root = document.querySelector<HTMLElement>("#root")
if (root)
  void startShell({
    root,
    computers: computerView,
    platform: platform === "android" || platform === "ios" ? (platform satisfies Platform) : "web",
  })
