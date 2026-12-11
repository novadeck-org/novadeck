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
  removed,
  toAdd,
  toComputers,
  toRemove,
  wentWrong,
  type State,
} from "./state"

// The shell at work: it asks native code for the list, draws the screen, and carries out what
// the person taps. Each step's rule is in state.ts; this is where the phone is reached.

export type Shell = {
  /** Lets go of native code's events and the window's. */
  readonly stop: () => Promise<void>
}

const rectOf = (slot: Element): Rect => {
  const { x, y, width, height } = slot.getBoundingClientRect()
  return { x, y, width, height }
}

export const startShell = async (options: {
  readonly root: HTMLElement
  readonly computers: ComputerViewPlugin
  readonly platform: Platform
}): Promise<Shell> => {
  const { root, computers, platform } = options
  let state: State = initial
  let placed = false

  // The system's Paste button sits over the Add screen's slot, and goes when the screen does.
  const placePaste = (): void => {
    if (platform !== "ios") return
    const slot = root.querySelector(`[${pasteSlot}]`)
    if (!slot && !placed) return
    placed = slot !== null
    void computers.pasteControl({ rect: slot ? rectOf(slot) : null })
  }

  const show = (next: State): void => {
    state = next
    render(root, state, actions, platform)
    placePaste()
  }

  const refresh = async (): Promise<void> => show(listed(state, await computers.list()))

  /** Runs a step that calls native code. One that fails says so, over the list as it now is. */
  const run = (step: () => Promise<void>): void => {
    void step().catch(async () => {
      show(wentWrong(state))
      await refresh().catch(() => undefined)
    })
  }

  const afterAdd = async (result: AddResult): Promise<void> => {
    // The list first, so an added computer has its row when its view closes.
    if (result.outcome === "opened") await refresh()
    show(added(state, result))
  }

  const actions: Actions = {
    open: (id) => run(() => computers.open({ id })),
    edit: (id) => show(toRemove(state, id)),
    add: () => show(toAdd(state)),
    back: () => show(toComputers(state)),
    scan: () => run(async () => afterAdd(await computers.scan())),
    paste: () => run(async () => afterAdd(await computers.paste())),
    openInBrowser: () => run(() => computers.openInBrowser()),
    rename: (id, name) =>
      run(async () => {
        const trimmed = name.trim()
        if (trimmed !== "") await computers.rename({ id, name: trimmed })
        await refresh()
      }),
    askRemove: () => show(asked(state)),
    keep: () => show(kept(state)),
    remove: (id) =>
      run(async () => {
        const { gone } = await computers.clear({ id })
        show(removed(state, id, gone))
        await refresh()
      }),
  }

  const handles: ListenerHandle[] = await Promise.all([
    computers.addListener("added", (result) => run(() => afterAdd(result))),
    computers.addListener("paired", () => run(refresh)),
    computers.addListener("reachedApp", () => run(refresh)),
    computers.addListener("closed", (event) =>
      run(async () => {
        show(closed(state, event))
        await refresh()
      }),
    ),
    computers.addListener("failed", (event) =>
      run(async () => {
        show(failed(state, event))
        await refresh()
      }),
    ),
  ])

  // The slot moves with the layout: a rotation, a scroll, the keyboard.
  const moved = (): void => placePaste()
  // The list may have changed while the app was away.
  const back = (): void => {
    if (document.visibilityState === "visible") run(refresh)
  }
  window.addEventListener("resize", moved)
  window.addEventListener("scroll", moved, { passive: true })
  document.addEventListener("visibilitychange", back)

  show(state)
  await refresh().catch(() => show(wentWrong(listed(state, { computers: [] }))))

  return {
    stop: async () => {
      window.removeEventListener("resize", moved)
      window.removeEventListener("scroll", moved)
      document.removeEventListener("visibilitychange", back)
      await Promise.all(handles.map((handle) => handle.remove()))
    },
  }
}
