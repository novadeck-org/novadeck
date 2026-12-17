import type { Machine, Machines } from "@novadeck/core/machines"
import type { Browsers, Door, SignedInBrowser } from "@novadeck/core/page"
import { createStore } from "@novadeck/core/store"
import { render, type Rendered } from "@novadeck/test-kit/render"
import { act, createElement, Fragment } from "react"
import { afterEach, vi } from "vitest"

import { context, describe, eventually, expect, it } from "../test"
import { BrowsersList, DirectSignIn, ThisBrowser } from "./Browsers"

// Preferences > Machines > Browsers: signing in a browser through a machine's door, and every
// browser signed in, through the seam alone.

vi.hoisted(() => {
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
})

const mounted: Rendered[] = []
afterEach(() => mounted.splice(0).forEach((page) => page.unmount()))

const laptop: Machine = {
  id: "0b9d6c43-6d2e-4b8a-9f51-3c2a7e1d5f60",
  word: "laptop",
  name: "laptop",
  state: "connected",
}
const vps: Machine = {
  id: "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a",
  word: "vps",
  name: "vps",
  state: "connected",
}

type Row = Omit<SignedInBrowser, "rename" | "signOut">

const phone: Row = {
  id: "p".repeat(22),
  name: "Firefox on Android",
  through: vps.id,
  lastSeenAt: null,
  connected: true,
  thisOne: false,
}
const here: Row = {
  id: "h".repeat(22),
  name: "Chrome on Linux",
  through: vps.id,
  lastSeenAt: 1,
  connected: false,
  thisOne: true,
}

const fakeBrowsers = (listed: readonly Row[] | null, doors: Readonly<Record<string, Door>>) => {
  const calls: string[] = []
  const list = createStore<readonly SignedInBrowser[] | null>(null)
  const rows = (each: readonly Row[] | null): readonly SignedInBrowser[] | null =>
    each?.map((browser) => ({
      ...browser,
      rename: async (name: string) => {
        calls.push(`rename ${browser.id} ${name}`)
      },
      signOut: async () => {
        calls.push(`sign out ${browser.id}`)
        list.update((now) => now?.filter((other) => other.id !== browser.id) ?? null)
      },
    })) ?? null
  list.update(() => rows(listed))
  const browsers: Browsers = {
    list,
    doors: createStore(doors),
    signInLink: async (machine) => {
      calls.push(`link ${machine}`)
      return {
        url: `https://${machine}.example/#sign-in=K7QM-2D9X-PR4T-HV8N`,
        code: "K7QM-2D9X-PR4T-HV8N",
        expiresAt: Date.now() + 600_000,
      }
    },
  }
  return { browsers, calls }
}

const show = (
  followed: readonly Machine[],
  browsers: Browsers,
  phoneOrigin: string | null = null,
): void => {
  const machines: Machines = { here: laptop.id, list: createStore(followed), browsers }
  mounted.push(
    render(
      createElement(
        Fragment,
        null,
        createElement(DirectSignIn, { machines }),
        createElement(BrowsersList, { machines, phoneOrigin }),
      ),
    ),
  )
}

const text = (): string => document.body.textContent ?? ""
const button = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => each.textContent === name || each.getAttribute("aria-label") === name,
  )

const answerSignOut = async (label = "Sign out"): Promise<void> => {
  await eventually(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull())
  act(() =>
    [...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button')]
      .find((item) => item.textContent === label)!
      .click(),
  )
}

const throughVps: Record<string, Door> = {
  [laptop.id]: { reason: "desktop" },
  [vps.id]: { url: "https://vps.example/" },
}

describe("Browsers", () => {
  it("makes a sign-in link through the one door open, to open, with its code", async () => {
    const { browsers, calls } = fakeBrowsers([], throughVps)
    show([laptop, vps], browsers)
    expect(document.querySelector('[role="combobox"]')).toBeNull()
    act(() => button("Get code")!.click())
    await eventually(() =>
      expect(document.querySelector("a")?.getAttribute("href")).toBe(
        `https://${vps.id}.example/#sign-in=K7QM-2D9X-PR4T-HV8N`,
      ),
    )
    expect(
      document.querySelector<HTMLInputElement>('input[aria-label="Sign-in code"]')!.value,
    ).toBe("K7QM-2D9X-PR4T-HV8N")
    expect(text()).toContain("Valid once until")
    act(() => button("New code")!.click())
    await eventually(() => expect(calls).toEqual([`link ${vps.id}`, `link ${vps.id}`]))
  })

  it("opens a direct code in a dismissible dialog and keeps it out of the device list", async () => {
    const { browsers } = fakeBrowsers([], throughVps)
    const machines: Machines = { here: laptop.id, list: createStore([laptop, vps]), browsers }
    mounted.push(render(createElement(BrowsersList, { machines })))
    expect(button("Get code")).toBeUndefined()
    mounted.push(render(createElement(DirectSignIn, { machines })))
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    act(() => button("Get code")!.click())
    await eventually(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull())
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain(
      "Keep this code private.",
    )
    act(() => button("Close sign-in code")!.click())
    await eventually(() =>
      expect(document.querySelector('[role="dialog"]')?.hasAttribute("inert") ?? true).toBe(true),
    )
  })

  it("shows the link as text in a browser signed in already, so opening it spends nothing", async () => {
    const { browsers } = fakeBrowsers([here], throughVps)
    show([laptop, vps], browsers)
    act(() => button("Get code")!.click())
    await eventually(() => expect(text()).toContain(`${vps.id}.example/#sign-in=`))
    expect(document.querySelector("a")).toBeNull()
  })

  it("offers which machine to sign in through only where more than one door is open", () => {
    const { browsers } = fakeBrowsers([], {
      [laptop.id]: { url: "https://laptop.example/" },
      [vps.id]: { url: "https://vps.example/" },
    })
    show([laptop, vps], browsers)
    expect(document.body.querySelector('[role="combobox"]')).not.toBeNull()
  })

  context("with no door open", () => {
    it("says why, and makes no link", () => {
      const { browsers, calls } = fakeBrowsers([], {
        [laptop.id]: { reason: "desktop" },
        [vps.id]: { reason: "no-address" },
      })
      show([laptop, vps], browsers)
      expect(button("Get code")).toBeUndefined()
      expect(text()).not.toContain("Direct browser sign-in")
      expect(calls).toEqual([])
    })
  })

  it("lists the browsers signed in, this one marked, and signs one out", async () => {
    const { browsers, calls } = fakeBrowsers([phone, here], throughVps)
    show([laptop, vps], browsers)
    expect(text()).toContain("Firefox on Android")
    expect(text()).toContain("Connected now · through vps")
    expect(document.querySelector(`[data-browser="${phone.id}"]`)!.hasAttribute("data-on")).toBe(
      true,
    )
    expect(text()).toContain("Chrome on Linux · This browser")
    expect(button("Sign out Chrome on Linux")).toBeUndefined()
    act(() => button("Sign out Firefox on Android")!.click())
    await answerSignOut()
    await eventually(() => expect(text()).not.toContain("Firefox on Android"))
    expect(calls).toEqual([`sign out ${phone.id}`])
  })

  it("keeps the session when sign-out is canceled", async () => {
    const { browsers, calls } = fakeBrowsers([phone], throughVps)
    show([laptop, vps], browsers)
    act(() => button("Sign out Firefox on Android")!.click())
    await answerSignOut("Cancel")
    expect(calls).toEqual([])
    expect(button("Sign out Firefox on Android")).toBeDefined()
  })

  it("names the desktop app's own computer as such while it follows no other", () => {
    const { browsers } = fakeBrowsers([{ ...phone, through: laptop.id }], {
      [laptop.id]: { url: "https://laptop.example/" },
    })
    show([], { ...browsers, ownWord: "this computer" })
    expect(text()).toContain("Connected now · through this computer")
  })

  it("marks a phone paired over this computer's tunnel by the origin it signed in from", () => {
    const tunnel = "https://k3vq7mxd2pbn4ryt6wfh5jcg2a.novadeck.link"
    const { browsers } = fakeBrowsers(
      [
        {
          ...phone,
          id: "t".repeat(22),
          name: "Safari on iPhone",
          through: laptop.id,
          origin: tunnel,
        },
        { ...phone, origin: "https://vps.example" },
      ],
      throughVps,
    )
    show([laptop, vps], browsers, tunnel)
    const row = (id: string): string =>
      document.querySelector(`[data-browser="${id}"]`)?.textContent ?? ""
    expect(row("t".repeat(22))).not.toContain("through")
    expect(row(phone.id)).toContain("through vps")
    expect(row(phone.id)).not.toContain("over the relay")
  })

  it("marks no phone where this computer has no tunnel", () => {
    const { browsers } = fakeBrowsers([{ ...phone, origin: null }], throughVps)
    show([laptop, vps], browsers, null)
    expect(text()).not.toContain("over the relay")
  })

  it("renames a browser", async () => {
    const { browsers, calls } = fakeBrowsers([phone], throughVps)
    show([laptop, vps], browsers)
    act(() => button("Rename Firefox on Android")!.click())
    const input = document.querySelector<HTMLInputElement>(
      'input[aria-label="New name for Firefox on Android"]',
    )!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "  Phone ",
      )
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
    act(() => button("Save")!.click())
    await eventually(() => expect(calls).toEqual([`rename ${phone.id} Phone`]))
  })

  it("says so while it's still asking which browsers are signed in, or there are none", () => {
    show([], fakeBrowsers(null, throughVps).browsers)
    expect(text()).toContain("Checking signed-in devices…")
    mounted.splice(0).forEach((page) => page.unmount())
    show([], fakeBrowsers([], throughVps).browsers)
    expect(text()).toContain("No devices signed in.")
  })
})

describe("This browser", () => {
  const showThis = (signOut: () => Promise<void>): void => {
    const browser: SignedInBrowser = { ...here, rename: async () => {}, signOut }
    mounted.push(render(createElement(ThisBrowser, { browser, word: "vps" })))
  }

  it("signs this browser out through the page", async () => {
    const signOut = vi.fn<() => Promise<void>>(async () => {})
    showThis(signOut)
    expect(text()).toContain("Signed in through vps.")
    act(() => button("Sign out Chrome on Linux")!.click())
    await answerSignOut()
    await eventually(() => expect(signOut).toHaveBeenCalled())
  })

  it("says so where the runner didn't answer, and stays signed in", async () => {
    showThis(async () => {
      throw new Error("Novadeck can't reach the runner.")
    })
    act(() => button("Sign out Chrome on Linux")!.click())
    await answerSignOut()
    await eventually(() =>
      expect(text()).toContain(
        "Still signed in through vps. Novadeck can't reach the runner. Try again.",
      ),
    )
  })
})
