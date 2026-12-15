import { EventEmitter } from "node:events"

import type { App } from "electron"
import { afterEach, describe, expect, it, vi } from "vitest"

import { ComputerGuard } from "./guard"

const setup = () => {
  const app = new EventEmitter()
  const guard = new ComputerGuard(app as App)
  const create = (page = new EventEmitter()) => {
    app.emit("web-contents-created", {}, page)
    return (type: string) => {
      const preventDefault = vi.fn<() => void>()
      page.emit(
        type.startsWith("mouse") ? "before-mouse-event" : "before-input-event",
        { preventDefault },
        { type },
      )
      return preventDefault.mock.calls.length
    }
  }
  return { guard, create }
}

describe("ComputerGuard", () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it("blocks every page, even one opened during input, and counts only the action", async () => {
    const { guard, create } = setup()
    const old = create()
    expect(old("mouseDown")).toBe(0)
    const result = await guard.run(
      async () => {
        expect(old("mouseDown")).toBe(0)
        expect(create()("keyDown")).toBe(1)
        expect(old("keyUp")).toBe(1)
        return true
      },
      { kind: "type", deadline: Date.now() + 1000, stop: vi.fn<() => void>() },
    )
    expect(result).toEqual({ blocked: 1, result: true })
    expect(old("keyDown")).toBe(0)
  })

  it("leaves keys working while guarding a click", async () => {
    const { guard, create } = setup()
    const page = new EventEmitter()
    const send = create(page)
    expect(page.listenerCount("before-mouse-event")).toBe(0)
    const result = await guard.run(
      async () => {
        expect(send("keyDown")).toBe(0)
        expect(send("mouseDown")).toBe(1)
        expect(send("mouseUp")).toBe(1)
      },
      { kind: "click", deadline: Date.now() + 1000, stop: vi.fn<() => void>() },
    )
    expect(result.blocked).toBe(1)
    expect(send("mouseDown")).toBe(0)
    expect(page.listenerCount("before-mouse-event")).toBe(0)
  })

  it("stops a hung helper, drains its input and lets the person type again", async () => {
    vi.useFakeTimers()
    const { guard, create } = setup()
    const send = create()
    const stop = vi.fn<() => void>()
    const timed = guard
      .run(() => new Promise(() => {}), { kind: "key", deadline: Date.now() + 10, stop })
      .catch((error: unknown) => error)
    await vi.advanceTimersByTimeAsync(11)
    expect(stop).toHaveBeenCalledOnce()
    expect(send("keyDown")).toBe(1)
    await vi.advanceTimersByTimeAsync(80)
    expect(send("keyUp")).toBe(1)
    await vi.advanceTimersByTimeAsync(80)
    expect(send("keyDown")).toBe(1)
    await vi.runAllTimersAsync()
    expect(await timed).toEqual(new Error("The desktop action ran out of time."))
    expect(send("keyDown")).toBe(0)
  })

  it("drains between whole characters and stops at the first blocked chunk", async () => {
    vi.useFakeTimers()
    const { guard, create } = setup()
    const input = create()
    const parts: string[] = []
    const prefix = "a".repeat(255) + "🙂"
    const result = guard.type(
      prefix + "b".repeat(256) + "\n",
      async (part) => {
        parts.push(part)
        if (parts.length === 2) setTimeout(() => input("keyDown"), 75)
      },
      { kind: "type", deadline: Date.now() + 1000, stop: vi.fn<() => void>() },
      async () => {},
    )
    await vi.advanceTimersByTimeAsync(95)
    expect(parts).toEqual([prefix])
    await vi.runAllTimersAsync()
    expect((await result).blocked).toBe(1)
    expect(parts).toEqual([prefix, "b".repeat(256)])
  })

  it("rejects drops during input and while draining it", async () => {
    vi.useFakeTimers()
    const { guard } = setup()
    expect(guard.blockDrop()).toBe(false)
    const result = guard.run(async () => guard.blockDrop(), {
      kind: "drag",
      deadline: Date.now() + 1000,
      stop: vi.fn<() => void>(),
    })
    await vi.advanceTimersByTimeAsync(75)
    expect(guard.blockDrop()).toBe(true)
    await vi.runAllTimersAsync()
    expect(await result).toEqual({ result: true, blocked: 2 })
    expect(guard.blockDrop()).toBe(false)
  })

  it("keeps a wheel event out of Novadeck even when the pointer was there already", async () => {
    const { guard, create } = setup()
    const send = create()
    const moves: number[] = []
    const wheel = vi.fn<() => Promise<void>>()
    const { blocked } = await guard.scroll(
      { x: 10, y: 15 },
      async (x) => {
        moves.push(x)
        send("mouseMove")
      },
      wheel,
      { kind: "scroll", deadline: Date.now() + 1000, stop: vi.fn<() => void>() },
    )
    expect(moves).toEqual([9, 10])
    expect(blocked).toBe(2)
    expect(wheel).not.toHaveBeenCalled()
  })
})
