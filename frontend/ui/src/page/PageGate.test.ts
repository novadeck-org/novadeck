import type { Page, PageState, SignInClosed } from "@novadeck/core/page"
import { createStore } from "@novadeck/core/store"
import { render, type Rendered } from "@novadeck/test-kit/render"
import { act, createElement } from "react"
import { afterEach, vi } from "vitest"

import { context, describe, expect, it } from "../test"
import { PageGate } from "./PageGate"

// A runner's page in a browser: what it says until it is signed in, then the app.

const mounted: Rendered[] = []
afterEach(() => mounted.splice(0).forEach((page) => page.unmount()))

const fakePage = (initial: PageState) => {
  const state = createStore<PageState>(initial)
  const closed = createStore<SignInClosed | null>(initial === "sign-in-closed" ? "full" : null)
  const session = createStore(0)
  const page: Page = {
    state,
    closed,
    signIn: vi.fn<(code: string) => void>(),
    signInAgain: vi.fn<() => void>(),
    retry: vi.fn<() => void>(),
    signOut: vi.fn<() => Promise<void>>(async () => {}),
  }
  return { page, state, session }
}

const show = (initial: PageState) => {
  const fake = fakePage(initial)
  const app = vi.fn<() => React.ReactElement>(() => createElement("p", null, "The app"))
  mounted.push(render(createElement(PageGate, { page: fake.page, session: fake.session, app })))
  return { ...fake, app }
}

const text = (): string => document.body.textContent ?? ""

describe("the page's gate", () => {
  context("signed in", () => {
    it("shows the app, and starts it again for each new sign-in", () => {
      const { session, app } = show("signed-in")
      expect(text()).toContain("The app")
      act(() => session.update((count) => count + 1))
      expect(app).toHaveBeenCalledTimes(2)
    })
  })

  it("says how a page needing a sign-in signs in, and shows the app once it is", () => {
    const { state } = show("needs-sign-in")
    expect(text()).not.toContain("The app")
    expect(text()).toContain("Open a sign-in link")
    expect(text()).toContain("Preferences > Machines > Sign in a phone or browser")
    act(() => state.update(() => "signed-in"))
    expect(text()).toContain("The app")
  })

  it("says a refused link was refused", () => {
    show("code-refused")
    expect(text()).toContain("That link didn't work")
  })

  it("says a browser signed out was signed out", () => {
    show("signed-out-here")
    expect(text()).toContain("This browser was signed out")
  })

  it("says the runner can't be reached, and that it keeps trying", () => {
    show("unreachable")
    expect(text()).toContain("Can't reach the runner. Novadeck keeps trying on its own.")
  })

  it("says why a runner takes no sign-in now, and tries the link again when asked", () => {
    const { page } = show("sign-in-closed")
    expect(text()).toContain("as many browsers signed in as it takes")
    const again = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Try again",
    )
    act(() => again?.click())
    expect(page.retry).toHaveBeenCalled()
  })
})
