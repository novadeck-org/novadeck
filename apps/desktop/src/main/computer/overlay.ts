import { join } from "node:path"

import { app, BrowserWindow, screen } from "electron"

import { developmentOrigin } from "../development-origin.js"

export type OverlayInfo = {
  handle: string
  stopKey: string | null
  scheme: "light" | "dark"
}
export type Overlay = { visible(show: boolean): void; close(): void }

const overlays = new WeakSet<BrowserWindow>()
export const isOverlay = (window: BrowserWindow) => overlays.has(window)

/** Unparented so minimizing the workspace leaves Stop on the desktop. */
export const openOverlay = (info: OverlayInfo, stop: () => void): Overlay => {
  const window = new BrowserWindow({
    width: 560,
    height: 110,
    show: false,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: false,
    focusable: false,
    acceptFirstMouse: true,
    skipTaskbar: true,
    alwaysOnTop: true,
    fullscreenable: false,
    ...(process.platform === "darwin" && { type: "panel" }),
    webPreferences: {
      partition: "computer-overlay",
      preload: join(app.getAppPath(), "out/preload/computer.cjs"),
      additionalArguments: [`--computer-widget=${encodeURIComponent(JSON.stringify(info))}`],
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false,
    },
  })
  overlays.add(window)
  const page = window.webContents
  const close = () => {
    if (!window.isDestroyed()) window.destroy()
  }
  page.setWindowOpenHandler(() => ({ action: "deny" }))
  page.on("will-navigate", (event) => event.preventDefault())
  page.on("will-redirect", (event) => event.preventDefault())
  page.session.setPermissionRequestHandler((_contents, _permission, answer) => answer(false))
  page.session.setPermissionCheckHandler(() => false)
  page.once("render-process-gone", close)
  page.ipc.on("computer:stop", (event) => {
    if (event.senderFrame === page.mainFrame) stop()
  })
  if (process.platform === "darwin")
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })

  let wanted = false
  let positioned = false
  let size: { width: number; height: number } | undefined
  const show = (drag?: { x: number; y: number }) => {
    if (window.isDestroyed() || !size || !wanted) return
    const pointer = screen.getCursorScreenPoint()
    const area = (
      positioned && !drag
        ? screen.getDisplayMatching(window.getBounds())
        : screen.getDisplayNearestPoint(pointer)
    ).workArea
    const { width, height } = size
    const bounds = window.getBounds()
    const x = drag
      ? pointer.x - drag.x
      : positioned
        ? bounds.x
        : area.x + Math.floor((area.width - width) / 2)
    const y = drag ? pointer.y - drag.y : positioned ? bounds.y : area.y + area.height - height - 20
    window.setBounds({
      x: Math.max(area.x, Math.min(x, area.x + area.width - width)),
      y: Math.max(area.y, Math.min(y, area.y + area.height - height)),
      width,
      height,
    })
    positioned = true
    if (!window.isVisible()) window.showInactive()
  }
  page.ipc.on("computer:drag", (event, x: number, y: number) => {
    if (event.senderFrame !== page.mainFrame || !size || !Number.isFinite(x) || !Number.isFinite(y))
      return
    if (x < 0 || x > size.width || y < 0 || y > size.height) return
    show({ x: Math.round(x), y: Math.round(y) })
  })
  page.ipc.on("computer:size", (event, width: number, height: number) => {
    if (
      event.senderFrame !== page.mainFrame ||
      !Number.isInteger(width) ||
      !Number.isInteger(height)
    )
      return
    if (width < 100 || width > 720 || height < 30 || height > 200) return
    size = { width, height }
    show()
  })
  const reposition = () => show()
  screen.on("display-removed", reposition)
  screen.on("display-metrics-changed", reposition)
  window.once("closed", () => {
    screen.off("display-removed", reposition)
    screen.off("display-metrics-changed", reposition)
  })
  const loading = app.isPackaged
    ? window.loadFile(join(process.resourcesPath, "ui", "computer.html"))
    : window.loadURL(`${developmentOrigin}/computer.html`)
  void loading.catch(close)
  return {
    visible(visible) {
      wanted = visible
      if (visible) show()
      else if (!window.isDestroyed()) window.hide()
    },
    close,
  }
}
