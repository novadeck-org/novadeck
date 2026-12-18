import type { Page, PageState, SignInClosed } from "@novadeck/core/page"
import { serverUpdateGoneMs } from "@novadeck/core/server-update"
import {
  forgetServerUpdatePresses,
  ownServerUpdateKey,
  setServerUpdatePress,
} from "@novadeck/core/server-update-press"
import { createStore } from "@novadeck/core/store"
import { render, type Rendered } from "@novadeck/test-kit/render"
import { act, createElement } from "react"
import { afterEach, vi } from "vitest"

import { context, describe, expect, it } from "../test"
import { PageGate } from "./PageGate"

// A runner's page in a browser: the sign-in screen until it is signed in, then the app.

const mounted: Rendered[] = []
afterEach(() => mounted.splice(0).forEach((page) => page.unmount()))

const fakePage = (
  initial: PageState,
  why: SignInClosed = "full",
  tunnel = false,
  command: string | null = "novadeck-server",
) => {
  const unchecked = createStore(false)
  const targetName = createStore<string | undefined>(undefined)
  const moved = createStore(false)
  const pairFailed = createStore(false)
  const state = createStore<PageState>(initial)
  const closed = createStore<SignInClosed | null>(initial === "sign-in-closed" ? why : null)
  const session = createStore(0)
  const page: Page = {
    state,
    closed,
    command: createStore(command),
    signIn: vi.fn<(code: string) => void>(),
    signInAgain: vi.fn<() => void>(),
    retry: vi.fn<() => void>(),
    signOut: vi.fn<() => Promise<void>>(async () => {}),
    ...(tunnel && {
      tunnel: {
        pair: vi.fn<() => void>(),
        pairFailed,
        unheard: createStore(false),
        unchecked,
        targetName,
        moved,
      },
    }),
  }
  return { page, state, session, unchecked, targetName, moved, pairFailed }
}

const show = (
  initial: PageState,
  why?: SignInClosed,
  tunnel?: boolean,
  command?: string | null,
) => {
  const fake = fakePage(initial, why, tunnel, command)
  const app = vi.fn<() => React.ReactElement>(() => createElement("p", null, "The app"))
  mounted.push(render(createElement(PageGate, { page: fake.page, session: fake.session, app })))
  return { ...fake, app }
}

const text = (): string => document.body.textContent ?? ""
const button = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find((each) => each.textContent?.trim() === name)
const field = (): HTMLInputElement | null =>
  document.querySelector('input[aria-label="Sign-in code"]')
const type = (input: HTMLInputElement, value: string): void =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })

describe("the page's gate", () => {
  context("signed in", () => {
    it("shows the app, and starts it again for each new sign-in", () => {
      const { session, app } = show("signed-in")
      expect(text()).toContain("The app")
      act(() => session.update((count) => count + 1))
      expect(app).toHaveBeenCalledTimes(2)
    })
  })

  context("needing a sign-in", () => {
    it("takes a typed code, and says where to get one", () => {
      const { page } = show("needs-sign-in")
      expect(text()).not.toContain("The app")
      expect(text()).toContain("Preferences > Machines > Advanced > Direct browser sign-in")
      expect(text()).toContain("Or on the server itself")
      expect(text()).toContain("Run novadeck-server sign-in.")
      type(field()!, "k7qm2d9x")
      expect(field()!.value).toBe("K7QM-2D9X")
      expect(button("Sign in")!.disabled).toBe(true)
      type(field()!, "k7qm2d9xpr4thv8n")
      act(() => button("Sign in")!.click())
      expect(page.signIn).toHaveBeenCalledWith("K7QM-2D9X-PR4T-HV8N")
    })

    it("takes a pasted link whole", () => {
      const { page } = show("needs-sign-in")
      type(field()!, "https://vps.example/#sign-in=K7QM-2D9X-PR4T-HV8N")
      act(() => button("Sign in")!.click())
      expect(page.signIn).toHaveBeenCalledWith("https://vps.example/#sign-in=K7QM-2D9X-PR4T-HV8N")
    })

    it("names the server by the address the browser shows, never by its name", () => {
      show("needs-sign-in")
      expect(text()).toContain(location.host)
    })

    it("shows the app once the page signs in", () => {
      const { state } = show("needs-sign-in")
      act(() => state.update(() => "signed-in"))
      expect(text()).toContain("The app")
    })
  })

  it("says a refused code was refused, and takes another", () => {
    show("code-refused")
    expect(text()).toContain("That code didn't work")
    expect(field()!.getAttribute("aria-invalid")).toBe("true")
  })

  it("keeps the code while it is checked, and offers nothing to press", () => {
    const { state } = show("needs-sign-in")
    type(field()!, "k7qm2d9xpr4thv8n")
    act(() => state.update(() => "signing-in"))
    expect(field()!.readOnly).toBe(true)
    expect(document.querySelectorAll("button")).toHaveLength(0)
    act(() => state.update(() => "code-refused"))
    expect(field()!.value).toBe("K7QM-2D9X-PR4T-HV8N")
  })

  it("offers to sign in again where this browser was signed out", () => {
    const { page } = show("signed-out-here")
    expect(text()).toContain("This browser was signed out")
    act(() => button("Sign in again")!.click())
    expect(page.signInAgain).toHaveBeenCalled()
  })

  it("offers to try again where the runner can't be reached", () => {
    const { page } = show("unreachable")
    expect(text()).toContain("Can't reach")
    // A server's page signs out from the app's Machines page, not here.
    expect(button("Sign out this phone")).toBeUndefined()
    act(() => button("Try now")!.click())
    expect(page.retry).toHaveBeenCalled()
  })

  it("says a server is away for the update this tab started, then when it's been too long", () => {
    vi.useFakeTimers()
    try {
      setServerUpdatePress(ownServerUpdateKey, { from: "1.21.2", at: Date.now(), lastAt: null })
      show("unreachable")
      expect(text()).toContain("It's restarting for its update. Novadeck reconnects on its own.")
      act(() => vi.advanceTimersByTime(serverUpdateGoneMs + 5_000))
      expect(text()).toContain(
        "This server hasn't answered since its update restarted it. Check its service there: journalctl --user -u novadeck-server.",
      )
    } finally {
      act(() => forgetServerUpdatePresses())
      vi.useRealTimers()
    }
  })

  it("says why a runner takes no sign-in now, and tries the code again when asked", () => {
    const { page } = show("sign-in-closed")
    expect(text()).toContain("as many devices signed in as it takes")
    act(() => button("Try again")!.click())
    expect(page.retry).toHaveBeenCalled()
  })

  it("keeps the code through a closed sign-in, and focuses it once refused", () => {
    const { state } = show("needs-sign-in")
    type(field()!, "k7qm2d9xpr4thv8n")
    act(() => state.update(() => "sign-in-closed"))
    act(() => state.update(() => "code-refused"))
    expect(field()!.value).toBe("K7QM-2D9X-PR4T-HV8N")
    expect(document.activeElement).toBe(field())
  })

  it("says where to turn Machines on where it's off there", () => {
    show("sign-in-closed", "off")
    expect(text()).toContain("Machines is off on this server")
    expect(text()).toContain(
      "Turn it on in Preferences > Experimental where you use Novadeck, or run novadeck-server sign-in on the server. Then try again.",
    )
  })

  it("names no command where its runner says none, as a desktop app's or a bare runner's", () => {
    show("needs-sign-in", undefined, false, null)
    expect(text()).toContain("Preferences > Machines > Advanced > Direct browser sign-in")
    expect(text()).not.toContain("Or on the server itself")
    expect(text()).not.toContain("sign-in.")
    mounted.splice(0).forEach((page) => page.unmount())
    show("sign-in-closed", "off", false, null)
    expect(text()).toContain(
      "Turn it on in Preferences > Experimental where you use Novadeck. Then try again.",
    )
  })

  context("a phone's page over the tunnel", () => {
    it("pairs only through the loader, leaving manual codes on the web page", () => {
      const { page } = show("needs-sign-in", undefined, true)
      expect(text()).toContain("Pair this phone")
      expect(text()).not.toContain("Direct browser sign-in")
      expect(text()).not.toContain("novadeck-server sign-in")
      expect(field()).toBeNull()
      act(() => button("Pair this phone")!.click())
      expect(page.tunnel!.pair).toHaveBeenCalledOnce()
      expect(page.signIn).not.toHaveBeenCalled()
    })

    it.each(["needs-sign-in", "signed-out-here"] as const)(
      "keeps Pair available with an inline error on %s",
      (state) => {
        const { pairFailed } = show(state, undefined, true)
        act(() => pairFailed.update(() => true))
        expect(document.querySelector('[role="alert"]')?.textContent).toContain(
          "Couldn't open pairing",
        )
        expect(button(state === "needs-sign-in" ? "Pair this phone" : "Pair again")?.disabled).toBe(
          false,
        )
        expect(text()).not.toContain("Can't reach your computer")
        act(() => pairFailed.update(() => false))
        expect(text()).not.toContain("Couldn't open pairing")
      },
    )

    it("names your computer, not the relay's address, where it can't be reached", () => {
      show("unreachable", undefined, true)
      expect(text()).toContain("Can't reach your computer")
      expect(text()).toContain("If it's asleep, wake it.")
    })

    it("says the connection didn't check out, not to wake the computer, and offers a new QR code", () => {
      const { page, unchecked } = show("unreachable", undefined, true)
      act(() => unchecked.update(() => true))
      expect(text()).toContain("Couldn't check the connection to your computer")
      expect(text()).toContain("Nothing was opened. Novadeck keeps trying.")
      expect(text()).not.toContain("Can't reach")
      expect(text()).not.toContain("wake it")
      act(() => button("Scan a new QR code")!.click())
      expect(page.tunnel!.pair).toHaveBeenCalledOnce()
      expect(button("Try now")).toBeDefined()
    })

    it("lets a phone whose computer is gone sign itself out from Can't reach", async () => {
      const { page } = show("unreachable", undefined, true)
      let fail: (error: Error) => void = () => {}
      vi.mocked(page.signOut).mockImplementationOnce(
        () => new Promise((_, reject) => (fail = reject)),
      )
      expect(text()).toContain("Computer gone for good?")
      expect(text()).toContain("Your computer lists it until you sign it out there.")
      act(() => button("Sign out this phone")!.click())
      expect(page.signOut).toHaveBeenCalledOnce()
      expect(button("Signing out…")?.disabled).toBe(true)
      expect(button("Try now")?.disabled).toBe(true)
      await act(async () => fail(new Error("Storage is blocked.")))
      expect(text()).toContain("Couldn't sign out this phone. Storage is blocked. Try again.")
      expect(button("Sign out this phone")?.disabled).toBe(false)
    })

    it("says the relay needs an update, and loads the page again from Reload", () => {
      const { page } = show("relay-outdated", undefined, true)
      expect(text()).toContain("This relay needs an update")
      expect(field()).toBeNull()
      act(() => button("Reload")!.click())
      expect(page.retry).toHaveBeenCalledOnce()
    })

    it("says the computer still lists a phone that signed out while it couldn't be told", () => {
      const { page } = show("needs-sign-in", undefined, true)
      expect(text()).not.toContain("still lists this phone")
      act(() =>
        (page.tunnel!.unheard as ReturnType<typeof createStore<boolean>>).update(() => true),
      )
      expect(text()).toContain("Pair this phone")
      expect(text()).toContain(
        "Your computer didn't hear you sign out. It lists this phone until you sign it out there.",
      )
    })

    it("says the computer needs an update, and loads the page again from Reload", () => {
      const { page } = show("computer-outdated", undefined, true)
      expect(text()).toContain("Your computer needs an update")
      expect(text()).toContain("Update Novadeck on your computer")
      expect(field()).toBeNull()
      act(() => button("Reload")!.click())
      expect(page.retry).toHaveBeenCalledOnce()
    })

    it("pairs again once signed out from another device", () => {
      const { page } = show("signed-out-here", undefined, true)
      expect(text()).toContain("This phone was signed out")
      act(() => button("Pair again")!.click())
      expect(page.tunnel!.pair).toHaveBeenCalledOnce()
      expect(page.signInAgain).not.toHaveBeenCalled()
    })

    it("names an offline target only while the guest reports that exact pin", () => {
      const { targetName } = show("unreachable", undefined, true)
      expect(text()).not.toContain("Open Novadeck on")
      act(() => targetName.update(() => "Work laptop"))
      expect(text()).toContain("Open Novadeck on Work laptop to reach it.")
      act(() => targetName.update(() => "Studio"))
      expect(text()).toContain("Open Novadeck on Studio to reach it.")
      expect(text()).not.toContain("Work laptop")
      act(() => targetName.update(() => undefined))
      expect(text()).not.toContain("Open Novadeck on")
      expect(text()).not.toContain("Studio")
      expect(text()).toContain("If it's asleep, wake it.")
    })

    it("keeps sign-out usable after native confirmation is handed off or cancelled", async () => {
      const { page } = show("unreachable", undefined, true)
      act(() => button("Sign out this phone")!.click())
      expect(page.signOut).toHaveBeenCalledOnce()
      await act(async () => {})
      expect(button("Sign out this phone")!.disabled).toBe(false)
      expect(button("Try now")!.disabled).toBe(false)
      act(() => button("Sign out this phone")!.click())
      await act(async () => {})
      expect(page.signOut).toHaveBeenCalledTimes(2)
      expect(text()).not.toContain("Couldn't sign out")
    })

    it("shows moved advice only after authenticated retirement and offers pairing from any machine", () => {
      const { page, moved } = show("signed-out-here", undefined, true)
      expect(text()).not.toContain("now part of your Novadeck")
      act(() => moved.update(() => true))
      expect(text()).toContain(
        "This computer is now part of your Novadeck. Pair this phone again from any of your machines.",
      )
      expect(field()).toBeNull()
      act(() => button("Pair again")!.click())
      expect(page.tunnel!.pair).toHaveBeenCalledOnce()
      expect(page.signOut).not.toHaveBeenCalled()
    })
  })
})
