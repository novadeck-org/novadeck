import type { AddResult, ComputerViewPlugin, ListenerHandle, Rect } from "../computers/plugin"
import { pasteSlot, render, type Actions, type Platform } from "./render"
import {
  added,
  asked,
  closed,
  failed,
  initial,
  kept,
  listed,
  named,
  removed,
  toAdd,
  toComputers,
  toRemove,
  wentWrong,
  type State,
} from "./state"

// The shell at work: it asks native code for the list, draws the screen, and carries out what
// the person taps. Each step's rule is in state.ts; this is where the phone is reached.
//
// A step changes the screen from what just happened, then asks for the list. The list, when it
// comes, only fills the screen in: it never puts back a screen something newer has left.

export type Shell = {
  /** Lets go of native code's events and the window's. */
  readonly stop: () => Promise<void>
}

const rectOf = (slot: Element): Rect => {
  const { x, y, width, height } = slot.getBoundingClientRect()
  return { x, y, width, height }
}

const none = (): undefined => undefined

export const startShell = async (options: {
  readonly root: HTMLElement
  readonly computers: ComputerViewPlugin
  readonly platform: Platform
}): Promise<Shell> => {
  const { root, computers, platform } = options
  let state: State = initial
  let stopped = false
  /** The state last drawn, so a list that changed nothing redraws nothing. */
  let drawn: string | undefined
  /** Where the system's Paste button was last put, so a scroll that didn't move it sends nothing. */
  let pasteAt = "null"
  /** The taps whose calls are still out. */
  const out = new Set<string>()
  /**
   * The phone's Back. A screen over the list has a history entry of its own, so Back returns to
   * the list, and Back on the list leaves the app. `entry` is whether the history holds ours,
   * and `leaving` whether a `history.back()` of ours is still on its way to take it.
   */
  let entry = false
  let leaving = false

  const followHistory = (): void => {
    // While our own Back is on its way the history isn't touched: where a push would land then
    // differs between browsers. `wentBack` catches up once it has landed.
    if (leaving) return
    const over = state.screen.name !== "computers"
    if (over && !entry) {
      entry = true
      history.pushState(null, "")
    } else if (!over && entry) {
      leaving = true
      history.back()
    }
  }

  const wentBack = (): void => {
    if (!entry) return
    entry = false
    if (leaving) {
      // Ours: the screen went to the list already, and may have moved on since.
      leaving = false
      followHistory()
    } else show(toComputers(state))
  }

  // The system's Paste button sits over the Add screen's slot, and goes when the screen does.
  const placePaste = (): void => {
    if (platform !== "ios") return
    const slot = stopped ? null : root.querySelector(`[${pasteSlot}]`)
    const rect = slot ? rectOf(slot) : null
    const at = JSON.stringify(rect)
    if (at === pasteAt) return
    pasteAt = at
    computers.pasteControl({ rect }).catch(none)
  }

  const show = (next: State): void => {
    state = next
    if (stopped) return
    followHistory()
    const now = JSON.stringify(state)
    if (now !== drawn) {
      drawn = now
      render(root, state, actions, platform)
    }
    placePaste()
  }

  const refresh = async (): Promise<void> => show(listed(state, await computers.list()))

  /** Runs a step that calls native code. One that fails says so, over the list as it now is. */
  const run = (step: () => Promise<void>): void => {
    void step().catch(async () => {
      show(wentWrong(state))
      await refresh().catch(none)
    })
  }

  /** Runs a tap's step. The same tap again does nothing while the first one's call is out. */
  const once = (tap: string, step: () => Promise<void>): void => {
    if (out.has(tap)) return
    out.add(tap)
    run(() => step().finally(() => out.delete(tap)))
  }

  const afterAdd = async (result: AddResult): Promise<void> => {
    show(added(state, result))
    if (result.outcome === "opened") await refresh()
  }

  const actions: Actions = {
    // A computer that must pair again has nothing to open: it needs a fresh link.
    open: (id) =>
      state.computers?.find((each) => each.id === id)?.state === "pairAgain"
        ? show(toAdd(state))
        : once(`open ${id}`, () => computers.open({ id })),
    edit: (id) => show(toRemove(state, id)),
    add: () => show(toAdd(state)),
    back: () => show(toComputers(state)),
    retry: () => once("list", async () => show(listed(toComputers(state), await computers.list()))),
    // One Add at a time, by either way in.
    scan: () => once("add", async () => afterAdd(await computers.scan())),
    paste: () => once("add", async () => afterAdd(await computers.paste())),
    openInBrowser: () => once("browser", () => computers.openInBrowser()),
    rename: (id, name) =>
      once(`rename ${id}`, async () => {
        const trimmed = name.trim()
        if (trimmed !== "") await computers.rename({ id, name: trimmed })
        await refresh()
      }),
    askRemove: () => show(asked(state)),
    keep: () => show(kept(state)),
    remove: (id) =>
      once(`remove ${id}`, async () => {
        // Its name now: the list drops the computer as soon as native code starts on it.
        const name = named(state, id)
        const { gone } = await computers.clear({ id })
        show(removed(state, { id, name, gone }))
        await refresh()
      }),
  }

  // Not waited for: a registration native code never answers would leave the page blank.
  const handles: Promise<ListenerHandle | undefined>[] = [
    computers.addListener("added", (result) => run(() => afterAdd(result))).catch(none),
    computers.addListener("paired", () => run(refresh)).catch(none),
    computers.addListener("reachedApp", () => run(refresh)).catch(none),
    computers
      .addListener("closed", (event) =>
        run(async () => {
          show(closed(state, event))
          await refresh()
        }),
      )
      .catch(none),
    computers
      .addListener("failed", (event) =>
        run(async () => {
          show(failed(state, event))
          await refresh()
        }),
      )
      .catch(none),
  ]

  // The slot moves with the layout: a rotation, a scroll, the keyboard.
  const moved = (): void => placePaste()
  // The list may have changed while the app was away.
  const back = (): void => {
    if (document.visibilityState === "visible") run(refresh)
  }
  window.addEventListener("popstate", wentBack)
  window.addEventListener("resize", moved)
  window.addEventListener("scroll", moved, { passive: true })
  document.addEventListener("visibilitychange", back)

  show(state)
  // No list is not an empty list: the screen says it couldn't load, and offers to try again.
  await refresh().catch(() => show(wentWrong(state)))

  return {
    stop: async () => {
      stopped = true
      window.removeEventListener("popstate", wentBack)
      window.removeEventListener("resize", moved)
      window.removeEventListener("scroll", moved)
      document.removeEventListener("visibilitychange", back)
      placePaste()
      await Promise.all(handles.map(async (handle) => (await handle)?.remove()))
    },
  }
}
