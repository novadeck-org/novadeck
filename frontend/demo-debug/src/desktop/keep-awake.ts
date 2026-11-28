import type { KeepAwakeWish } from "@novadeck/core/desktop/keep-awake"
import type { Backend } from "@novadeck/core/port"

import type { DemoActionGroup } from "../types"

// The preview page's stand-in for the desktop app's keeping the computer awake, so Preferences'
// Keep awake rows and the footer's coffee cup show and work there. It holds as the app does: the
// wish is on and an agent is at work, which the panel stands in for (`working`, as the runner
// reports it), or it holds whatever agents do (`always`) and its `until` hasn't come. What the app would be told, and
// whether it holds, is marked on the page's root for a look in the inspector: `data-keep-awake`
// (the switch), `data-keep-awake-always` and `data-keep-awake-until` (the wish), and
// `data-keep-awake-holding`.
export const createDemoKeepAwake = (now: () => number = Date.now) => {
  let wish: KeepAwakeWish = { on: false, always: false, until: null }
  let working = false
  let holding = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const listeners = new Set<(holding: boolean) => void>()
  const mark = (): void => {
    const { dataset } = document.documentElement
    dataset.keepAwake = String(wish.on)
    dataset.keepAwakeAlways = String(wish.always)
    dataset.keepAwakeUntil = String(wish.until)
    dataset.keepAwakeHolding = String(holding)
  }
  const settle = (): void => {
    clearTimeout(timer)
    // The time `always` has left; it ends that alone, never what agents at work hold.
    const left = !wish.always || wish.until === null ? Infinity : wish.until - now()
    const next = wish.on && (working || (wish.always && left > 0))
    if (wish.on && left > 0 && left !== Infinity)
      timer = setTimeout(settle, Math.min(left, 2 ** 31 - 1))
    const changed = next !== holding
    holding = next
    mark()
    if (changed) listeners.forEach((listener) => listener(holding))
  }
  const tell = (next: KeepAwakeWish): void => {
    wish = next
    settle()
  }
  return {
    keepAwake: ((on) => tell({ on, always: false, until: null })) as NonNullable<
      Backend["keepAwake"]
    >,
    keepAwakeFor: tell as NonNullable<Backend["keepAwakeFor"]>,
    keepAwakeHolding: ((listener) => {
      listeners.add(listener)
      listener(holding)
      return () => void listeners.delete(listener)
    }) as NonNullable<Backend["keepAwakeHolding"]>,
    // Whether an agent is at work, as the runner would say.
    setWorking: (next: boolean): void => {
      working = next
      settle()
    },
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
