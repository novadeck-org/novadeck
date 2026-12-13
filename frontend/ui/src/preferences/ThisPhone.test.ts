import type { ThisPhone as Phone } from "@novadeck/core/port"
import { render, type Rendered } from "@novadeck/test-kit/render"
import { act, createElement } from "react"
import { afterEach, vi } from "vitest"

import { describe, eventually, expect, it } from "../test"
import { ThisPhone } from "./ThisPhone"

// Preferences > About's This phone, over the tunnel: the phone's own way out.

const mounted: Rendered[] = []
afterEach(() => mounted.splice(0).forEach((each) => each.unmount()))

const show = (overrides: Partial<Phone> = {}) => {
  const signOut = vi.fn<() => Promise<void>>(async () => {})
  const phone: Phone = { name: "Safari on iPhone", computer: "studio-mac", signOut, ...overrides }
  mounted.push(render(createElement(ThisPhone, { phone })))
  return phone
}

const text = (): string => document.body.textContent ?? ""
// The row has one button: Sign out this phone, or Signing out… while it is at it.
const button = (): HTMLButtonElement => document.querySelector("button")!

describe("This phone", () => {
  it("names the phone, and says signing out keeps it from its computer until it pairs again", () => {
    show()
    expect(text()).toContain("Safari on iPhone")
    expect(text()).toContain(
      "Sign out and this phone won't reach studio-mac until you pair it again.",
    )
    expect(button().textContent).toBe("Sign out this phone")
  })

  it("says your computer where the computer gave no name", () => {
    show({ computer: undefined })
    expect(text()).toContain("won't reach your computer until")
  })

  it("signs the phone out, once, while it's at it", async () => {
    let done: () => void = () => {}
    const phone = show({
      signOut: vi.fn<() => Promise<void>>(() => new Promise<void>((resolve) => (done = resolve))),
    })
    act(() => button().click())
    expect(button().textContent).toBe("Signing out…")
    expect(button().disabled).toBe(true)
    act(() => button().click())
    expect(phone.signOut).toHaveBeenCalledOnce()
    await act(async () => done())
  })

  it("allows another sign-out when native takes over and the person cancels", async () => {
    const phone = show()
    await act(async () => button().click())
    expect(button().disabled).toBe(false)
    expect(button().textContent).toBe("Sign out this phone")
    await act(async () => button().click())
    expect(phone.signOut).toHaveBeenCalledTimes(2)
  })

  it("says so where the phone couldn't sign out, and takes another try", async () => {
    const signOut = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("Storage is blocked."))
      .mockResolvedValue(undefined)
    show({ signOut })
    act(() => button().click())
    await eventually(() =>
      expect(text()).toContain("Couldn't sign out this phone. Storage is blocked. Try again."),
    )
    expect(button().disabled).toBe(false)
    await act(async () => button().click())
    expect(signOut).toHaveBeenCalledTimes(2)
  })
})
