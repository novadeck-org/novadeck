import type { ListenerSettings, ListenerView, MachineListener } from "@novadeck/core/machine-links"
import { createStore } from "@novadeck/core/store"
import { render, type Rendered } from "@novadeck/test-kit/render"
import { act, createElement } from "react"
import { afterEach, vi } from "vitest"

import { describe, eventually, expect, it } from "../test"
import { changed, listenerStatus, portOf, settingsOf } from "./listener-words"
import { ThisComputer } from "./ThisComputer"

// Preferences > Machines > This computer: letting other devices reach this computer's Novadeck.

vi.hoisted(() => {
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
})

const mounted: Rendered[] = []
afterEach(() => mounted.splice(0).forEach((page) => page.unmount()))

const off: ListenerView = { settable: true, settings: null, state: "off" }

// A listener that takes any https address, or fails as `refused` says.
const fakeListener = (first: ListenerView, refused?: string) => {
  const calls: (ListenerSettings | null)[] = []
  const view = createStore<ListenerView | null>(first)
  const listener: MachineListener = {
    view,
    refresh: () => {},
    set: async (settings) => {
      calls.push(settings)
      if (refused) throw new Error(refused)
      const next: ListenerView =
        settings === null
          ? off
          : { settable: true, settings: { ...settings, url: `${settings.url}/` }, state: "on" }
      view.update(() => next)
      return next
    },
  }
  return { listener, calls, view }
}

const show = (listener: MachineListener, view: ListenerView): void => {
  mounted.push(render(createElement(ThisComputer, { listener, view })))
}

const text = (): string => document.body.textContent ?? ""
const field = (label: string): HTMLInputElement =>
  document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
const type = (label: string, value: string): void =>
  act(() => {
    const input = field(label)
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
const toggle = (): HTMLElement => document.querySelector<HTMLElement>('[role="switch"]')!

describe("This computer", () => {
  it("turns on at the address given, on the port shown, and says where others open it", async () => {
    const { listener, calls } = fakeListener(off)
    show(listener, off)
    expect(text()).toContain("Let other devices reach this computer")
    expect(text()).toContain("once you quit, they can't until you open it again")
    expect(field("Port on this computer").value).toBe("8787")
    expect(text()).toContain("tailscale serve --bg 8787")
    type("Address others open", "https://laptop.tailnet.ts.net")
    act(() => toggle().click())
    await eventually(() =>
      expect(calls).toEqual([{ url: "https://laptop.tailnet.ts.net", port: 8787 }]),
    )
  })

  it("asks for the address first, and calls nothing without one", () => {
    const { listener, calls } = fakeListener(off)
    show(listener, off)
    act(() => toggle().click())
    expect(text()).toContain("Give the address others open first.")
    expect(calls).toEqual([])
  })

  it("says why the runner refused, as its own words", async () => {
    const refused =
      "Plain http reaches this computer only. For other devices, put https in front: Tailscale or a proxy."
    const { listener } = fakeListener(off, refused)
    show(listener, off)
    type("Address others open", "http://192.168.1.20:8787")
    act(() => toggle().click())
    await eventually(() => expect(text()).toContain(refused))
  })

  it("shows a port that's taken under a switch left on, and turns off", async () => {
    const failed: ListenerView = {
      settable: true,
      settings: { url: "https://laptop.tailnet.ts.net/", port: 8787 },
      state: "failed",
      failure: "Port 8787 is taken by something else here. Pick another port.",
    }
    const { listener, calls } = fakeListener(failed)
    show(listener, failed)
    expect(toggle().getAttribute("aria-checked")).toBe("true")
    expect(text()).toContain("Port 8787 is taken by something else here. Pick another port.")
    act(() => toggle().click())
    await eventually(() => expect(calls).toEqual([null]))
  })

  it("offers Save only once the fields differ from what is kept", () => {
    const on: ListenerView = {
      settable: true,
      settings: { url: "https://laptop.tailnet.ts.net/", port: 8787 },
      state: "on",
    }
    show(fakeListener(on).listener, on)
    expect(text()).toContain("On. Others open https://laptop.tailnet.ts.net/")
    const save = () =>
      [...document.querySelectorAll("button")].find((b) => b.textContent === "Save")
    expect(save()).toBeUndefined()
    type("Port on this computer", "8788")
    expect(save()).toBeDefined()
    expect(text()).toContain("tailscale serve --bg 8788")
  })
})

describe("the listener's words", () => {
  it("reads a port only as a whole number in range", () => {
    expect(portOf(" 8787 ")).toBe(8787)
    expect(portOf("0")).toBeNull()
    expect(portOf("70000")).toBeNull()
    expect(portOf("87.5")).toBeNull()
    expect(settingsOf("https://a.example", "x")).toEqual({
      missing: "The port is a number from 1 to 65535.",
    })
  })

  it("says nothing of a listener that's off, and finds nothing to save in what is kept", () => {
    expect(listenerStatus(off)).toBeNull()
    const kept = { url: "https://a.example/", port: 8787 }
    expect(changed(kept, " https://a.example/ ", "8787")).toBe(false)
    expect(changed(kept, "https://a.example/", "8788")).toBe(true)
    expect(changed(null, "", "8787")).toBe(true)
  })
})
