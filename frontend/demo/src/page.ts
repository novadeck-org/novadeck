import type { Page, PageState, SignInClosed } from "@novadeck/core/page"
import { createStore } from "@novadeck/core/store"

// The demo's stand-in for a browser's page a runner serves (core's page.ts): signed in, so the
// demo shows, until the debug panel's Sign-in page group puts it in another state. Its actions
// answer at once: a code with "wrong" in it (dashes aside) is refused, any other signs in after a
// moment, Retry reaches the runner, and signing out asks for a sign-in (over the tunnel, from Can't
// reach, saying the computer wasn't told).
export type DemoPage = Page & {
  readonly session: ReturnType<typeof createStore<number>>
  // `tunnel` shows the page as a phone's over the tunnel (`Page.tunnel`), until set again;
  // `unheard`, there, as signed out while its computer couldn't be told; `unchecked`, at Can't
  // reach, as where the last try's connection didn't check out.
  readonly set: (
    state: PageState,
    closed?: SignInClosed,
    tunnel?: boolean,
    unheard?: boolean,
    unchecked?: boolean,
  ) => void
}

const signingMs = 600

const createDemoPage = (): DemoPage => {
  const state = createStore<PageState>("signed-in")
  const closed = createStore<SignInClosed | null>(null)
  const session = createStore(0)
  let tunnel = false
  const unheard = createStore(false)
  const unchecked = createStore(false)
  const set = (
    next: PageState,
    why?: SignInClosed,
    over = tunnel,
    untold = false,
    failedCheck = false,
  ): void => {
    tunnel = over
    unheard.update(() => untold)
    unchecked.update(() => failedCheck)
    closed.update(() => (next === "sign-in-closed" ? (why ?? "off") : null))
    state.update(() => next)
  }
  const begin = (): void => {
    set("signed-in")
    session.update((count) => count + 1)
  }
  return {
    state,
    closed,
    // A packaged server's page, which names its command.
    command: createStore<string | null>("novadeck-server"),
    session,
    set,
    signIn: (code) => {
      set("signing-in")
      setTimeout(
        () =>
          code.replaceAll("-", "").toLowerCase().includes("wrong") ? set("code-refused") : begin(),
        signingMs,
      )
    },
    signInAgain: () => set("needs-sign-in"),
    retry: begin,
    // From Can't reach, the computer isn't told.
    signOut: async () =>
      set("needs-sign-in", undefined, tunnel, tunnel && state.getSnapshot() === "unreachable"),
    // The loader's QR screen isn't the demo's: pairing there signs in here.
    get tunnel() {
      return tunnel ? { pair: begin, unheard, unchecked } : undefined
    },
  }
}

// One for the page: the previews entry's gate and the debug panel share it.
export const demoPage: DemoPage = createDemoPage()
