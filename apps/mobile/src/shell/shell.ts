import type { AddResult, ComputerViewPlugin, Rect } from "../computers/plugin"
import { pasteSlot, render, type Actions, type Platform } from "./render"
import { added, closed, failed, handlesBack, initial, type State } from "./state"

export type Shell = { readonly stop: () => Promise<void> }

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
  let state: State = { screen: "loading" }
  let stopped = false
  let busy = false
  // The page can report a failure before the link's plugin call returns its row id.
  type PageEvent = (current: State) => State
  let early: PageEvent | undefined
  let pasteAt = "null"
  let over = false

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
    if (stopped) return
    state = next
    if (over !== handlesBack(state)) {
      over = !over
      computers.overList({ over }).catch(none)
    }
    render(root, state, actions, platform)
    placePaste()
  }

  const run = async (step: () => Promise<void>): Promise<void> => {
    if (busy || stopped) return
    busy = true
    try {
      await step()
    } catch {
      show({ screen: "blocked", why: "error" })
    } finally {
      early = undefined
      busy = false
    }
  }

  const resume = async (): Promise<void> => {
    const next = initial(await computers.list())
    if (stopped) return
    show(next)
    if (next.screen === "opening") {
      try {
        await computers.open({ id: next.id })
      } catch {
        show(failed(state, { id: next.id, kind: "load" }))
      }
    }
  }

  const pageEvent = (apply: PageEvent): void => {
    if (busy && state.screen !== "opening") early = apply
    else show(apply(state))
  }
  const receive = (result: AddResult, from: State = state): void => {
    const next = added(from, result)
    show(early && next.screen === "opening" ? early(next) : next)
    early = undefined
  }

  const finish = async (replace: boolean): Promise<void> => {
    const result = await computers.finish({ replace })
    receive(result, { screen: "pair" })
  }

  const actions: Actions = {
    retry: () =>
      void run(async () => {
        await computers.cancelReplacement()
        await resume()
      }),
    pair: () => {
      if (state.screen === "failure" || state.screen === "opening")
        show({ screen: "pair", pool: { id: state.id, state: "paired" } })
    },
    unpair: () => {
      if (state.screen === "failure" || state.screen === "opening")
        show({ screen: "confirm", id: state.id, replace: false })
    },
    confirm: () =>
      void run(async () => {
        if (state.screen !== "confirm") return
        const { id, replace } = state
        const { told } = await computers.unpair({ id, replace })
        if (told) await finish(replace)
        else show({ screen: "warning", replace })
      }),
    finish: () =>
      void run(async () => {
        if (state.screen === "warning") await finish(state.replace)
      }),
    back: () =>
      void run(async () => {
        if (!handlesBack(state)) return
        await computers.cancelReplacement()
        await resume()
      }),
    scan: () => void run(async () => receive(await computers.scan())),
    paste: () => void run(async () => receive(await computers.paste())),
    openInBrowser: () => void run(() => computers.openInBrowser()),
  }

  // Register before the first load. A page may fail as soon as it opens.
  const handles = [
    computers.addListener("added", (result) => receive(result)),
    computers.addListener("back", () => {
      over = false
      actions.back()
    }),
    computers.addListener("closed", (event) => pageEvent((current) => closed(current, event))),
    computers.addListener("failed", (event) => pageEvent((current) => failed(current, event))),
  ].map((handle) => handle.catch(none))

  window.addEventListener("resize", placePaste)
  window.addEventListener("scroll", placePaste, { passive: true })
  await run(resume)

  return {
    stop: async () => {
      stopped = true
      if (over) await computers.overList({ over: false }).catch(none)
      window.removeEventListener("resize", placePaste)
      window.removeEventListener("scroll", placePaste)
      placePaste()
      await Promise.all(handles.map(async (handle) => (await handle)?.remove()))
    },
  }
}
