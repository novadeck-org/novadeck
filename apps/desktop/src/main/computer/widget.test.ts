import { describe, expect, it, vi } from "vitest"

import { computerWidget } from "./widget.js"

const setup = () => {
  const overlay = { visible: vi.fn<(show: boolean) => void>(), close: vi.fn<() => void>() }
  const open = vi.fn<Parameters<typeof computerWidget>[0]["open"]>(() => overlay)
  const state = vi.fn<() => "focused" | "away" | "closed">(() => "focused")
  const warn = vi.fn<Parameters<typeof computerWidget>[0]["warn"]>()
  const widget = computerWidget({ open, state, warn })
  const hold = new AbortController()
  const released = vi.fn<() => void>()
  const stop = vi.fn<() => void>()
  const computer = {
    async *watch() {
      try {
        yield { available: true, holder: { handle: "fox", terminalId: "one" } }
      } finally {
        released()
      }
      return undefined
    },
    stop: vi.fn<() => Promise<void>>(),
  }
  widget.start(computer, stop, undefined, hold.signal)
  return { widget, state, overlay, open, warn, hold, released, stop }
}

describe("the floating computer use widget", () => {
  it("uses one instance while the workspace is in the background, and releases its snapshot", async () => {
    const { state, widget, open, overlay, released, hold, stop } = setup()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(released).toHaveBeenCalledOnce()
    expect(open).not.toHaveBeenCalled()
    state.mockReturnValue("away")
    widget.refresh()
    expect(open).toHaveBeenCalledWith({ handle: "fox", stopKey: null }, stop)
    expect(overlay.visible).toHaveBeenLastCalledWith(true)
    state.mockReturnValue("focused")
    widget.refresh()
    expect(overlay.visible).toHaveBeenLastCalledWith(false)
    state.mockReturnValue("away")
    widget.refresh()
    expect(open).toHaveBeenCalledOnce()
    hold.abort()
    widget.refresh()
    expect(overlay.close).toHaveBeenCalledOnce()
    expect(open).toHaveBeenCalledOnce()
  })

  it("does not keep a window open after the last workspace closes", async () => {
    const { state, widget, overlay, hold } = setup()
    state.mockReturnValue("away")
    await new Promise<void>((resolve) => setImmediate(resolve))
    state.mockReturnValue("closed")
    widget.refresh()
    expect(overlay.close).toHaveBeenCalledOnce()
    hold.abort()
    expect(overlay.close).toHaveBeenCalledOnce()
  })

  it("ignores a snapshot that arrives after control ended", async () => {
    const { state, hold, open, released } = setup()
    state.mockReturnValue("away")
    hold.abort()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(released).toHaveBeenCalledOnce()
    expect(open).not.toHaveBeenCalled()
  })

  it("keeps the in-app and shortcut paths available after a window failure", async () => {
    const { state, open, stop, warn } = setup()
    state.mockReturnValue("away")
    open.mockImplementation(() => {
      throw new Error("No display")
    })
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(warn).toHaveBeenCalledOnce()
    expect(stop).not.toHaveBeenCalled()
  })
})
