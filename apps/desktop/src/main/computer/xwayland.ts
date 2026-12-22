import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync } from "node:fs"
import { rm } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"

import { app } from "electron"

import { openOverlay, type Overlay, type OverlayInfo } from "./overlay.js"

export const overlaySwitch = "novadeck-computer-overlay"

// These pipes carry only widget state and Stop, never a runner address or credential.
const messages = (receive: (message: unknown) => void, invalid: () => void) => {
  let buffer = ""
  return (data: string) => {
    buffer += data
    if (buffer.length > 4096) return invalid()
    let end: number
    while ((end = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, end)
      buffer = buffer.slice(end + 1)
      try {
        receive(JSON.parse(line))
      } catch {
        return invalid()
      }
    }
  }
}

const infoOf = (value: unknown): OverlayInfo | undefined => {
  if (typeof value !== "object" || value === null) return
  const { handle, stopKey, scheme } = value as Record<string, unknown>
  if (typeof handle !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(handle)) return
  if (stopKey !== null && (typeof stopKey !== "string" || stopKey.length > 128)) return
  if (scheme !== "dark" && scheme !== "light") return
  return { handle, stopKey, scheme }
}

/** An X11 widget can stay above native Wayland windows without moving the main app to X11. */
export const xwaylandOverlay = (info: OverlayInfo, stop: () => void): Overlay => {
  const root = mkdtempSync(join(tmpdir(), "novadeck-computer-overlay-"))
  const home = join(root, "home")
  mkdirSync(home)
  const args = [
    ...(!app.isPackaged ? [app.getAppPath()] : []),
    "--ozone-platform=x11",
    `--${overlaySwitch}`,
    `--user-data-dir=${join(root, "profile")}`,
    ...(app.commandLine.hasSwitch("no-sandbox") ? ["--no-sandbox"] : []),
  ]
  const child = spawn(process.execPath, args, {
    stdio: ["pipe", "pipe", "ignore"],
    env: {
      ...process.env,
      XAUTHORITY: process.env.XAUTHORITY || join(homedir(), ".Xauthority"),
      HOME: home,
      XDG_CONFIG_HOME: join(root, "config"),
      XDG_DATA_HOME: join(root, "data"),
      XDG_CACHE_HOME: join(root, "cache"),
      XDG_STATE_HOME: join(root, "state"),
    },
  })
  let closed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const kill = () => child.kill("SIGKILL")
  const dispose = () => {
    closed = true
    clearTimeout(timer)
    process.removeListener("exit", kill)
    void rm(root, { recursive: true, force: true }).catch(() => {})
  }
  const write = (value: unknown) => {
    if (!closed && !child.stdin.destroyed) child.stdin.write(`${JSON.stringify(value)}\n`)
  }
  const close = () => {
    if (closed) return
    write({ type: "close" })
    closed = true
    child.stdin.end()
    timer = setTimeout(kill, 2000)
    timer.unref()
  }
  process.once("exit", kill)
  child.once("error", dispose)
  child.once("close", dispose)
  child.stdin.on("error", close)
  child.stdout.on("error", close)
  child.stdout.setEncoding("utf8")
  child.stdout.on(
    "data",
    messages((value) => {
      if (closed || typeof value !== "object" || value === null) return
      if ((value as Record<string, unknown>).type === "stop") {
        close()
        stop()
      }
    }, close),
  )
  write({ type: "open", info })
  return { visible: (show) => write({ type: "visible", show }), close }
}

/** The bootstrap selects this before importing anything that starts the app or its runner. */
export const runXwaylandOverlay = (): void => {
  let overlay: Overlay | undefined
  let info: OverlayInfo | undefined
  let show = true
  let ready = false
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    overlay?.close()
    app.exit(0)
  }
  const open = () => {
    if (!ready || !info || overlay || closed) return
    overlay = openOverlay(info, () => {
      process.stdout.write(`${JSON.stringify({ type: "stop" })}\n`)
      overlay?.visible(false)
    })
    overlay.visible(show)
  }
  process.stdout.on("error", close)
  process.stdin.on("end", close)
  process.stdin.on("error", close)
  process.stdin.setEncoding("utf8")
  process.stdin.on(
    "data",
    messages((value) => {
      if (closed || typeof value !== "object" || value === null) return close()
      const message = value as Record<string, unknown>
      if (message.type === "close") return close()
      if (message.type === "visible" && typeof message.show === "boolean") {
        show = message.show
        overlay?.visible(show)
        return
      }
      if (message.type === "open" && !info) {
        info = infoOf(message.info)
        if (!info) return close()
        open()
        return
      }
      close()
    }, close),
  )
  void app
    .whenReady()
    .then(() => {
      ready = true
      open()
    })
    .catch(close)
}
