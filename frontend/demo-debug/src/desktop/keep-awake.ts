import { createKeepAwake, type KeepAwakeWish } from "@novadeck/core/desktop/keep-awake"
import type { Backend } from "@novadeck/core/port"

import type { DemoActionGroup } from "../types"

// The preview page's stand-in for the desktop app's keeping the computer awake, so Preferences'
// Keep awake rows and the footer's coffee cup show and work there. It holds by the app's own
// rule, `createKeepAwake`, with the panel standing in for the runner's word that an agent is at
// work (`working`). What the app would be told, and whether it holds, is marked on the page's
// root for a look in the inspector: `data-keep-awake` (the switch), `data-keep-awake-always`
// and `data-keep-awake-until` (the wish), and `data-keep-awake-holding`.
export const createDemoKeepAwake = () => {
  const listeners = new Set<(holding: boolean) => void>()
  const app = createKeepAwake(() => ({ release: () => {} }), {
    changed: (holding) => {
      document.documentElement.dataset.keepAwakeHolding = String(holding)
      listeners.forEach((listener) => listener(holding))
    },
  })
  const tell = (wish: KeepAwakeWish): void => {
    const { dataset } = document.documentElement
    dataset.keepAwake = String(wish.on)
    dataset.keepAwakeAlways = String(wish.always)
    dataset.keepAwakeUntil = String(wish.until)
    dataset.keepAwakeHolding = String(app.holding())
    app.wish(wish)
  }
  return {
    keepAwake: ((on) => tell({ on, always: false, until: null })) as NonNullable<
      Backend["keepAwake"]
    >,
    keepAwakeFor: tell as NonNullable<Backend["keepAwakeFor"]>,
    keepAwakeHolding: ((listener) => {
      listeners.add(listener)
      listener(app.holding())
      return () => void listeners.delete(listener)
    }) as NonNullable<Backend["keepAwakeHolding"]>,
    // Whether an agent is at work, as the runner would say.
    setWorking: app.working,
  }
}

export const demoKeepAwake = createDemoKeepAwake()

export const keepAwakeGroup: DemoActionGroup = {
  section: "App",
  title: "Keep awake",
  actions: [
    {
      label: "An agent works",
      hint: "With Keep awake on and the cup on While agents work, the footer's cup turns to the page's ink and its steam breathes: the computer is being kept awake; on a timed choice or Until you turn it off it did already",
      run: () => demoKeepAwake.setWorking(true),
    },
    {
      label: "No agent works",
      hint: "On While agents work, the cup goes quiet, its tooltip says no agent is working; a timed choice or Until you turn it off keeps holding",
      run: () => demoKeepAwake.setWorking(false),
    },
  ],
}
