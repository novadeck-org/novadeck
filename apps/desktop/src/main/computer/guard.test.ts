import { EventEmitter } from "node:events"

import type { App, IpcMain, Menu, WebContents } from "electron"
import { afterEach, describe, expect, it, vi } from "vitest"

import { computerChannel } from "../../bridge"
import { ComputerGuard } from "./guard"
import { InputPages } from "./input-pages"

const setup = () => {
  const app = new EventEmitter()
  const ipc = Object.assign(new EventEmitter(), { handle: () => {} })
  const page = Object.assign(new EventEmitter(), {
    isCrashed: () => false,
    isDestroyed: () => false,
    send: vi.fn<(channel: string, phase: string, id?: number) => void>(),
  })
  const contents = [page as unknown as WebContents]
  const pages = new InputPages(
    ipc as unknown as IpcMain,
    () => contents,
    () => true,
  )
  const guard = new ComputerGuard(app as App, pages)
  app.emit("web-contents-created", {}, page)
  const phases: string[] = []
  const ack = (id: number | undefined, reason?: string) =>
    ipc.emit(computerChannel, { sender: page }, "ready", id, reason)
  page.send.mockImplementation((_channel, phase, id) => {
    phases.push(phase)
    if (phase !== "end") ack(id)
  })
  const acting = (sender?: typeof page) => {
    const event = { returnValue: false, sender }
    ipc.emit(computerChannel, event, "initial")
    return event.returnValue
  }
  const stop = vi.fn<() => void>()
  return {
    guard,
    ipc,
    pages,
    contents,
    page,
    phases,
    ack,
    acting,
    stop,
    options: { kind: "type" as const, deadline: Date.now() + 1000, stop },
  }
}

describe("ComputerGuard", () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it("shuts existing consoles and stops on a console opened in a new guest", () => {
    const app = new EventEmitter()
    const item = { enabled: true }
    const menu = { getMenuItemById: () => item } as unknown as Menu
    const make = () => {
      let open = true
      return Object.assign(new EventEmitter(), {
        isDestroyed: () => false,
        isDevToolsOpened: () => open,
        closeDevTools: () => {
          open = false
        },
      })
    }
    const page = make()
    const guard = new ComputerGuard(app as App, undefined, {
      menu: () => menu,
      pages: () => [page as unknown as WebContents],
    })
    const stop = vi.fn<(reason: string) => void>()
    const release = guard.hold(stop)
    expect(item.enabled).toBe(false)
    expect(page.isDevToolsOpened()).toBe(false)
    const guest = make()
    app.emit("web-contents-created", {}, guest)
    const preventDefault = vi.fn<() => void>()
    guest.emit("before-input-event", { preventDefault }, { key: "I", control: true, shift: true })
    guest.emit("before-input-event", { preventDefault }, { key: "C", control: true, shift: true })
    guest.emit("before-input-event", { preventDefault }, { key: "F12", control: true, shift: true })
    expect(preventDefault).toHaveBeenCalledOnce()
    guest.emit("devtools-opened")
    expect(guest.isDevToolsOpened()).toBe(false)
    expect(stop).toHaveBeenCalledOnce()
    release()
    expect(item.enabled).toBe(true)
    expect(guest.listenerCount("devtools-opened")).toBe(0)
    expect(page.listenerCount("before-input-event")).toBe(0)
  })

  it("waits for the page before input and for its calls before clearing the mark", async () => {
    vi.useFakeTimers()
    const { guard, page, ack, acting, options } = setup()
    page.send.mockImplementation(() => {})
    const action = vi.fn<() => Promise<void>>(async () => {})
    const result = guard.run(action, options)
    expect(acting()).toBe(true)
    expect(action).not.toHaveBeenCalled()
    ack(1)
    await vi.advanceTimersByTimeAsync(80)
    expect(action).toHaveBeenCalledOnce()
    const preventDefault = vi.fn<() => void>()
    page.emit("before-input-event", { preventDefault }, { type: "keyDown" })
    page.emit("before-mouse-event", { preventDefault }, { type: "mouseDown" })
    expect(preventDefault).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(80)
    expect(page.send).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(50)
    expect(page.send).toHaveBeenLastCalledWith(computerChannel, "drain", 2)
    ack(2)
    await result
    expect(acting()).toBe(false)
    expect(page.listenerCount("before-mouse-event")).toBe(0)
  })

  it("marks a replacement page on load and drains it before ending the action", async () => {
    vi.useFakeTimers()
    const { guard, page, ack, acting, options } = setup()
    let replacement = false
    const drains: number[] = []
    page.send.mockImplementation((_channel, phase, id) => {
      if (phase === "drain" && id) {
        drains.push(id)
        if (drains.length === 1) {
          replacement = acting(page)
          return
        }
      }
      if (phase !== "end") ack(id)
    })
    const result = guard.run(async () => {}, options)
    await vi.runAllTimersAsync()
    await result
    expect(replacement).toBe(true)
    expect(drains).toEqual([2, 3])
    expect(acting()).toBe(false)
    expect(page.listenerCount("render-process-gone")).toBe(0)
  })

  it("never sends input after a missing acknowledgement, even if it eventually arrives", async () => {
    vi.useFakeTimers()
    const { guard, page, ack, stop, options } = setup()
    page.send.mockImplementationOnce(() => {})
    const action = vi.fn<() => Promise<void>>(async () => {})
    const result = guard.run(action, options).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(1001)
    expect(stop).toHaveBeenCalledOnce()
    ack(1)
    await vi.runAllTimersAsync()
    expect(await result).toEqual(new Error("The desktop action ran out of time."))
    expect(action).not.toHaveBeenCalled()
  })

  it("keeps the mark on past a timeout until the page drains", async () => {
    vi.useFakeTimers()
    const { guard, page, ack, options, stop } = setup()
    page.send.mockImplementation((_channel, phase, id) => {
      if (phase === "begin") ack(id)
    })
    const result = guard.run(async () => {}, options).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(1100)
    expect(stop).toHaveBeenCalledOnce()
    expect(page.send).toHaveBeenLastCalledWith(computerChannel, "drain", 2)
    ack(2)
    await result
    expect(page.send).toHaveBeenLastCalledWith(computerChannel, "end")
  })

  it.each(["failed", "silent"])("holds the mark until a %s page recovers", async (failure) => {
    vi.useFakeTimers()
    const { guard, page, ipc, ack, acting, options, stop } = setup()
    options.deadline += 10_000
    page.send.mockImplementation((_channel, phase, id) => {
      if (id === 2) {
        if (failure === "failed") ipc.emit(computerChannel, { sender: page }, "failed", id)
        return
      }
      if (phase !== "end") ack(id)
    })
    const result = guard.run(async () => {}, options).catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(failure === "failed" ? 150 : 5150)
    expect(stop).toHaveBeenCalledOnce()
    expect(acting()).toBe(true)
    await expect(guard.run(async () => {}, options)).rejects.toThrow("still delivering")
    await vi.runAllTimersAsync()
    expect(await result).toBeInstanceOf(Error)
    expect(acting()).toBe(false)
    expect(page.send).toHaveBeenLastCalledWith(computerChannel, "end")
  })

  it.each(["did-navigate", "render-process-gone"])("drains again after %s", async (event) => {
    vi.useFakeTimers()
    const { guard, page, ack, options, stop } = setup()
    page.send.mockImplementation((_channel, phase, id) => {
      if (id === 2) page.emit(event)
      else if (phase !== "end") ack(id)
    })
    const result = guard.run(async () => {}, options)
    await vi.runAllTimersAsync()
    await result
    expect(stop).not.toHaveBeenCalled()
    expect(page.send).toHaveBeenCalledWith(computerChannel, "drain", 3)
  })

  it.each(["type", "key", "drag", "click", "scroll", "move"] as const)(
    "finishes %s through continuous movement but waits out a late button release",
    async (kind) => {
      vi.useFakeTimers()
      const { guard, page, options, stop } = setup()
      const motion = setInterval(
        () => page.emit("before-mouse-event", {}, { type: "mouseMove" }),
        5,
      )
      const result = guard.run(async () => {}, { ...options, kind })
      await vi.advanceTimersByTimeAsync(80)
      page.emit("before-mouse-event", {}, { type: "mouseUp" })
      await vi.advanceTimersByTimeAsync(85)
      expect(page.send).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(40)
      clearInterval(motion)
      expect(page.send).toHaveBeenLastCalledWith(computerChannel, "end")
      expect(stop).not.toHaveBeenCalled()
      await result
    },
  )

  it("does not wait on a page that crashed before the action", async () => {
    vi.useFakeTimers()
    const { guard, page, contents, options, stop } = setup()
    const crashed = { isDestroyed: () => false, isCrashed: () => true, send: vi.fn<() => void>() }
    contents.push(crashed as unknown as WebContents)
    const result = guard.run(async () => {}, options)
    await vi.runAllTimersAsync()
    await result
    expect(stop).not.toHaveBeenCalled()
    expect(page.send).toHaveBeenLastCalledWith(computerChannel, "end")
    expect(crashed.send).not.toHaveBeenCalled()
  })

  it("clears the other pages if one disappears while ending", () => {
    const { page, pages, contents } = setup()
    contents.unshift({
      isDestroyed: () => false,
      isCrashed: () => false,
      send: () => {
        throw new Error("gone")
      },
    } as unknown as WebContents)
    pages.end()
    expect(page.send).toHaveBeenCalledWith(computerChannel, "end")
  })

  it("checks all characters once, drains each chunk and stops on a page refusal", async () => {
    vi.useFakeTimers()
    const { guard, page, ack, options } = setup()
    const parts: string[] = []
    const prefix = "a".repeat(255) + "🙂"
    const check = vi.fn<() => Promise<void>>(async () => {})
    page.send.mockImplementation((_channel, phase, id) => {
      if (phase !== "end") ack(id, parts.length === 2 ? "Only the person can answer." : undefined)
    })
    const result = guard
      .type(
        prefix + "b".repeat(256) + "\n",
        async (part) => {
          parts.push(part)
        },
        options,
        check,
      )
      .catch((error: unknown) => error)
    await vi.runAllTimersAsync()
    expect(await result).toEqual(new Error("Only the person can answer."))
    expect(check).toHaveBeenCalledOnce()
    expect(parts).toEqual([prefix, "b".repeat(256)])
  })
})
