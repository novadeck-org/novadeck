import type { Page, PageState } from "@novadeck/core/page"
import { createStore } from "@novadeck/core/store"

// The demo's stand-in for a browser's page a runner serves (core's page.ts): signed in, so the
// demo shows, until the debug panel's Sign-in page group puts it in another state. Its actions
// answer at once: a code with "wrong" in it is refused, any other signs in after a moment, Retry
// reaches the runner, and signing out asks for a sign-in.
export type DemoPage = Page & {
  readonly session: ReturnType<typeof createStore<number>>
  readonly set: (state: PageState) => void
}

const signingMs = 600

const createDemoPage = (): DemoPage => {
  const state = createStore<PageState>("signed-in")
  const session = createStore(0)
  const set = (next: PageState): void => {
    state.update(() => next)
  }
  const begin = (): void => {
    set("signed-in")
    session.update((count) => count + 1)
  }
  return {
    state,
    session,
    set,
    signIn: (code) => {
      set("signing-in")
      setTimeout(
        () => (code.toLowerCase().includes("wrong") ? set("code-refused") : begin()),
        signingMs,
      )
    },
    signInAgain: () => set("needs-sign-in"),
    retry: begin,
    signOut: async () => set("needs-sign-in"),
  }
}

// One for the page: the previews entry's gate and the debug panel share it.
export const demoPage: DemoPage = createDemoPage()
