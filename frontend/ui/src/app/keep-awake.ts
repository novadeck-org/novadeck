import type { Backend } from "@novadeck/core/port"

import { awakeChoice, keepAwakeOn, keepAwakeWish, type UiStore } from "./ui-store"

// What it reads of the UI store, and the one thing it changes: a choice whose time ran out.
type KeepAwakeSource = Pick<UiStore, "getSnapshot" | "subscribe" | "update">

// The longest the watch waits before checking the choice's end against the clock again: timers
// stop while the computer sleeps, and the clock may be set.
const longestWait = 60_000

/**
 * Tells the app what the person wishes of keeping the computer awake: at once, from this
 * device's saved preferences, and each time they change. An app that takes a wish (`keepAwakeFor`)
 * hears it whole, with the time it ends, which it keeps itself; an older one hears only whether
 * to keep awake while agents work (`keepAwake`). Where the page can't (a browser) there is
 * nothing to tell. A timed choice that has run out is cleared from the preferences, so the
 * footer's cup and the app agree: back to agents at work alone. Returns the stop.
 */
export const watchKeepAwake = (
  ui: KeepAwakeSource,
  app: Pick<Backend, "keepAwake" | "keepAwakeFor">,
  now: () => number = Date.now,
): (() => void) => {
  const { keepAwake, keepAwakeFor } = app
  if (!keepAwake && !keepAwakeFor) return () => {}
  let told: string | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const tell = (): void => {
    clearTimeout(timer)
    timer = undefined
    const state = ui.getSnapshot()
    const at = now()
    const saved = state.preferences.stayAwakeFor
    if (saved && !awakeChoice(state, at) && state.preferences.stayAwake) {
      // Over: cleared, which comes back here as a change.
      ui.update((current) => ({
        ...current,
        preferences: { ...current.preferences, stayAwakeFor: null },
      }))
      return
    }
    if (saved?.until != null && state.preferences.stayAwake)
      timer = setTimeout(tell, Math.min(Math.max(0, saved.until - at) + 50, longestWait))
    if (keepAwakeFor) {
      const wish = keepAwakeWish(state, at)
      const key = JSON.stringify(wish)
      if (key === told) return
      told = key
      keepAwakeFor(wish)
      return
    }
    const on = keepAwakeOn(state)
    if (String(on) === told) return
    told = String(on)
    keepAwake?.(on)
  }
  tell()
  const stop = ui.subscribe(tell)
  return () => {
    stop()
    clearTimeout(timer)
  }
}
