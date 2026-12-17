import { EventEmitter } from "node:events"
import { PassThrough } from "node:stream"

import { afterEach, describe, expect, it, vi } from "vitest"

const fixtures = vi.hoisted(() => ({
  spawn:
    vi.fn<
      (
        file: string,
        args: string[],
        options: { env: Record<string, string> & { HOME: string } },
      ) => EventEmitter
    >(),
  sandbox: false,
}))
vi.mock("node:child_process", () => ({ spawn: fixtures.spawn }))
vi.mock("electron", () => ({
  app: {
    isPackaged: false,
    getAppPath: () => "/development/novadeck/apps/desktop",
    commandLine: { hasSwitch: () => fixtures.sandbox },
  },
}))
vi.mock("./overlay.js", () => ({
  openOverlay: () => {
    throw new Error("Unexpected in-process window")
  },
}))

import { xwaylandOverlay } from "./xwayland"

const info = { handle: "fox", stopKey: null, scheme: "dark" } as const
const setup = () => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    kill: vi.fn<() => void>(),
  })
  fixtures.spawn.mockReturnValue(child)
  const stop = vi.fn<() => void>()
  const overlay = xwaylandOverlay(info, stop)
  return { child, stop, overlay }
}

afterEach(() => {
  fixtures.sandbox = false
  vi.clearAllMocks()
})

describe("the XWayland computer widget", () => {
  it("starts only the widget with its own data and home, retaining the sandbox", () => {
    const { child, overlay } = setup()
    const [executable, args, options] = fixtures.spawn.mock.calls[0]!
    expect(executable).toBe(process.execPath)
    expect(args).toContain("/development/novadeck/apps/desktop")
    expect(args).toContain("--ozone-platform=x11")
    expect(args).toContain("--novadeck-computer-overlay")
    expect(args).not.toContain("--no-sandbox")
    expect(args).toContain(`--user-data-dir=${options.env.HOME.replace(/home$/, "profile")}`)
    expect(options.env.HOME).not.toBe(process.env.HOME)
    expect(options.env.XDG_CONFIG_HOME).toContain("novadeck-computer-overlay-")
    expect(JSON.parse(child.stdin.read().toString())).toEqual({ type: "open", info })
    overlay.close()
    child.emit("close")
  })

  it("changes visibility without interrupting control and handles Stop only once", () => {
    const { child, overlay, stop } = setup()
    child.stdin.read()
    overlay.visible(false)
    expect(JSON.parse(child.stdin.read().toString())).toEqual({ type: "visible", show: false })
    expect(stop).not.toHaveBeenCalled()
    child.stdout.write('{"type":"stop"}\n{"type":"stop"}\n')
    expect(stop).toHaveBeenCalledOnce()
    child.emit("close")
  })

  it("closes a broken widget without taking back the computer grant", () => {
    const { child, stop, overlay } = setup()
    child.stdout.write("x".repeat(4097))
    expect(child.stdin.writableEnded).toBe(true)
    expect(stop).not.toHaveBeenCalled()
    overlay.close()
    child.emit("close")
  })

  it("carries an explicit no-sandbox launch to the child", () => {
    fixtures.sandbox = true
    const { child, overlay } = setup()
    expect(fixtures.spawn.mock.calls[0]![1]).toContain("--no-sandbox")
    overlay.close()
    child.emit("close")
  })
})
