import {
  emptyCompanions,
  isOnBar,
  type Companions,
  type Item,
  type ItemContent,
  type OpenInFileManager,
} from "@novadeck/core/items"
import { emptyBar, messagesKey, type BarKey } from "@novadeck/core/items/companion-bar"
import {
  noMessages,
  type AgentMessage,
  type MessageParty,
  type MessagesState,
  type Messages,
} from "@novadeck/core/messages"
import { activeSession, workspaceReducer, type WorkspaceAction } from "@novadeck/core/state"
import {
  createStore,
  createWorkspaceStore,
  type Store,
  type WorkspaceStore,
} from "@novadeck/core/store"
import { itemFixture, workspaceFixture } from "@novadeck/core/testing"
import type { Workspace } from "@novadeck/core/types"
import { render } from "@novadeck/test-kit/render"
import { act, createElement, useSyncExternalStore, type ComponentProps } from "react"
import { afterEach, beforeEach, vi } from "vitest"

import { createDragSession, DragSessionContext } from "../../bar/drag-session"
import {
  createPanePictures,
  firstMs,
  pageLook,
  PanePicturesContext,
  type PanePictures,
} from "../../pane-pictures"
import {
  createPaneTurns,
  PaneTurnsContext,
  restMs,
  type Pace,
  type PaneTurns,
} from "../../pane-turns"
import { createItemStore, type ItemStore } from "../../store/item-store"
import { context, describe, expect, it } from "../../test"
import { followMessages, noLinks } from "./messages/messages"
import { TerminalCompanion, type ItemCommands } from "./TerminalCompanion"

const agent = (handle: string): MessageParty => ({
  kind: "agent",
  terminalId: `id-${handle}`,
  handle,
  agent: null,
})

// jsdom has no layout and no resizes; the taskbar's drag-to-reorder asks for them.
vi.hoisted(() => {
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
})

// As if the pane's container had resized, for each thing that watches one.
const resizes = new Set<() => void>()
const watchResizes = () =>
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly told: () => void) {}
      observe = () => void resizes.add(this.told)
      unobserve = () => {}
      disconnect = () => void resizes.delete(this.told)
    },
  )

const unmounts: (() => void)[] = []
afterEach(() => unmounts.splice(0).forEach((unmount) => unmount()))

const target = { projectId: "project", workspaceSessionId: "initial" }
const key = { ...target, terminalId: "01" }
const hero = itemFixture("hero", "01", { kind: "image", name: "hero.png", path: "/p/hero.png" })
const shown = (item = hero): WorkspaceAction => ({ type: "item/upsert", target, item })

const notes = itemFixture("notes", "01", {
  kind: "page",
  name: "notes",
  path: null,
  url: "http://x/",
})

// What a terminal does with its bar, as the app's commands would, here only opening,
// minimizing and hiding.
const commandsOf = (workspace: WorkspaceStore): ItemCommands => ({
  undock: () => {},
  place: () => {},
  closeItem: (itemId) => void workspace.dispatch({ type: "item/close", target, itemId }),
  markSeen: () => {},
  openBarTab: (terminalId, barKey) =>
    void workspace.dispatch({ type: "bar/open", target, terminalId, key: barKey }),
  minimizeOnBar: (terminalId, barKeys) => {
    for (const barKey of barKeys)
      void workspace.dispatch({ type: "bar/minimize", target, terminalId, key: barKey })
  },
  closeBarPane: (terminalId) => void workspace.dispatch({ type: "bar/close", target, terminalId }),
  hideOnBar: (terminalId, barKey) =>
    void workspace.dispatch({ type: "bar/hide", target, terminalId, key: barKey }),
  moveBarSlot: () => {},
})

// The first terminal as the app renders it, from the workspace as it stands.
const Terminal = ({
  workspace,
  itemStore,
  messages,
  screen,
  shells,
  onCover,
}: {
  workspace: WorkspaceStore
  itemStore: ItemStore
  messages: Messages | undefined
  shells: ComponentProps<typeof TerminalCompanion>["shells"]
  onCover: ComponentProps<typeof TerminalCompanion>["onCover"]
  // Whether its window is on screen, as its view tells.
  screen: Store<boolean>
}) => {
  const onScreen = useSyncExternalStore(screen.subscribe, screen.getSnapshot)
  const state = useSyncExternalStore(
    workspace.subscribe,
    () => activeSession(workspace.getSnapshot())!.state,
  )
  const props: ComponentProps<typeof TerminalCompanion> = {
    itemStore,
    messages,
    links: noLinks,
    terminalKey: key,
    view: "focus",
    onScreen,
    bar: state.bars["01"] ?? emptyBar,
    items: state.items.filter((item) => isOnBar(item, "01")),
    fresh: state.fresh,
    commands: commandsOf(workspace),
    shells,
    onCover,
    children: createElement("textarea", { "data-terminal-input": "" }),
  }
  return createElement(TerminalCompanion, props)
}

// Renders the terminal as the app does: its item store made first, following the backend and
// the messages only once it has mounted.
const renderTerminal = (
  initial: Workspace,
  messages?: Messages,
  companions: Companions = emptyCompanions(),
  // The panes' turns, as the workspace paces them, and whether its window is on screen.
  // And the pictures they stand in as.
  {
    turns,
    onScreen = true,
    pictures,
    shells,
    onCover,
  }: {
    turns?: PaneTurns
    onScreen?: boolean
    pictures?: PanePictures
    // The background shells of the agents the shells items are from, by terminal id.
    shells?: ComponentProps<typeof TerminalCompanion>["shells"]
    onCover?: (covers: boolean) => void
  } = {},
): {
  container: HTMLElement
  workspace: WorkspaceStore
  itemStore: ItemStore
  // Its window goes off screen or comes back, as its view tells.
  onScreen: (next: boolean) => void
} => {
  const workspace = createWorkspaceStore(initial)
  const itemStore = createItemStore({ companions, workspace })
  const screen = createStore(onScreen)
  const terminal = createElement(Terminal, {
    workspace,
    itemStore,
    messages,
    screen,
    shells,
    onCover,
  })
  const { container, unmount } = render(
    createElement(
      DragSessionContext,
      { value: createDragSession() },
      createElement(
        PanePicturesContext,
        { value: pictures },
        turns ? createElement(PaneTurnsContext, { value: turns }, terminal) : terminal,
      ),
    ),
  )
  unmounts.push(unmount)
  // Following the messages tells the terminal its messages: a render of its own, inside act.
  act(() => {
    unmounts.push(itemStore.connect())
    if (messages) unmounts.push(followMessages(workspace, messages))
  })
  return {
    container,
    workspace,
    itemStore,
    onScreen: (next) => act(() => void screen.update(() => next)),
  }
}

// A message for the terminal from its peer, and the terminal's messages holding them.
const message = (id: string): AgentMessage => ({
  id,
  hop: 1,
  from: agent("fox"),
  to: agent("moth"),
  text: "Ready for review",
  sentAt: 0,
  state: "delivered",
  held: null,
  deliveredAt: 0,
})
const messagesOf = (messages: readonly AgentMessage[]): MessagesState => ({
  ...noMessages,
  terminals: {
    "project/initial/01": {
      terminalId: "id-moth",
      handle: "moth",
      agent: true,
      threads: [
        { id: "th", peer: agent("fox"), hops: 1, idle: 0, held: false, heldFor: null, messages },
      ],
    },
  },
})

const taskbar = (container: HTMLElement) => container.querySelector(".taskbar")
const icon = (container: HTMLElement, name: string) =>
  container.querySelector(`.taskbar-item[aria-label^='${name}']`)

describe("a pane beside its terminal", () => {
  it("offers its divider to a screen reader as what resizes the pane", () => {
    const { container } = renderTerminal(
      workspaceReducer(workspaceReducer(workspaceFixture(), shown()), {
        type: "bar/open",
        target,
        terminalId: "01",
        key: hero.id,
      }),
    )
    const divider = container.querySelector(".pane-divider")
    expect(divider?.getAttribute("role")).toBe("separator")
    expect(divider?.getAttribute("aria-label")).toBe("Resize pane")
  })

  context("when a drag on its divider is cancelled", () => {
    it("stops resizing the pane with the pointer's moves", () => {
      const { container } = renderTerminal(
        workspaceReducer(workspaceReducer(workspaceFixture(), shown()), {
          type: "bar/open",
          target,
          terminalId: "01",
          key: hero.id,
        }),
      )
      const frame = container.querySelector<HTMLElement>(".pane-split")!
      frame.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 600)
      const divider = container.querySelector<HTMLElement>(".pane-divider")!
      divider.setPointerCapture = () => {}
      const pointer = (type: string, clientX: number) =>
        act(() => {
          divider.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX, pointerId: 1 }))
        })
      const ratio = () => divider.getAttribute("aria-valuenow")
      pointer("pointerdown", 500)
      pointer("pointermove", 400)
      expect(ratio()).toBe("40")
      pointer("pointercancel", 400)
      pointer("pointermove", 600)
      expect(ratio()).toBe("40")
    })
  })
})

describe("a pane in the workspace", () => {
  // Turns that come as the test steps.
  const stepped = () => {
    const queue: (() => void)[] = []
    const pace: Pace = (next) => {
      queue.push(next)
      return () => {
        const at = queue.indexOf(next)
        if (at >= 0) queue.splice(at, 1)
      }
    }
    return {
      turns: createPaneTurns(pace),
      step: () => act(() => queue.shift()?.()),
      pending: () => queue.length,
    }
  }
  const poster = itemFixture("poster", "01", {
    kind: "image",
    name: "poster.png",
    path: "/p/poster.png",
  })
  const opened = (barKey: BarKey, ...items: Item[]) =>
    workspaceReducer(
      items.reduce((each, item) => workspaceReducer(each, shown(item)), workspaceFixture()),
      { type: "bar/open", target, terminalId: "01", key: barKey },
    )
  const sheet = (container: HTMLElement) => container.querySelector<HTMLElement>(".pane-sheet")!
  // What the pane shows, built: anything on its sheet but the stand-in.
  const built = (container: HTMLElement) =>
    sheet(container).querySelector(":scope > :not(.pane-stand-in)")
  const standIn = (container: HTMLElement) => sheet(container).querySelector(".pane-stand-in")

  it("stands in as its icon and name until its turn, then shows what it holds", () => {
    const { turns, step } = stepped()
    const { container } = renderTerminal(opened(hero.id, hero), undefined, undefined, { turns })
    expect(sheet(container).dataset.waiting).toBe("true")
    expect(standIn(container)?.getAttribute("aria-label")).toBe("Opening hero.png")
    expect(built(container)).toBeNull()
    step()
    expect(sheet(container).dataset.waiting).toBeUndefined()
    expect(standIn(container)).toBeNull()
    expect(built(container)).not.toBeNull()
  })

  it("asks no turn while its window is off screen", () => {
    const { turns, pending } = stepped()
    const { container } = renderTerminal(opened(hero.id, hero), undefined, undefined, {
      turns,
      onScreen: false,
    })
    expect(pending()).toBe(0)
    expect(standIn(container)).not.toBeNull()
  })

  context("out of sight a while", () => {
    beforeEach(() => vi.useFakeTimers())
    afterEach(() => vi.useRealTimers())

    it("lets what it shows go, and stands in for it until its turn once back", () => {
      const { turns, step } = stepped()
      const { container, onScreen } = renderTerminal(opened(hero.id, hero), undefined, undefined, {
        turns,
      })
      step()
      onScreen(false)
      act(() => vi.advanceTimersByTime(restMs))
      expect(built(container)).toBeNull()
      onScreen(true)
      expect(standIn(container)).not.toBeNull()
      step()
      expect(built(container)).not.toBeNull()
    })

    it("keeps following what it held, so it shows at once when built again", () => {
      const { turns, step } = stepped()
      let following = 0
      const companions: Companions = {
        ...emptyCompanions(),
        follow: () => {
          following += 1
          return () => void (following -= 1)
        },
      }
      const { onScreen } = renderTerminal(opened(hero.id, hero), undefined, companions, { turns })
      step()
      onScreen(false)
      // Past its rest, and long past the while the store keeps what nothing shows.
      act(() => vi.advanceTimersByTime(restMs * 3))
      expect(following).toBe(1)
    })

    it("keeps a page, which rests as its picture on its own", () => {
      const { turns, step } = stepped()
      const { container, onScreen } = renderTerminal(
        opened(notes.id, notes),
        undefined,
        undefined,
        {
          turns,
        },
      )
      step()
      onScreen(false)
      act(() => vi.advanceTimersByTime(restMs * 2))
      expect(built(container)).not.toBeNull()
    })
  })

  context("pictured", () => {
    beforeEach(() => vi.useFakeTimers())
    afterEach(() => vi.useRealTimers())

    // Pictures taken as the pane asks, each of `size` (a test's document lays everything out
    // at 0 by 0).
    const picturing = (size = { width: 0, height: 0 }) => {
      const taken: HTMLElement[] = []
      const pictures: PanePictures = {
        // Kept as the app keeps them; taken as the test says.
        ...createPanePictures(undefined),
        can: () => true,
        take: async (element) => {
          taken.push(element)
          const image = document.createElement("img")
          image.src = "data:image/jpeg;base64,AAAA"
          return { image, ...size, look: pageLook() }
        },
      }
      return { pictures, taken }
    }
    const picture = (container: HTMLElement) =>
      standIn(container)?.querySelector<HTMLImageElement>(".pane-stand-in-picture")

    it("stands in as its picture once back, taken a moment after it was laid out", async () => {
      const { turns, step } = stepped()
      const { pictures, taken } = picturing()
      const { container, onScreen } = renderTerminal(opened(hero.id, hero), undefined, undefined, {
        turns,
        pictures,
      })
      step()
      await act(async () => void vi.advanceTimersByTime(firstMs))
      expect(taken).toEqual([sheet(container)])
      onScreen(false)
      onScreen(true)
      expect(picture(container)?.getAttribute("src")).toBe("data:image/jpeg;base64,AAAA")
      expect(standIn(container)?.getAttribute("data-pictured")).toBe("true")
      expect(standIn(container)?.getAttribute("aria-label")).toBe("Opening hero.png")
      step()
      expect(standIn(container)).toBeNull()
    })

    it("stands in as its icon and name where it is another size than its picture", async () => {
      const { turns, step } = stepped()
      const { pictures } = picturing({ width: 640, height: 480 })
      const { container, onScreen } = renderTerminal(opened(hero.id, hero), undefined, undefined, {
        turns,
        pictures,
      })
      step()
      await act(async () => void vi.advanceTimersByTime(firstMs))
      onScreen(false)
      onScreen(true)
      expect(standIn(container)).not.toBeNull()
      expect(picture(container)).toBeNull()
      expect(standIn(container)?.hasAttribute("data-pictured")).toBe(false)
    })

    it("stands in as its icon and name where the page's look changed since its picture", async () => {
      const { turns, step } = stepped()
      const { pictures } = picturing()
      const { container, onScreen } = renderTerminal(opened(hero.id, hero), undefined, undefined, {
        turns,
        pictures,
      })
      step()
      await act(async () => void vi.advanceTimersByTime(firstMs))
      onScreen(false)
      document.documentElement.dataset.theme = "other"
      try {
        onScreen(true)
        expect(standIn(container)).not.toBeNull()
        expect(picture(container)).toBeNull()
      } finally {
        delete document.documentElement.dataset.theme
      }
    })

    it("doesn't stand in as a picture of something else it showed", async () => {
      const { turns, step } = stepped()
      const { pictures } = picturing()
      const { container, onScreen, workspace } = renderTerminal(
        opened(hero.id, hero, poster),
        undefined,
        undefined,
        { turns, pictures },
      )
      step()
      await act(async () => void vi.advanceTimersByTime(firstMs))
      onScreen(false)
      act(() => {
        workspace.dispatch({ type: "bar/open", target, terminalId: "01", key: poster.id })
      })
      onScreen(true)
      expect(standIn(container)).not.toBeNull()
      expect(picture(container)).toBeNull()
    })

    it("takes no picture of a page, whose live view the app draws outside the page", async () => {
      const { turns, step } = stepped()
      const { pictures, taken } = picturing()
      renderTerminal(opened(notes.id, notes), undefined, undefined, { turns, pictures })
      step()
      await act(async () => void vi.advanceTimersByTime(firstMs * 10))
      expect(taken).toEqual([])
    })
  })

  it("shows something else at once once it has had its turn", () => {
    const { turns, step } = stepped()
    const { container, workspace } = renderTerminal(
      opened(hero.id, hero, poster),
      undefined,
      undefined,
      { turns },
    )
    step()
    act(() => {
      workspace.dispatch({ type: "bar/open", target, terminalId: "01", key: poster.id })
    })
    expect(standIn(container)).toBeNull()
    expect(built(container)).not.toBeNull()
  })
})

describe("a pane covering its terminal", () => {
  // jsdom has no container queries: the narrow window's rule (pane.css) is set by hand.
  const covered = (): { container: HTMLElement; input: HTMLTextAreaElement } => {
    const { container } = renderTerminal(
      workspaceReducer(workspaceReducer(workspaceFixture(), shown()), {
        type: "bar/open",
        target,
        terminalId: "01",
        key: hero.id,
      }),
    )
    container.querySelector<HTMLElement>(".pane-split")?.style.setProperty("--_pane-cover", "1")
    return { container, input: container.querySelector("textarea")! }
  }
  const press = async (
    on: Element | null,
    pressed: string,
    init: KeyboardEventInit = {},
  ): Promise<KeyboardEvent> => {
    const event = new KeyboardEvent("keydown", {
      key: pressed,
      bubbles: true,
      cancelable: true,
      ...init,
    })
    await act(async () => void on?.dispatchEvent(event))
    return event
  }
  const open = (container: HTMLElement): boolean =>
    icon(container, "hero.png")?.getAttribute("data-state") === "open"
  // The terminal's input hears what the page lets through.
  const heard = (input: Element): string[] => {
    const keys: string[] = []
    input.addEventListener("keydown", (event) => keys.push((event as KeyboardEvent).key))
    return keys
  }

  it("tells its window as it covers the terminal, stops, and closes", async () => {
    watchResizes()
    const told: boolean[] = []
    const { container, workspace } = renderTerminal(
      workspaceReducer(workspaceFixture(), shown()),
      undefined,
      undefined,
      { onCover: (covers) => void told.push(covers) },
    )
    expect(told).toEqual([])
    act(() => void workspace.dispatch({ type: "bar/open", target, terminalId: "01", key: hero.id }))
    // The pane mounts a moment after it opens.
    await vi.waitFor(() => expect(told.at(-1)).toBe(false))
    const split = container.querySelector<HTMLElement>(".pane-split")!
    const resizeTo = (cover: "0" | "1") => {
      split.style.setProperty("--_pane-cover", cover)
      for (const tell of resizes) tell()
    }
    resizeTo("1")
    expect(told.at(-1)).toBe(true)
    resizeTo("0")
    expect(told.at(-1)).toBe(false)
    resizeTo("1")
    act(() => void workspace.dispatch({ type: "bar/close", target, terminalId: "01" }))
    await vi.waitFor(() => expect(told.at(-1)).toBe(false))
    vi.unstubAllGlobals()
  })

  it("minimizes on Escape, which never reaches the terminal", async () => {
    const { container, input } = covered()
    const keys = heard(input)
    expect((await press(input, "Escape")).defaultPrevented).toBe(true)
    expect(open(container)).toBe(false)
    expect(keys).toEqual([])
  })

  it("minimizes on Enter without sending it", async () => {
    const { container, input } = covered()
    const keys = heard(input)
    await press(input, "Enter")
    expect(open(container)).toBe(false)
    expect(keys).toEqual([])
  })

  it("holds back an Escape held down, once the pane is gone", async () => {
    const { container, input } = covered()
    // The pane's leaving remounts this stand-in for the terminal, where the app moves its
    // one terminal element across: what's heard is the input there now.
    const keys = heard(container)
    const terminalInput = (): HTMLTextAreaElement => container.querySelector("textarea")!
    await press(input, "Escape")
    await vi.waitFor(() => expect(container.querySelector(".pane-reader")).toBeNull())
    await press(terminalInput(), "Escape", { repeat: true })
    expect(open(container)).toBe(false)
    expect(keys).toEqual([])
    await act(
      async () =>
        void terminalInput().dispatchEvent(
          new KeyboardEvent("keyup", { key: "Escape", bubbles: true }),
        ),
    )
    await press(terminalInput(), "Escape")
    expect(keys).toEqual(["Escape"])
  })

  it.each(["a", "Backspace", "ArrowUp", "Tab"])(
    "minimizes on %s, which goes on to the terminal",
    async (typed) => {
      const { container, input } = covered()
      const keys = heard(input)
      expect((await press(input, typed)).defaultPrevented).toBe(false)
      expect(open(container)).toBe(false)
      expect(keys).toEqual([typed])
    },
  )

  it("stays over the terminal for a modifier alone", async () => {
    const { container, input } = covered()
    await press(input, "Shift", { shiftKey: true })
    await press(input, "Control", { ctrlKey: true })
    expect(open(container)).toBe(true)
  })

  it("leaves the keys of its own fields to them", async () => {
    const { container } = covered()
    const field = document.createElement("input")
    container.querySelector(".pane-reader")?.append(field)
    await press(field, "a")
    await press(field, "Enter")
    expect(open(container)).toBe(true)
  })

  it("leaves a character typed in a viewer that takes its own keys to it", async () => {
    const { container, input } = covered()
    const own = document.createElement("div")
    own.dataset.paneKeys = ""
    const inside = document.createElement("span")
    own.append(inside)
    container.querySelector(".pane-reader")?.append(own)
    const typed: string[] = []
    input.addEventListener("keydown", (event) => typed.push(event.key))

    expect((await press(inside, "j")).defaultPrevented).toBe(false)

    expect(open(container)).toBe(true)
    expect(typed).toEqual([])
  })

  // The terminal reads a key by its code, so the one it gets is the key pressed, not one
  // made from its character: "." is not Delete (46), nor "(" Down (40).
  it.each([
    ["a", "KeyA", 65, false],
    [".", "Period", 190, false],
    ["(", "Digit9", 57, true],
  ] as const)(
    "takes %s typed on its surface into the terminal",
    async (typed, code, keyCode, shiftKey) => {
      const { container, input } = covered()
      const reader = await vi.waitFor(() => {
        const found = container.querySelector(".pane-reader")
        if (!found) throw new Error("its viewer is still loading")
        return found
      })
      const got: KeyboardEvent[] = []
      input.addEventListener("keydown", (event) => got.push(event))
      const event = await press(reader, typed, { code, keyCode, shiftKey })
      expect(event.defaultPrevented).toBe(true)
      expect(open(container)).toBe(false)
      expect(
        got.map((each) => ({
          key: each.key,
          code: each.code,
          keyCode: each.keyCode,
          shiftKey: each.shiftKey,
        })),
      ).toEqual([{ key: typed, code, keyCode, shiftKey }])
    },
  )

  it("minimizes on Escape from a control on its surface", async () => {
    const { container } = covered()
    const button = document.createElement("button")
    container.querySelector(".pane-reader")?.append(button)
    await press(button, "Escape")
    expect(open(container)).toBe(false)
  })

  it("minimizes on a character typed on a control, leaving it to the app to reach the terminal", async () => {
    const { container, input } = covered()
    const button = document.createElement("button")
    container.querySelector(".pane-reader")?.append(button)
    const typed: string[] = []
    input.addEventListener("keydown", (event) => typed.push(event.key))
    expect((await press(button, "a")).defaultPrevented).toBe(false)
    expect(open(container)).toBe(false)
    expect(typed).toEqual([])
  })

  it("leaves Space on a control to it", async () => {
    const { container } = covered()
    const button = document.createElement("button")
    container.querySelector(".pane-reader")?.append(button)
    await press(button, " ")
    expect(open(container)).toBe(true)
  })

  it("minimizes on a character typed with focus nowhere, once the app sends it to the terminal", async () => {
    const { container, input } = covered()
    const app = (): void => input.focus()
    window.addEventListener("keydown", app)
    await press(document.body, "a")
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve))))
    window.removeEventListener("keydown", app)
    expect(open(container)).toBe(false)
  })

  it("stays over the terminal for a character typed elsewhere that doesn't reach it", async () => {
    const { container } = covered()
    await press(document.body, "a")
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve))))
    expect(open(container)).toBe(true)
  })

  it("leaves a composition's keys to the input method", async () => {
    const { container, input } = covered()
    await press(input, "a", { isComposing: true })
    await press(input, "Process", { keyCode: 229 })
    expect(open(container)).toBe(true)
  })

  it("stops holding back an Escape when the window is left", async () => {
    const { input } = covered()
    const keys = heard(input)
    await press(input, "Escape")
    await act(async () => void window.dispatchEvent(new Event("blur")))
    await press(input, "Escape", { repeat: true })
    expect(keys).toEqual(["Escape"])
  })

  it("leaves Enter and Tab on its surface to the pane", async () => {
    const { container } = covered()
    await press(container.querySelector(".pane-reader"), "Enter")
    await press(container.querySelector(".pane-reader"), "Tab")
    expect(open(container)).toBe(true)
  })

  it("leaves a key the app took first alone", async () => {
    const { container, input } = covered()
    const app = (event: KeyboardEvent): void => event.stopPropagation()
    window.addEventListener("keydown", app, true)
    await press(input, "k", { ctrlKey: true, shiftKey: true })
    window.removeEventListener("keydown", app, true)
    expect(open(container)).toBe(true)
  })

  it("does nothing where the pane shares the window", async () => {
    const { container, input } = covered()
    container.querySelector<HTMLElement>(".pane-split")?.style.removeProperty("--_pane-cover")
    await press(input, "Escape")
    expect(open(container)).toBe(true)
  })
})

describe("a terminal's taskbar", () => {
  context("when the agent first shows something", () => {
    it("appears marked open, so it animates in", async () => {
      const { container, workspace } = renderTerminal(workspaceFixture())
      expect(taskbar(container)).toBeNull()
      // Async, so the presence's microtask, which marks a change after mount, runs too.
      await act(async () => void workspace.dispatch(shown()))
      expect(taskbar(container)?.getAttribute("data-state")).toBe("open")
    })
  })

  context("when the terminal already had something to show as it mounted", () => {
    it("appears as it was, without animating", () => {
      const { container } = renderTerminal(workspaceReducer(workspaceFixture(), shown()))
      expect(taskbar(container)).not.toBeNull()
      expect(taskbar(container)?.hasAttribute("data-state")).toBe(false)
    })
  })

  context("when several things are open in the pane", () => {
    const opened = (): Workspace =>
      [hero, notes].reduce(
        (workspace, item) =>
          workspaceReducer(workspaceReducer(workspace, shown(item)), {
            type: "bar/open",
            target,
            terminalId: "01",
            key: item.id,
          }),
        workspaceFixture(),
      )

    it("shows the last opened, marking the one behind it, which peeks out above it", () => {
      const { container } = renderTerminal(opened())
      expect(icon(container, "notes")?.getAttribute("data-state")).toBe("open")
      expect(icon(container, "hero.png")?.getAttribute("data-state")).toBe("behind")
      expect(
        [...container.querySelectorAll(".pane-stack-sheet")].map((each) =>
          each.getAttribute("aria-label"),
        ),
      ).toEqual(["Bring forward hero.png"])
    })

    it("uncovers the one behind when the person minimizes the top from its icon", async () => {
      const { container } = renderTerminal(opened())
      await act(async () =>
        icon(container, "notes")?.dispatchEvent(new MouseEvent("click", { bubbles: true })),
      )
      expect(icon(container, "hero.png")?.getAttribute("data-state")).toBe("open")
      expect(icon(container, "notes")?.getAttribute("data-state")).toBe("seen")
      expect(container.querySelectorAll(".pane-stack-sheet")).toHaveLength(0)
    })

    it("hides the whole pane on Escape, marking everything open as waiting", async () => {
      const { container } = renderTerminal(opened())
      const pane = container.querySelector<HTMLElement>(".pane-reader")
      await act(async () =>
        pane?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
      )
      expect(icon(container, "hero.png")?.getAttribute("data-state")).toBe("behind")
      expect(icon(container, "notes")?.getAttribute("data-state")).toBe("behind")
    })

    it("leaves focus where it was when something else comes to the top, as an agent's does", async () => {
      const { container, workspace } = renderTerminal(opened())
      ;(document.activeElement as HTMLElement | null)?.blur()
      await act(
        async () =>
          void workspace.dispatch({ type: "bar/open", target, terminalId: "01", key: hero.id }),
      )
      expect(icon(container, "hero.png")?.getAttribute("data-state")).toBe("open")
      expect(document.activeElement).toBe(document.body)
    })

    it("hands focus to the pane when the person brings forward what peeks out behind it", async () => {
      const { container } = renderTerminal(opened())
      const card = container.querySelector<HTMLButtonElement>(".pane-stack-sheet")
      card?.focus()
      await act(async () => card?.click())
      expect(icon(container, "hero.png")?.getAttribute("data-state")).toBe("open")
      expect(document.activeElement).toBe(container.querySelector(".pane-reader"))
    })

    it("hides the whole pane on Escape from a sheet peeking out behind it", async () => {
      const { container } = renderTerminal(opened())
      const card = container.querySelector<HTMLElement>(".pane-stack-sheet")
      await act(async () =>
        card?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
      )
      expect(icon(container, "hero.png")?.getAttribute("data-state")).toBe("behind")
      expect(icon(container, "notes")?.getAttribute("data-state")).toBe("behind")
    })
  })

  context("when the pane shows one of a stack", () => {
    const about = itemFixture("about", "01", {
      kind: "image",
      name: "about.png",
      path: "/p/about.png",
    })
    // `open`, in order, the last on top, with hero.png, about.png and notes on the bar.
    const opening = (...open: readonly Item[]): Workspace =>
      open.reduce(
        (workspace, item) =>
          workspaceReducer(workspace, { type: "bar/open", target, terminalId: "01", key: item.id }),
        [hero, about, notes].reduce(
          (workspace, item) => workspaceReducer(workspace, shown(item)),
          workspaceFixture(),
        ),
      )
    const tabs = (container: HTMLElement) =>
      [...container.querySelectorAll<HTMLButtonElement>(".pane-tabs [role='tab']")].map(
        (tab) => `${tab.textContent}${tab.getAttribute("aria-selected") === "true" ? " *" : ""}`,
      )
    const tab = (container: HTMLElement, name: string) =>
      [...container.querySelectorAll<HTMLButtonElement>(".pane-tabs [role='tab']")].find(
        (each) => each.textContent === name,
      )

    it("reveals the file of the tab clicked without switching to it", async () => {
      const open = vi.fn<OpenInFileManager>(async () => true)
      const { container } = renderTerminal(opening(hero), undefined, {
        ...emptyCompanions(),
        fileManager: () => open,
      })
      await act(async () =>
        tab(container, "about.png")!.dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
        ),
      )
      const action = document.querySelector<HTMLElement>(
        '[role="menu"][data-state="open"] [data-value="file-manager"]',
      )
      await act(async () => action!.click())
      await act(async () => {
        await vi.waitFor(() => expect(open).toHaveBeenCalledWith("/p/about.png", "file"))
      })
      expect(tabs(container)).toEqual(["hero.png *", "about.png"])
    })

    it("shows each of the stack as a tab, the one shown selected", () => {
      const { container } = renderTerminal(opening(hero))
      expect(tabs(container)).toEqual(["hero.png *", "about.png"])
    })

    it("draws something alone on its icon as a title in the same place, with no tab to pick or close", () => {
      const { container } = renderTerminal(opening(notes))
      const title = container.querySelector(".pane-row .pane-tabs[data-lone]")!
      expect(title.textContent).toBe("notes")
      expect(title.querySelector("[role='tab'], .pane-tab-close, button")).toBeNull()
      expect(container.querySelector(".artifact-meta")).toBeNull()
      // Its window's buttons are in the same row.
      expect(container.querySelector(".pane-row .pane-end .artifact-actions")).not.toBeNull()
    })

    it("says an item's details in its tab's description, not in a line of its own", () => {
      const { container } = renderTerminal(opening(hero))
      expect(tab(container, "hero.png")?.getAttribute("aria-description")).toContain("/p/hero.png")
    })

    it("tints the tab of shells with a failure, and its mark when there are several tabs", () => {
      const own = itemFixture("shells1", "01", { kind: "shells", name: "Shells", path: null })
      const moved = itemFixture("shells2", "01", {
        kind: "shells",
        name: "Shells",
        path: null,
        from: { terminalId: "02", handle: "fox" },
      })
      const failed = { id: "a", command: "x", since: 0, exit: { at: 1, code: 1 } }
      const bar = (items: readonly Item[]) =>
        items.reduce((each, item) => workspaceReducer(each, shown(item)), workspaceFixture())
      const alone = renderTerminal(
        workspaceReducer(bar([own]), { type: "bar/open", target, terminalId: "01", key: own.id }),
        undefined,
        undefined,
        { shells: { "01": [failed] } },
      )
      expect(
        alone.container.querySelector(".pane-tabs[data-lone] .pane-tab[data-failed]"),
      ).not.toBeNull()

      const several = renderTerminal(
        workspaceReducer(bar([own, moved]), {
          type: "bar/open",
          target,
          terminalId: "01",
          key: own.id,
        }),
        undefined,
        undefined,
        { shells: { "02": [failed] } },
      )
      const marked = [
        ...several.container.querySelectorAll(".pane-tabs:not([data-lone]) .pane-tab"),
      ]
      // Only the one whose agent's shell failed.
      expect(marked.map((each) => each.hasAttribute("data-failed"))).toEqual([false, true])
    })

    it("names the terminal something moved here came from after its name, with no line above", () => {
      const moved = itemFixture("moved", "01", {
        kind: "image",
        name: "moved.png",
        path: "/p/moved.png",
        from: { terminalId: "02", handle: "fox" },
      })
      const workspace = [hero, moved].reduce(
        (each, item) => workspaceReducer(each, shown(item)),
        workspaceFixture(),
      )
      const { container } = renderTerminal(
        workspaceReducer(workspace, { type: "bar/open", target, terminalId: "01", key: moved.id }),
      )
      expect(container.querySelector(".placed-from")).toBeNull()
      expect(container.querySelector(".pane-tab[data-placed] .pane-tab-origin")?.textContent).toBe(
        "another terminal",
      )
      // A screen reader gets it too, though the item has no more to say than its place.
      expect(
        container
          .querySelector(".pane-tab[data-placed] [role='tab']")
          ?.getAttribute("aria-description"),
      ).toContain("From another terminal")
    })

    it("shows another tab on a click, as it is, without coming forward", async () => {
      const { container } = renderTerminal(opening(hero))
      await act(async () => tab(container, "about.png")?.click())
      expect(tabs(container)).toEqual(["hero.png", "about.png *"])
      expect(container.querySelector(".pane-sheet")?.hasAttribute("data-entry")).toBe(false)
    })

    it("eases the marks of the tab picked and the one it left, and of no tab once drawn", async () => {
      const { container } = renderTerminal(opening(hero))
      const marks = () =>
        [...container.querySelectorAll<HTMLElement>(".pane-tab")].map(
          (each) => each.dataset.mark ?? null,
        )
      expect(marks()).toEqual([null, null])
      await act(async () => tab(container, "about.png")?.click())
      expect(marks()).toEqual(["left", "picked"])
      // Once eased they go, so a parked terminal shown again doesn't play them again.
      const eased = new Event("transitionend", { bubbles: true })
      Object.defineProperty(eased, "pseudoElement", { value: "::after" })
      await act(async () => {
        container.querySelector(".pane-tab .pane-tab-label")?.dispatchEvent(eased)
      })
      expect(marks()).toEqual([null, null])
      // Its words, not its icon or close, carry the mark.
      expect(container.querySelector(".pane-tab .pane-tab-label .pane-tab-name")).not.toBeNull()
    })

    it("steps along the tabs with the arrow keys, the tab it lands on keeping focus", async () => {
      const { container } = renderTerminal(opening(hero))
      tab(container, "hero.png")?.focus()
      await act(async () =>
        tab(container, "hero.png")?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
        ),
      )
      expect(tabs(container)).toEqual(["hero.png", "about.png *"])
      expect(document.activeElement).toBe(tab(container, "about.png"))
    })

    const ids = (workspace: WorkspaceStore) =>
      activeSession(workspace.getSnapshot())!.state.items.map((item) => item.id)

    it("closes a tab with its ×, showing the one beside it as it is", async () => {
      const { container, workspace } = renderTerminal(opening(notes, hero))
      await act(async () =>
        container.querySelector<HTMLElement>(".pane-tab-close[title='Close hero.png']")?.click(),
      )
      expect(ids(workspace)).toEqual([about.id, notes.id])
      expect(icon(container, "about.png")?.getAttribute("data-state")).toBe("open")
      expect(container.querySelector(".pane-sheet")?.hasAttribute("data-entry")).toBe(false)
    })

    it("closes the tab with focus on Delete, the list holding only tabs", async () => {
      const { container, workspace } = renderTerminal(opening(hero))
      expect(
        [...container.querySelectorAll(".pane-tabs button, .pane-tabs [tabindex]")].every(
          (each) => each.getAttribute("role") === "tab",
        ),
      ).toBe(true)
      tab(container, "about.png")?.focus()
      await act(async () =>
        tab(container, "about.png")?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Delete", bubbles: true }),
        ),
      )
      expect(ids(workspace)).toEqual([hero.id, notes.id])
    })

    it("only moves to a tab that may hold secrets with the arrow keys, showing it on Enter", async () => {
      const held = itemFixture("held", "01", {
        kind: "image",
        name: "held.png",
        path: "/p/held.png",
        secret: true,
      })
      const { container } = renderTerminal(workspaceReducer(opening(hero), shown(held)))
      tab(container, "hero.png")?.focus()
      await act(async () =>
        tab(container, "hero.png")?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "End", bubbles: true }),
        ),
      )
      expect(tabs(container)).toEqual(["hero.png *", "about.png", "held.png"])
      expect(document.activeElement).toBe(tab(container, "held.png"))
      await act(async () => tab(container, "held.png")?.click())
      expect(tabs(container)).toEqual(["hero.png", "about.png", "held.png *"])
    })

    it("steps through the tabs from anywhere in the pane on Ctrl+PageDown and Ctrl+PageUp, past one that may hold secrets", async () => {
      const held = itemFixture("held", "01", {
        kind: "image",
        name: "held.png",
        path: "/p/held.png",
        secret: true,
      })
      const { container } = renderTerminal(workspaceReducer(opening(hero), shown(held)))
      const press = (name: string, init: KeyboardEventInit = { ctrlKey: true }) =>
        act(async () =>
          (document.activeElement ?? document.body).dispatchEvent(
            new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init }),
          ),
        )
      container.querySelector<HTMLElement>(".pane-reader")?.focus()
      await press("PageDown")
      expect(tabs(container)).toEqual(["hero.png", "about.png *", "held.png"])
      expect(document.activeElement).toBe(tab(container, "about.png"))
      await press("PageDown")
      expect(tabs(container)).toEqual(["hero.png *", "about.png", "held.png"])
      await press("PageUp")
      expect(tabs(container)).toEqual(["hero.png", "about.png *", "held.png"])
      await press("PageUp", {})
      expect(tabs(container)).toEqual(["hero.png", "about.png *", "held.png"])
    })

    it("steps through the tabs on Ctrl+PageDown from a card behind the pane too", async () => {
      const { container } = renderTerminal(opening(notes, hero))
      const card = container.querySelector<HTMLElement>(".pane-stack-sheet")
      card?.focus()
      await act(async () =>
        card?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "PageDown", ctrlKey: true, bubbles: true }),
        ),
      )
      expect(tabs(container)).toEqual(["hero.png", "about.png *"])
      expect(document.activeElement).toBe(tab(container, "about.png"))
    })

    it("labels the stack once it's behind with its kind, its count and the one in front", () => {
      const { container } = renderTerminal(opening(about, hero, notes))
      expect(
        [...container.querySelectorAll(".pane-stack-sheet")].map((each) => [
          each.getAttribute("aria-label"),
          each.textContent,
        ]),
      ).toEqual([["Bring forward 2 images, hero.png in front", "Images2· hero.png"]])
    })

    it("shows every icon open behind it as a sheet, the nearest last", () => {
      const readme = itemFixture("readme", "01", {
        kind: "file",
        name: "README.md",
        path: "/p/README.md",
      })
      const diff = itemFixture("diff", "01", { kind: "changes", name: "changes", path: "/p" })
      const { container } = renderTerminal(
        [readme, diff, notes, hero].reduce(
          (workspace, item) =>
            workspaceReducer(workspace, {
              type: "bar/open",
              target,
              terminalId: "01",
              key: item.id,
            }),
          [readme, diff].reduce(
            (workspace, item) => workspaceReducer(workspace, shown(item)),
            opening(),
          ),
        ),
      )
      expect(
        [...container.querySelectorAll<HTMLElement>(".pane-stack-sheet")].map((each) => [
          each.getAttribute("aria-label"),
          each.style.getPropertyValue("--_depth"),
        ]),
      ).toEqual([
        ["Bring forward README.md", "2"],
        ["Bring forward changes", "1"],
        ["Bring forward notes", "0"],
      ])
    })

    it("shows only the nearest five icons behind it, the taskbar keeping the rest", () => {
      const behind = (["file", "changes", "folder", "video", "audio", "pdf"] as const).map((kind) =>
        itemFixture(kind, "01", { kind, name: kind, path: `/p/${kind}` }),
      )
      const { container } = renderTerminal(
        [...behind, hero].reduce(
          (workspace, item) =>
            workspaceReducer(workspace, {
              type: "bar/open",
              target,
              terminalId: "01",
              key: item.id,
            }),
          [...behind, hero].reduce(
            (workspace, item) => workspaceReducer(workspace, shown(item)),
            opening(),
          ),
        ),
      )
      const stack = container.querySelector<HTMLElement>(".pane-stack")
      expect(stack?.style.getPropertyValue("--_count")).toBe("5")
      expect(
        [...container.querySelectorAll<HTMLElement>(".pane-stack-sheet")].map((each) => [
          each.getAttribute("aria-label"),
          each.style.getPropertyValue("--_depth"),
        ]),
      ).toEqual([
        ["Bring forward changes", "4"],
        ["Bring forward folder", "3"],
        ["Bring forward video", "2"],
        ["Bring forward audio", "1"],
        ["Bring forward pdf", "0"],
      ])
      expect(icon(container, "file")?.getAttribute("data-state")).toBe("behind")
    })

    it("minimizes everything open of the stack from its icon, uncovering what's behind it", async () => {
      const { container } = renderTerminal(opening(notes, about, hero))
      await act(async () =>
        icon(container, "2 images")?.dispatchEvent(new MouseEvent("click", { bubbles: true })),
      )
      expect(icon(container, "notes")?.getAttribute("data-state")).toBe("open")
      expect(icon(container, "2 images")?.getAttribute("data-state")).toBe("seen")
      expect(container.querySelectorAll(".pane-stack-sheet")).toHaveLength(0)
    })

    it("minimizes the stack from its icon while one of its tabs is still new, which stays new", async () => {
      const { container } = renderTerminal(opening(notes, hero))
      expect(tabs(container)).toEqual(["hero.png *", "about.png"])
      await act(async () =>
        icon(container, "2 images")?.dispatchEvent(new MouseEvent("click", { bubbles: true })),
      )
      expect(icon(container, "notes")?.getAttribute("data-state")).toBe("open")
      expect(icon(container, "2 images")?.getAttribute("data-state")).toBe("new")
      // The next click on it, no longer what the pane shows, opens what's new.
      await act(async () =>
        icon(container, "2 images")?.dispatchEvent(new MouseEvent("click", { bubbles: true })),
      )
      expect(tabs(container)).toEqual(["hero.png", "about.png *"])
    })
  })

  context("the messages' icon", () => {
    // The terminal with `state`, and its messages' icon.
    const messagesWith = (initial: MessagesState) => {
      const { container } = renderTerminal(workspaceFixture(), {
        state: createStore(initial),
        pause: () => {},
        release: () => {},
        stop: () => {},
      })
      return icon(container, "Messages")!
    }
    const waiting = { ...message("m2"), state: "queued" } as const

    it("says nothing more while nothing waits and messaging runs", () => {
      const button = messagesWith(messagesOf([message("m1")]))
      expect(button.getAttribute("aria-label")).toBe("Messages")
      expect(button.querySelector(".taskbar-count")).toBeNull()
    })

    it("counts what waits for the agent, and says so", () => {
      const button = messagesWith(messagesOf([message("m1"), waiting]))
      expect(button.getAttribute("aria-label")).toBe("Messages, 1 message waiting")
      const count = button.querySelector(".taskbar-count")
      expect(count?.getAttribute("data-messages")).toBe("waiting")
      expect(count?.textContent).toBe("1")
    })

    it("marks messaging paused while nothing waits", () => {
      const button = messagesWith({ ...messagesOf([message("m1")]), paused: true })
      expect(button.getAttribute("aria-label")).toBe("Messages, messaging paused")
      expect(button.querySelector(".taskbar-count")?.getAttribute("data-messages")).toBe("paused")
    })
  })

  context("when the person closed the messages", () => {
    it("brings them back with the next message", async () => {
      const state = createStore(messagesOf([message("m1")]))
      const { container, workspace } = renderTerminal(
        workspaceReducer(workspaceFixture(), shown()),
        {
          state,
          pause: () => {},
          release: () => {},
          stop: () => {},
        },
      )
      const messagesIcon = () => icon(container, "Messages")
      expect(messagesIcon()).not.toBeNull()
      // As its menu's Close does.
      await act(
        async () =>
          void workspace.dispatch({ type: "bar/hide", target, terminalId: "01", key: messagesKey }),
      )
      expect(messagesIcon()).toBeNull()
      await act(async () => state.update(() => messagesOf([message("m1"), message("m2")])))
      expect(messagesIcon()).not.toBeNull()
    })
  })

  context("when the person closes a plan placed here whose edits can't be saved", () => {
    // Plans another terminal's agent made, placed on this terminal's bar.
    const placed = (id: string, name: string) =>
      itemFixture(id, "01", {
        kind: "plan",
        name,
        path: `/p/${id}.md`,
        from: { terminalId: "02", handle: "fox" },
        plan: { agent: "Codex", role: "root", source: "file" },
      })
    // A plan titled after its file's name, as `first.md` reads "First".
    const titleOf = (name: string) => name[0]!.toUpperCase() + name.slice(1, -3)
    const ready = (text: string): ItemContent => ({
      state: "ready",
      stamp: "1",
      content: { kind: "plan", text, truncated: false, writable: true, skill: true },
    })
    const edited = (name: string) => `# ${titleOf(name)}\n\nMine.\n`
    // The plans on the bar, each edited, then its file gone: the edits can't reach it.
    const stuck = async (plans: readonly ReturnType<typeof placed>[]) => {
      const emitters = new Map<string, (content: ItemContent) => void>()
      const companions: Companions = {
        ...emptyCompanions(),
        follow: (_target, itemId, _options, on) => {
          emitters.set(itemId, on)
          const item = plans.find((each) => each.id === itemId)!
          on(ready(`# ${titleOf(item.name)}\n`))
          return () => {}
        },
        save: () => new Promise(() => {}),
      }
      const initial = plans.reduce(
        (workspace, item) => workspaceReducer(workspace, shown(item)),
        workspaceFixture(),
      )
      const rendered = renderTerminal(initial, undefined, companions)
      await act(async () => {
        for (const item of plans) {
          rendered.itemStore.plan(target, item.id).edit(edited(item.name), [])
          emitters.get(item.id)!({ state: "unavailable", reason: "gone", size: null })
        }
      })
      return rendered
    }
    const dialog = () => document.querySelector<HTMLElement>("[role='alertdialog']")
    const answer = async (label: string) => {
      const button = [...dialog()!.querySelectorAll("button")].find(
        (each) => each.textContent === label,
      )!
      await act(async () => button.click())
    }
    const onBar = (workspace: WorkspaceStore) =>
      activeSession(workspace.getSnapshot())!.state.items.map((item) => item.name)
    // jsdom has no clipboard: the one the page has here, until the test ends.
    const clipboard = (writeText?: (text: string) => Promise<void>) => {
      Object.defineProperty(navigator, "clipboard", {
        value: writeText && { writeText },
        configurable: true,
      })
      unmounts.push(() => Reflect.deleteProperty(navigator, "clipboard"))
    }

    it("copies the edits, then closes it", async () => {
      const copied: string[] = []
      clipboard(async (text) => void copied.push(text))
      const { container, workspace } = await stuck([placed("p1", "first.md")])
      await act(async () => (icon(container, "Plan: First") as HTMLElement).click())
      await act(async () =>
        container.querySelector<HTMLElement>("[aria-label='Close First']")!.click(),
      )
      expect(dialog()?.textContent).toContain("Closing this plan loses them")
      await answer("Copy my edits and close")
      expect(copied).toEqual([edited("first.md")])
      expect(onBar(workspace)).toEqual([])
    })

    it("keeps it open and says so when the edits couldn't be copied", async () => {
      const writeText = vi.fn<(text: string) => Promise<void>>(() =>
        Promise.reject(new Error("Document is not focused")),
      )
      clipboard(writeText)
      const { container, workspace } = await stuck([placed("p1", "first.md")])
      await act(async () => (icon(container, "Plan: First") as HTMLElement).click())
      await act(async () =>
        container.querySelector<HTMLElement>("[aria-label='Close First']")!.click(),
      )
      await answer("Copy my edits and close")
      expect(writeText).toHaveBeenCalledOnce()
      expect(onBar(workspace)).toEqual(["first.md"])
      expect(dialog()?.textContent).toContain("Novadeck couldn't copy your edits")
      // The dialog still cancels, though it was confirmed.
      await act(async () =>
        dialog()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
      )
      await vi.waitFor(() => expect(dialog()).toBeNull())
      expect(onBar(workspace)).toEqual(["first.md"])
    })

    it("keeps it open where there's no clipboard", async () => {
      clipboard()
      const { container, workspace } = await stuck([placed("p1", "first.md")])
      await act(async () => (icon(container, "Plan: First") as HTMLElement).click())
      await act(async () =>
        container.querySelector<HTMLElement>("[aria-label='Close First']")!.click(),
      )
      await answer("Copy my edits and close")
      expect(onBar(workspace)).toEqual(["first.md"])
      expect(dialog()?.textContent).toContain("Novadeck couldn't copy your edits")
    })

    // The plan's close asked for and confirmed, with a clipboard whose write waits to be
    // answered.
    const confirmedPending = async () => {
      const writes: { resolve: () => void; reject: (error: Error) => void }[] = []
      clipboard(() => new Promise<void>((resolve, reject) => void writes.push({ resolve, reject })))
      const rendered = await stuck([placed("p1", "first.md")])
      const close = () =>
        act(async () =>
          rendered.container.querySelector<HTMLElement>("[aria-label='Close First']")!.click(),
        )
      await act(async () => (icon(rendered.container, "Plan: First") as HTMLElement).click())
      await close()
      await answer("Copy my edits and close")
      return { ...rendered, writes, close }
    }

    it("copies once however often the person confirms while the copy is under way", async () => {
      const { writes, workspace } = await confirmedPending()
      await answer("Copy my edits and close")
      expect(writes).toHaveLength(1)
      await act(async () => writes[0]!.resolve())
      expect(onBar(workspace)).toEqual([])
    })

    it("lets a copy the person cancelled go, keeping the plan and saying nothing of it", async () => {
      const { writes, workspace, close } = await confirmedPending()
      await answer("Cancel")
      await act(async () => writes[0]!.reject(new Error("Document is not focused")))
      expect(onBar(workspace)).toEqual(["first.md"])
      await vi.waitFor(() => expect(dialog()).toBeNull())
      await close()
      expect(dialog()?.textContent).toContain("Closing this plan loses them")
    })

    it("doesn't ask about a stuck plan that left the bar while it waited its turn", async () => {
      clipboard(async () => {})
      const { container, workspace } = await stuck([
        placed("p1", "first.md"),
        placed("p2", "second.md"),
      ])
      const stack = icon(container, "2 plans") as HTMLElement
      await act(async () =>
        stack.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
      )
      const close = [...document.querySelectorAll<HTMLElement>("[role='menuitem']")].find(
        (each) => each.textContent === "Close 2 plans",
      )!
      await act(async () => close.click())
      await vi.waitFor(() =>
        expect(dialog()?.querySelector(".modal-subject")?.textContent).toBe("first.md"),
      )
      // Its agent closed the second meanwhile.
      await act(
        async () =>
          void workspace.dispatch({ type: "item/close", target, itemId: placed("p2", "").id }),
      )
      await answer("Copy my edits and close")
      await vi.waitFor(() => expect(dialog()).toBeNull())
      expect(onBar(workspace)).toEqual([])
    })

    it("asks about each of a stack's stuck plans in turn", async () => {
      clipboard(async () => {})
      const { container, workspace } = await stuck([
        placed("p1", "first.md"),
        placed("p2", "second.md"),
      ])
      const stack = icon(container, "2 plans") as HTMLElement
      await act(async () =>
        stack.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
      )
      const close = [...document.querySelectorAll<HTMLElement>("[role='menuitem']")].find(
        (each) => each.textContent === "Close 2 plans",
      )!
      await act(async () => close.click())
      // The menu runs what was chosen once it has closed, a frame later.
      await vi.waitFor(() =>
        expect(dialog()?.querySelector(".modal-subject")?.textContent).toBe("first.md"),
      )
      await answer("Copy my edits and close")
      await vi.waitFor(() =>
        expect(dialog()?.querySelector(".modal-subject")?.textContent).toBe("second.md"),
      )
      await answer("Copy my edits and close")
      expect(onBar(workspace)).toEqual([])
    })
  })
})
