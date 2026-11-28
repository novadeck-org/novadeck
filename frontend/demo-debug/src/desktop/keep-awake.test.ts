import { afterEach, beforeEach, vi } from "vitest"

import { describe, expect, it } from "../test"
import { createDemoKeepAwake } from "./keep-awake"

const start = 1_700_000_000_000
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(start)
})
afterEach(() => {
  vi.useRealTimers()
  for (const key of Object.keys(document.documentElement.dataset))
    delete document.documentElement.dataset[key]
})

const standIn = () => {
  const app = createDemoKeepAwake()
  const heard: boolean[] = []
  app.keepAwakeHolding((holding) => void heard.push(holding))
  return { app, heard }
}
const marked = (name: string): string | undefined => document.documentElement.dataset[name]

describe("the preview's stand-in for keeping the computer awake", () => {
  it("says at once that it holds nothing, then holds while an agent works if asked to", () => {
    const { app, heard } = standIn()
    app.keepAwakeFor({ on: true, always: false, until: null })
    app.setWorking(true)
    app.setWorking(false)
    expect(heard).toEqual([false, true, false])
  })

  it("holds whatever agents do for the time asked, and lets go by itself", () => {
    const { app, heard } = standIn()
    app.keepAwakeFor({ on: true, always: true, until: start + 3_600_000 })
    expect(heard).toEqual([false, true])
    vi.advanceTimersByTime(3_600_000)
    expect(heard).toEqual([false, true, false])
  })

  it("holds with no end for as long as it is asked, and nothing with the switch off", () => {
    const { app, heard } = standIn()
    app.keepAwakeFor({ on: true, always: true, until: null })
    vi.advanceTimersByTime(48 * 3_600_000)
    expect(heard).toEqual([false, true])
    app.keepAwakeFor({ on: false, always: true, until: null })
    expect(heard).toEqual([false, true, false])
  })

  it("takes the older yes or no as while agents work", () => {
    const { app, heard } = standIn()
    app.keepAwake(true)
    app.setWorking(true)
    expect(heard).toEqual([false, true])
    expect(marked("keepAwake")).toBe("true")
    expect(marked("keepAwakeAlways")).toBe("false")
  })

  it("marks the page's root with the wish and whether it holds", () => {
    const { app } = standIn()
    app.keepAwakeFor({ on: true, always: true, until: start + 1000 })
    expect([
      marked("keepAwake"),
      marked("keepAwakeAlways"),
      marked("keepAwakeUntil"),
      marked("keepAwakeHolding"),
    ]).toEqual(["true", "true", String(start + 1000), "true"])
  })

  it("stops telling a listener that stopped", () => {
    const app = createDemoKeepAwake()
    const heard: boolean[] = []
    const stop = app.keepAwakeHolding((holding) => void heard.push(holding))
    stop()
    app.keepAwakeFor({ on: true, always: true, until: null })
    expect(heard).toEqual([false])
  })
})
