import {
  emptyInbox,
  withSnoozes,
  type Inbox,
  type InboxEntry,
  type InboxState,
} from "@novadeck/core/inbox"
import { createStore } from "@novadeck/core/store"
import { nextFrame, render } from "@novadeck/test-kit/render"
import { act, createElement, useLayoutEffect } from "react"
import { afterEach, beforeEach, vi } from "vitest"

import { context, describe, expect, it } from "../test"
import { HeldPill, InboxCount, InboxList, MarkAllRead } from "./InboxList"
import { InboxProvider, useInboxContext, type InboxContextValue } from "./InboxProvider"
import { InboxSheet } from "./InboxSheet"
import { sightDwellMs } from "./read-on-leaving"

// jsdom has no ResizeObserver, which the sheet's placement watches its anchor with.
Object.assign(globalThis, {
  ResizeObserver: class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  },
})

const source: InboxEntry["source"] = {
  projectId: "p",
  workspaceSessionId: "s",
  terminalId: "t",
  handle: "moth",
  agent: "claude",
  title: "Title",
  projectName: "Project",
}

const permission = (id: string, at: number): InboxEntry => ({
  id,
  source,
  at,
  stopped: true,
  seen: false,
  kind: "request",
  request: {
    id,
    kind: "permission",
    tool: "Bash",
    subject: id,
    choices: [],
    subagent: false,
    answered: false,
    askedAt: 0,
    dialog: {
      type: "choices",
      id,
      title: null,
      detail: id,
      options: [
        { id: "yes", label: "Yes", text: null },
        { id: "no", label: "No", text: null },
      ],
    },
  },
})

const told = (id: string, at: number): InboxEntry => ({
  id,
  source,
  at,
  stopped: false,
  seen: false,
  kind: "update",
  update: { type: "told", subject: id, body: "" },
})

// An Inbox whose entries the test changes, with the list, the held pill and the sheets as the
// sidebar and the workspace wire them.
const agentAsk = (id: string, at: number, settled?: InboxEntry["settled"]): InboxEntry => ({
  id,
  source,
  at,
  stopped: !settled,
  seen: false,
  kind: "ask",
  ask: { subject: id, body: "", details: null, hardToUndo: null, shape: { type: "text" } },
  ...(settled ? { settled } : {}),
})

const mount = (
  entries: readonly InboxEntry[],
  working = false,
  dismissing = false,
  arranging = false,
  snoozing = false,
  active = true,
  looking = true,
  batching = false,
) => {
  const state = createStore<InboxState>({ ...emptyInbox, items: entries })
  const answered: string[] = []
  // The batches read where the backend reads many at once.
  const batches: (readonly string[])[] = []
  const order = createStore<readonly string[]>([])
  const inbox: Inbox = {
    state,
    answer: (id) => answered.push(id),
    see: (id) =>
      state.update((current) => ({
        ...current,
        items: current.items.map((entry) => (entry.id === id ? { ...entry, seen: true } : entry)),
      })),
    ...(dismissing
      ? {
          dismiss: (id: string) =>
            state.update((current) => ({
              ...current,
              items: current.items.map((entry) =>
                entry.id === id ? { ...entry, settled: { how: "dismissed", at: 99 } } : entry,
              ),
            })),
        }
      : {}),
    ...(arranging ? { order, arrange: (ids: readonly string[]) => order.update(() => ids) } : {}),
    ...(batching ? { read: (ids: readonly string[]) => void batches.push(ids) } : {}),
  }
  // The Inbox's own handlers, as the views that open its sheets hold them.
  const handlers: { current: InboxContextValue | null } = { current: null }
  const Handlers = (): null => {
    const value = useInboxContext()
    useLayoutEffect(() => {
      handlers.current = value
    })
    return null
  }
  const shownInbox = snoozing ? withSnoozes(inbox, [], () => {}) : inbox
  // The app, with the Inbox's panel on screen or not and the person looking at the page or not.
  const tree = (panel: boolean, focused: boolean) =>
    createElement(
      InboxProvider,
      { inbox: shownInbox, reveal: () => {}, working, active: panel, looking: focused },
      createElement(
        "div",
        { id: "inbox-panel" },
        snoozing ? createElement("span", { className: "count" }, createElement(InboxCount)) : null,
        createElement(HeldPill),
        createElement(MarkAllRead),
        createElement(InboxList),
      ),
      createElement(InboxSheet, { active: true }),
      createElement(Handlers),
    )
  const view = render(tree(active, looking))
  // The panel goes or comes back, or the person stops or starts looking at the page.
  const show = (panel: boolean, focused = true): void => view.rerender(tree(panel, focused))
  const subjects = (): string[] =>
    Array.from(view.container.querySelectorAll(".inbox-row-subject")).map(
      (element) => element.textContent ?? "",
    )
  const pill = (): HTMLElement | null => view.container.querySelector(".inbox-held")
  const open = (id: string): void =>
    act(() =>
      view.container
        .querySelector<HTMLElement>(`[data-inbox-row="${id}"] .inbox-row-select`)!
        .click(),
    )
  const arrive = (entry: InboxEntry): void =>
    act(() => {
      state.update((current) => ({ ...current, items: [...current.items, entry] }))
    })
  const press = (key: string): void =>
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }))
    })
  const row = (id: string): HTMLElement =>
    view.container.querySelector<HTMLElement>(`[data-inbox-row="${id}"]`)!
  // Alt and an arrow on a row's button, which moves a row that drags.
  const step = (id: string, key: "ArrowUp" | "ArrowDown"): void =>
    act(() => {
      row(id)
        .querySelector(".inbox-row-select")!
        .dispatchEvent(new KeyboardEvent("keydown", { key, altKey: true, bubbles: true }))
    })
  // Answers the entry from its sheet, and the backend takes it away, as an answer that took.
  const answer = (id: string): void =>
    act(() => {
      const asked = state.getSnapshot().items.find((each) => each.id === id)!
      handlers.current!.submit(
        asked,
        { kind: "request", answer: { type: "choice", dialog: id, option: "yes" } },
        "Allowed",
      )
      state.update((current) => ({
        ...current,
        items: current.items.filter((each) => each.id !== id),
      }))
    })
  // The backend takes the entry away unanswered, as when its agent withdraws it.
  const withdraw = (id: string): void =>
    act(() => {
      state.update((current) => ({
        ...current,
        items: current.items.filter((each) => each.id !== id),
      }))
    })
  return {
    withdraw,
    show,
    state,
    view,
    subjects,
    pill,
    open,
    arrive,
    press,
    answered,
    batches,
    row,
    order,
    step,
    handlers: () => handlers.current!,
    answer,
  }
}

describe("The Inbox's list", () => {
  context("when nothing waits", () => {
    it("says so", async () => {
      const inbox = mount([])

      expect(inbox.view.container.textContent).toContain("Nothing needs you")
      await nextFrame()
      inbox.view.unmount()
    })

    it("says agents are working only while one is", async () => {
      const idle = mount([])
      expect(idle.view.container.textContent).not.toContain("working")
      expect(idle.view.container.textContent).toContain("When an agent needs you")
      idle.view.unmount()

      const busy = mount([], true)
      expect(busy.view.container.textContent).toContain("Your agents are working.")
      await nextFrame()
      busy.view.unmount()
    })
  })

  context("when an entry arrives with no sheet open", () => {
    it("joins the list at once", async () => {
      const inbox = mount([permission("a", 1)])
      inbox.arrive(permission("b", 2))

      // The entry added last is first.
      expect(inbox.subjects()).toEqual(["Run b?", "Run a?"])
      expect(inbox.pill()).toBeNull()
      await nextFrame()
      inbox.view.unmount()
    })
  })

  context("when an entry arrives while a sheet is open", () => {
    it("is held: the list stays as it was, and the header counts it", async () => {
      const inbox = mount([permission("a", 1), permission("b", 2)])
      inbox.open("a")
      inbox.arrive(permission("c", 3))

      expect(inbox.subjects()).toHaveLength(2)
      expect(inbox.pill()?.textContent).toBe("1 new")
      expect(inbox.pill()?.getAttribute("aria-label")).toBe("Show 1 new")
      await nextFrame()
      inbox.view.unmount()
    })

    it("joins when the pill is pressed, while the sheet stays open", async () => {
      const inbox = mount([permission("a", 1)])
      inbox.open("a")
      inbox.arrive(permission("c", 3))
      act(() => inbox.pill()!.click())

      expect(inbox.subjects()).toHaveLength(2)
      expect(inbox.pill()).toBeNull()
      expect(document.querySelector(".inbox-sheet")).not.toBeNull()
      await nextFrame()
      inbox.view.unmount()
    })

    it("joins, marked as arrived, when the sheet closes on Esc", async () => {
      const inbox = mount([permission("a", 1)])
      inbox.open("a")
      inbox.arrive(permission("c", 3))
      inbox.press("Escape")

      expect(inbox.subjects()).toHaveLength(2)
      expect(
        inbox.view.container.querySelector('[data-inbox-row="c"]')?.getAttribute("data-arrived"),
      ).toBe("true")
      await nextFrame()
      inbox.view.unmount()
    })
  })

  context("when moving with j and k", () => {
    it("opens the row below and above, within the list", async () => {
      const inbox = mount([permission("a", 3), permission("b", 2), permission("c", 1)])
      inbox.open("a")
      await nextFrame()
      const current = (): string | null =>
        inbox.view.container
          .querySelector('[aria-current="true"]')
          ?.closest("[data-inbox-row]")
          ?.getAttribute("data-inbox-row") ?? null

      // A frame between keys, as a person's presses have: each sheet opened finds itself.
      const press = async (key: string) => {
        inbox.press(key)
        await nextFrame()
      }
      await press("j")
      expect(current()).toBe("b")
      // Two quick presses, with no frame between them, still both move.
      inbox.press("j")
      await press("j")
      expect(current()).toBe("c")
      await press("k")
      expect(current()).toBe("b")
      await nextFrame()
      inbox.view.unmount()
    })
  })

  context("when moving with the left and right arrows", () => {
    it("opens the item after and before from the sheet, and keeps the keyboard there", async () => {
      const inbox = mount([permission("a", 3), permission("b", 2), permission("c", 1)])
      inbox.open("a")
      await nextFrame()
      const current = (): string | null =>
        inbox.view.container
          .querySelector('[aria-current="true"]')
          ?.closest("[data-inbox-row]")
          ?.getAttribute("data-inbox-row") ?? null
      const press = async (key: string): Promise<void> => {
        const from = document.activeElement ?? document.body
        act(() => {
          from.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }))
        })
        // The next sheet takes the keyboard once it has mounted.
        await nextFrame()
        await nextFrame()
      }

      await press("ArrowRight")
      expect(current()).toBe("b")
      expect(document.activeElement?.closest(".inbox-sheet")).not.toBeNull()
      await press("ArrowRight")
      expect(current()).toBe("c")
      await press("ArrowLeft")
      expect(current()).toBe("b")
      await nextFrame()
      inbox.view.unmount()
    })

    it("leaves them to a field in the sheet, and to the list's rows", async () => {
      const inbox = mount([agentAsk("a", 1), agentAsk("b", 2)])
      inbox.open("a")
      await nextFrame()
      const field = document.querySelector<HTMLElement>(".inbox-sheet textarea, .inbox-sheet input")
      expect(field).not.toBeNull()
      act(() => {
        field!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }))
      })
      act(() => {
        inbox
          .row("a")
          .querySelector(".inbox-row-select")!
          .dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }))
      })
      await nextFrame()
      expect(inbox.row("a").dataset.selected).toBe("true")
      await nextFrame()
      inbox.view.unmount()
    })
  })

  context("when an entry that asks has been opened", () => {
    it("keeps it asking, marked as opened", async () => {
      const inbox = mount([permission("a", 1), permission("b", 2)])
      expect(inbox.row("a").dataset).toMatchObject({ needs: "true", seen: "false" })

      inbox.open("a")
      await nextFrame()
      inbox.press("Escape")
      await nextFrame()

      expect(inbox.row("a").dataset).toMatchObject({ needs: "true", seen: "true" })
      inbox.view.unmount()
    })
  })

  context("when updates sit among what asks", () => {
    it("marks the updates as asking nothing, and draws no line anywhere", async () => {
      const inbox = mount([told("u1", 1), permission("a", 2), told("u2", 3)])

      // The entry added last is first, whatever it asks.
      expect(inbox.subjects()).toEqual(["u2", "Run a?", "u1"])
      expect(inbox.row("a").dataset.needs).toBe("true")
      expect(inbox.row("u1").dataset.needs).toBe("false")
      expect(inbox.row("u2").dataset.needs).toBe("false")
      expect(
        inbox.view.container.querySelector("[data-updates-start], [data-settled-start]"),
      ).toBeNull()
      await nextFrame()
      inbox.view.unmount()
    })

    it("offers no Clear settled", async () => {
      const inbox = mount([told("u1", 1), agentAsk("b", 2, { how: "replied", at: 5 })], false, true)

      expect(inbox.view.container.querySelector('[aria-label="Clear settled"]')).toBeNull()
      await nextFrame()
      inbox.view.unmount()
    })

    it("keeps Mark all read in its place, and lets it act only while an update is unread", async () => {
      const button = (inbox: ReturnType<typeof mount>): HTMLElement | null =>
        inbox.view.container.querySelector("[data-inbox-read-all]")
      // A backend that reads many at once, which an empty read would still call.
      const asking = mount(
        [permission("a", 1), agentAsk("b", 2)],
        false,
        false,
        false,
        false,
        true,
        true,
        true,
      )
      expect(button(asking)?.getAttribute("aria-label")).toBe("Nothing unread")
      expect(button(asking)?.getAttribute("aria-disabled")).toBe("true")
      act(() => button(asking)!.click())
      expect(asking.batches).toEqual([])
      expect(asking.answered).toEqual([])
      await nextFrame()
      asking.view.unmount()

      const inbox = mount([told("u1", 1), permission("a", 2), told("u2", 3)])
      expect(button(inbox)?.getAttribute("aria-label")).toBe("Mark 2 updates read")
      act(() =>
        inbox.state.update((current) => ({
          ...current,
          items: current.items.filter((entry) => entry.id !== "u1"),
        })),
      )
      expect(button(inbox)?.getAttribute("aria-label")).toBe("Mark 1 update read")
      expect(button(inbox)?.hasAttribute("aria-disabled")).toBe(false)
      act(() =>
        inbox.state.update((current) => ({
          ...current,
          items: current.items.map((entry) =>
            entry.id === "u2" ? { ...entry, settled: { how: "read", at: 4 } } : entry,
          ),
        })),
      )
      expect(button(inbox)?.getAttribute("aria-label")).toBe("Nothing unread")
      expect(button(inbox)?.getAttribute("aria-disabled")).toBe("true")
      await nextFrame()
      inbox.view.unmount()
    })

    it("marks every unread update read, and leaves what asks", async () => {
      const newer: InboxEntry = {
        id: "newer",
        source,
        at: 6,
        stopped: false,
        seen: false,
        kind: "update",
        update: { type: "newer", subject: "newer", body: "" },
      }
      const inbox = mount([
        told("u1", 1),
        permission("a", 2),
        agentAsk("b", 3),
        { ...told("read", 4), settled: { how: "read", at: 5 } },
        told("u2", 5),
        newer,
        told("failed", 7),
        told("reading", 8),
      ])
      act(() =>
        inbox.state.update((current) => ({
          ...current,
          failed: { failed: "Couldn't reach the runner." },
          answering: { reading: true },
        })),
      )
      act(() => inbox.view.container.querySelector<HTMLElement>("[data-inbox-read-all]")!.click())

      // A read that failed is tried again: the person asked for them all.
      expect(inbox.answered.toSorted()).toEqual(["failed", "u1", "u2"])
      await nextFrame()
      inbox.view.unmount()
    })

    it("reads them in one go where the backend reads many at once", async () => {
      const inbox = mount(
        [told("u1", 1), permission("a", 2), told("u2", 3)],
        false,
        false,
        false,
        false,
        true,
        true,
        true,
      )
      act(() => inbox.view.container.querySelector<HTMLElement>("[data-inbox-read-all]")!.click())

      expect(inbox.batches.map((ids) => ids.toSorted())).toEqual([["u1", "u2"]])
      expect(inbox.answered).toEqual([])
      await nextFrame()
      inbox.view.unmount()
    })
  })

  context("when an update's entry is in sight", () => {
    // The entries the list watches, which a test brings into sight or takes out of it.
    const watched = new Map<Element, IntersectionObserverCallback>()
    const sight = (element: Element, inSight: boolean): void =>
      act(() => {
        const entry = { isIntersecting: inSight, intersectionRatio: inSight ? 1 : 0 }
        watched.get(element)?.([entry as IntersectionObserverEntry], {} as IntersectionObserver)
      })
    beforeEach(() => {
      vi.stubGlobal(
        "IntersectionObserver",
        class {
          constructor(private readonly report: IntersectionObserverCallback) {}
          observe(element: Element): void {
            watched.set(element, this.report)
          }
          disconnect(): void {
            for (const [element, report] of watched)
              if (report === this.report) watched.delete(element)
          }
        },
      )
    })
    afterEach(() => {
      vi.useRealTimers()
      vi.unstubAllGlobals()
      watched.clear()
    })

    it("keeps it unread while the person looks at the list, however long", async () => {
      const inbox = mount([told("u", 1)])
      await nextFrame()
      vi.useFakeTimers()
      sight(inbox.row("u"), true)
      act(() => void vi.advanceTimersByTime(sightDwellMs * 20))
      expect(inbox.answered).toEqual([])
      vi.useRealTimers()
      inbox.view.unmount()
    })

    it("reads it once the panel goes, and nothing that asks or wasn't in sight", async () => {
      const inbox = mount([told("u", 1), told("below", 2), permission("a", 3)])
      await nextFrame()
      vi.useFakeTimers()
      sight(inbox.row("u"), true)
      sight(inbox.row("a"), true)
      act(() => void vi.advanceTimersByTime(sightDwellMs))
      expect(inbox.answered).toEqual([])
      inbox.show(false)
      expect(inbox.answered).toEqual(["u"])
      // Once: coming back and leaving again reads nothing more.
      inbox.show(true)
      inbox.show(false)
      expect(inbox.answered).toEqual(["u"])
      vi.useRealTimers()
      inbox.view.unmount()
    })

    it("reads it once the person stops looking at the page", async () => {
      const inbox = mount([told("u", 1)])
      await nextFrame()
      vi.useFakeTimers()
      sight(inbox.row("u"), true)
      act(() => void vi.advanceTimersByTime(sightDwellMs))
      inbox.show(true, false)
      expect(inbox.answered).toEqual(["u"])
      vi.useRealTimers()
      inbox.view.unmount()
    })

    it("reads it as the list is taken down while they look", async () => {
      const inbox = mount([told("u", 1)])
      await nextFrame()
      vi.useFakeTimers()
      sight(inbox.row("u"), true)
      act(() => void vi.advanceTimersByTime(sightDwellMs))
      inbox.view.unmount()
      expect(inbox.answered).toEqual(["u"])
      vi.useRealTimers()
    })

    it("doesn't read one scrolled past, or one already resolved", async () => {
      const resolved = { ...told("r", 2), settled: { how: "read", at: 3 } } as InboxEntry
      const inbox = mount([told("u", 1), resolved])
      await nextFrame()
      vi.useFakeTimers()
      sight(inbox.row("u"), true)
      act(() => void vi.advanceTimersByTime(sightDwellMs / 2))
      sight(inbox.row("u"), false)
      sight(inbox.row("r"), true)
      act(() => void vi.advanceTimersByTime(sightDwellMs * 2))
      inbox.show(false)
      expect(inbox.answered).toEqual([])
      vi.useRealTimers()
      inbox.view.unmount()
    })

    it("doesn't read one that was opened meanwhile, which reads it already", async () => {
      const inbox = mount([told("u", 1)])
      await nextFrame()
      vi.useFakeTimers()
      sight(inbox.row("u"), true)
      act(() => void vi.advanceTimersByTime(sightDwellMs))
      inbox.open("u")
      expect(inbox.answered).toEqual(["u"])
      act(() => {
        inbox.state.update((current) => ({
          ...current,
          items: current.items.map((entry) => ({ ...entry, settled: { how: "read", at: 9 } })),
        }))
      })
      inbox.show(false)
      expect(inbox.answered).toEqual(["u"])
      vi.useRealTimers()
      inbox.view.unmount()
    })

    it("doesn't see it while the Inbox's panel isn't shown", async () => {
      const inbox = mount([told("u", 1)], false, false, false, false, false)
      await nextFrame()
      vi.useFakeTimers()
      sight(inbox.row("u"), true)
      act(() => void vi.advanceTimersByTime(sightDwellMs * 2))
      inbox.show(true)
      inbox.show(false)
      expect(inbox.answered).toEqual([])
      vi.useRealTimers()
      inbox.view.unmount()
    })

    it("doesn't read again one whose read failed, which waits to be opened", async () => {
      const inbox = mount([told("u", 1)])
      await nextFrame()
      vi.useFakeTimers()
      sight(inbox.row("u"), true)
      act(() => void vi.advanceTimersByTime(sightDwellMs))
      act(() => {
        inbox.state.update((current) => ({ ...current, failed: { u: "That didn't take." } }))
      })
      sight(inbox.row("u"), true)
      act(() => void vi.advanceTimersByTime(sightDwellMs * 2))
      inbox.show(false)
      expect(inbox.answered).toEqual([])
      vi.useRealTimers()
      inbox.view.unmount()
    })

    it("doesn't see it while the person doesn't look at the page", async () => {
      const inbox = mount([told("u", 1)], false, false, false, false, true, false)
      await nextFrame()
      vi.useFakeTimers()
      sight(inbox.row("u"), true)
      act(() => void vi.advanceTimersByTime(sightDwellMs * 2))
      inbox.show(false, false)
      expect(inbox.answered).toEqual([])
      vi.useRealTimers()
      inbox.view.unmount()
    })
  })

  context("when an ask can be dismissed", () => {
    const dismissButton = (inbox: ReturnType<typeof mount>, id: string): HTMLElement | null =>
      inbox.row(id).querySelector<HTMLElement>(".inbox-row-dismiss")

    it("offers it on a Novadeck ask only, and only where the backend can", async () => {
      const inbox = mount([agentAsk("a", 1), permission("p", 2), told("u", 3)], false, true)

      expect(dismissButton(inbox, "a")?.getAttribute("aria-label")).toBe("Dismiss: a")
      expect(dismissButton(inbox, "p")).toBeNull()
      expect(dismissButton(inbox, "u")).toBeNull()
      inbox.view.unmount()

      const without = mount([agentAsk("a", 1)])
      expect(without.row("a").querySelector(".inbox-row-dismiss")).toBeNull()
      await nextFrame()
      without.view.unmount()
    })

    it("resolves the row in place on the button, and the count follows", async () => {
      const inbox = mount([agentAsk("a", 3), agentAsk("b", 2), told("u", 1)], false, true)
      act(() => dismissButton(inbox, "a")!.click())

      expect(inbox.subjects()).toEqual(["a", "b", "u"])
      expect(inbox.row("a").dataset).toMatchObject({ settled: "dismissed", needs: "false" })
      expect(inbox.row("a").querySelector(".inbox-row-extra")?.textContent).toBe("· Dismissed")
      expect(dismissButton(inbox, "a")).toBeNull()
      await nextFrame()
      inbox.view.unmount()
    })

    it("resolves on Delete, and the keyboard goes on to the next row", async () => {
      const inbox = mount([agentAsk("a", 2), agentAsk("b", 1)], false, true)
      const select = (id: string): HTMLElement =>
        inbox.row(id).querySelector<HTMLElement>(".inbox-row-select")!
      select("a").focus()
      act(() => {
        select("a").dispatchEvent(
          new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true }),
        )
      })

      expect(inbox.row("a").dataset.settled).toBe("dismissed")
      expect(document.activeElement).toBe(select("b"))
      await nextFrame()
      inbox.view.unmount()
    })

    it("opens a resolved row's sheet to read, and j and k skip it", async () => {
      const inbox = mount(
        [agentAsk("a", 3), agentAsk("b", 2, { how: "replied", at: 5 }), agentAsk("c", 1)],
        false,
        true,
      )
      inbox.open("b")
      expect(document.querySelector(".inbox-sheet")?.getAttribute("data-state")).toBe("settled")
      expect(document.querySelector(".inbox-sheet .request-options")).toBeNull()
      expect(document.querySelector(".inbox-sheet .request-note")?.textContent).toBe(
        "You wrote to @moth in its terminal, so this ask is closed.",
      )
      inbox.open("a")
      inbox.press("j")

      expect(inbox.row("c").dataset.selected).toBe("true")
      await nextFrame()
      inbox.view.unmount()
    })

    it("keeps the sheet of an ask that resolves open, saying so in place of its answers", async () => {
      const inbox = mount([agentAsk("a", 2), agentAsk("b", 1)], false, true)
      inbox.open("a")
      expect(document.querySelector(".inbox-sheet .request-options")).not.toBeNull()
      act(() => dismissButton(inbox, "a")!.click())
      await nextFrame()

      expect(document.querySelector(".console-tag")?.textContent).toBe("Dismissed")
      expect(document.querySelector(".inbox-sheet .request-note")?.textContent).toBe(
        "You dismissed this entry. @moth was told.",
      )
      expect(document.querySelector(".inbox-sheet .request-options")).toBeNull()
      inbox.press("j")
      expect(inbox.row("b").dataset.selected).toBe("true")
      inbox.view.unmount()
    })
  })

  context("where the backend keeps an order", () => {
    it("moves a row that asks a place with Alt and an arrow, and keeps the new order", async () => {
      const inbox = mount(
        [permission("a", 3), permission("b", 2), told("u", 1)],
        false,
        false,
        true,
      )
      inbox.step("a", "ArrowDown")

      expect(inbox.order.getSnapshot()).toEqual(["b@2", "a@3"])
      expect(inbox.subjects()).toEqual(["Run b?", "Run a?", "u"])
      // The last row that asks goes no further: the update below it never moves.
      inbox.step("a", "ArrowDown")
      expect(inbox.order.getSnapshot()).toEqual(["b@2", "a@3"])
      expect(inbox.row("u").querySelector(".inbox-row-select")?.ariaKeyShortcuts).toBeNull()
      await nextFrame()
      inbox.view.unmount()
    })

    it("puts what comes after ahead of a row put off", async () => {
      const inbox = mount([permission("a", 2), permission("b", 1)], false, false, true)
      inbox.step("a", "ArrowDown")
      inbox.arrive(permission("c", 3))

      expect(inbox.subjects()).toEqual(["Run c?", "Run b?", "Run a?"])
      await nextFrame()
      inbox.view.unmount()
    })
  })

  context("where the backend keeps no order", () => {
    it("moves no row", async () => {
      const inbox = mount([permission("a", 2), permission("b", 1)])
      inbox.step("a", "ArrowDown")

      expect(inbox.subjects()).toEqual(["Run a?", "Run b?"])
      expect(inbox.row("a").querySelector(".inbox-row-select")?.ariaKeyShortcuts).toBeNull()
      await nextFrame()
      inbox.view.unmount()
    })
  })

  context("when a sheet opens for its entry alone, as from a toast", () => {
    const current = (inbox: ReturnType<typeof mount>): string | null =>
      inbox.view.container
        .querySelector('[aria-current="true"]')
        ?.closest("[data-inbox-row]")
        ?.getAttribute("data-inbox-row") ?? null
    const sheet = (): Element | null => document.querySelector(".inbox-sheet")

    it("goes on to what asks next once answered, opened from the list", async () => {
      const inbox = mount([permission("a", 1), permission("b", 2)])
      inbox.open("a")
      await nextFrame()
      inbox.answer("a")
      await nextFrame()
      expect(current(inbox)).toBe("b")
      inbox.view.unmount()
    })

    it("closes once answered, and puts back what it took the place of", async () => {
      const inbox = mount([permission("a", 1), permission("b", 2)])
      const back: string[] = []
      act(() => inbox.handlers().open("a", { once: true, after: () => void back.push("a") }))
      await nextFrame()
      expect(current(inbox)).toBe("a")
      inbox.answer("a")
      await nextFrame()
      expect(current(inbox)).toBeNull()
      expect(sheet()).toBeNull()
      expect(back).toEqual(["a"])
      inbox.view.unmount()
    })

    it("becomes an ordinary sheet once the person goes on to another row", async () => {
      const inbox = mount([permission("a", 1), permission("b", 2), permission("c", 3)])
      const back: string[] = []
      act(() => inbox.handlers().open("a", { once: true, after: () => void back.push("a") }))
      await nextFrame()
      inbox.press("j")
      await nextFrame()
      inbox.answer("b")
      await nextFrame()
      expect(current(inbox)).not.toBeNull()
      expect(back).toEqual([])
      inbox.view.unmount()
    })

    it("stays one for the next row clicked from a toast, putting back what the first took over", async () => {
      const inbox = mount([permission("a", 1), permission("b", 2), permission("c", 3)])
      const back: string[] = []
      act(() => inbox.handlers().open("a", { once: true, after: () => void back.push("a") }))
      await nextFrame()
      // The Inbox shows now, so the second click has nothing of its own to put back.
      act(() => inbox.handlers().open("b", { once: true, after: undefined }))
      await nextFrame()
      inbox.answer("b")
      await nextFrame()
      expect(current(inbox)).toBeNull()
      expect(back).toEqual(["a"])
      inbox.view.unmount()
    })

    it("is an ordinary sheet where the person is already going through the Inbox", async () => {
      const inbox = mount([permission("a", 1), permission("b", 2), permission("c", 3)])
      const back: string[] = []
      inbox.open("a")
      await nextFrame()
      act(() => inbox.handlers().open("b", { once: true, after: () => void back.push("b") }))
      await nextFrame()
      inbox.answer("b")
      await nextFrame()
      expect(current(inbox)).not.toBeNull()
      expect(back).toEqual([])
      inbox.view.unmount()
    })

    it("puts back what it took the place of when its entry goes unanswered", async () => {
      const inbox = mount([permission("a", 1), permission("b", 2)])
      const back: string[] = []
      act(() => inbox.handlers().open("a", { once: true, after: () => void back.push("a") }))
      await nextFrame()
      inbox.withdraw("a")
      await nextFrame()
      expect(sheet()).toBeNull()
      expect(back).toEqual(["a"])
      inbox.view.unmount()
    })

    it("puts back what it took the place of when closed after its ask settled", async () => {
      const inbox = mount([agentAsk("a", 1), agentAsk("b", 2)], false, true)
      const back: string[] = []
      act(() => inbox.handlers().open("a", { once: true, after: () => void back.push("a") }))
      await nextFrame()
      act(() => inbox.handlers().dismiss!("a"))
      await nextFrame()
      // The sheet stays to say so, until the person closes it.
      expect(back).toEqual([])
      inbox.press("Escape")
      await nextFrame()
      expect(sheet()).toBeNull()
      expect(back).toEqual(["a"])
      inbox.view.unmount()
    })

    it("puts nothing back when closed unanswered", async () => {
      const inbox = mount([permission("a", 1), permission("b", 2)])
      const back: string[] = []
      act(() => inbox.handlers().open("a", { once: true, after: () => void back.push("a") }))
      await nextFrame()
      inbox.press("Escape")
      await nextFrame()
      expect(sheet()).toBeNull()
      expect(back).toEqual([])
      inbox.view.unmount()
    })

    it("closes when snoozed from, and puts back what it took the place of", async () => {
      const inbox = mount([permission("a", 1), permission("b", 2)], false, false, false, true)
      const back: string[] = []
      act(() => inbox.handlers().open("a", { once: true, after: () => void back.push("a") }))
      await nextFrame()
      act(() => document.querySelector<HTMLElement>('.inbox-sheet [aria-label="Snooze"]')!.click())
      await nextFrame()
      expect(current(inbox)).toBeNull()
      expect(back).toEqual(["a"])
      inbox.view.unmount()
    })
  })

  context("where the backend keeps snoozes", () => {
    const current = (inbox: ReturnType<typeof mount>): string | null =>
      inbox.view.container
        .querySelector('[aria-current="true"]')
        ?.closest("[data-inbox-row]")
        ?.getAttribute("data-inbox-row") ?? null
    const count = (inbox: ReturnType<typeof mount>): string =>
      inbox.view.container.querySelector(".count")?.textContent ?? ""
    const keyOn = (element: Element, key: string): void =>
      act(() => {
        element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }))
      })

    it("snoozes a row with S: it keeps its place, says so, and stops counting", async () => {
      const inbox = mount([permission("a", 2), permission("b", 1)], false, false, true, true)
      expect(count(inbox)).toBe("2 waiting")
      keyOn(inbox.row("a").querySelector(".inbox-row-select")!, "s")

      expect(inbox.row("a").dataset.snoozed).toBe("true")
      expect(inbox.row("a").textContent).toContain("Snoozed")
      expect(inbox.subjects()).toEqual(["Run a?", "Run b?"])
      expect(count(inbox)).toBe("1 waiting")
      // It still drags with the rest.
      expect(inbox.row("a").querySelector(".inbox-row-select")?.ariaKeyShortcuts).toContain(
        "Alt+ArrowUp",
      )
      keyOn(inbox.row("a").querySelector(".inbox-row-select")!, "S")
      expect(inbox.row("a").dataset.snoozed).toBeUndefined()
      expect(count(inbox)).toBe("2 waiting")
      await nextFrame()
      inbox.view.unmount()
    })

    it("has its unsnooze button for a dismiss button while snoozed, and Delete does nothing", async () => {
      const inbox = mount([agentAsk("a", 1), agentAsk("b", 2)], false, true, false, true)
      const select = (): HTMLElement => inbox.row("a").querySelector(".inbox-row-select")!
      const button = (name: string): HTMLElement | null =>
        inbox.row("a").querySelector<HTMLElement>(`.inbox-row-${name}`)
      expect(button("dismiss")).not.toBeNull()
      expect(button("snooze")?.getAttribute("aria-label")).toBe("Snooze: a")

      act(() => button("snooze")!.click())
      expect(inbox.row("a").dataset).toMatchObject({ snoozed: "true", dismissable: "false" })
      expect(button("dismiss")).toBeNull()
      expect(button("snooze")?.getAttribute("aria-label")).toBe("Unsnooze: a")
      keyOn(select(), "Delete")
      expect(inbox.row("a").dataset.settled).toBeUndefined()
      // The other row, not snoozed, keeps its own.
      expect(inbox.row("b").querySelector(".inbox-row-dismiss")).not.toBeNull()

      // Brought back, it can be dismissed again; a double click's second click dismisses nothing.
      act(() => button("snooze")!.click())
      expect(inbox.row("a").dataset.snoozed).toBeUndefined()
      act(() => {
        button("dismiss")!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }))
      })
      expect(inbox.row("a").dataset.settled).toBeUndefined()
      keyOn(select(), "Delete")
      expect(inbox.row("a").dataset.settled).toBe("dismissed")
      await nextFrame()
      inbox.view.unmount()
    })

    it("is stepped past by the arrows from an open sheet", async () => {
      const inbox = mount(
        [permission("a", 3), permission("b", 2), permission("c", 1)],
        false,
        false,
        false,
        true,
      )
      keyOn(inbox.row("b").querySelector(".inbox-row-select")!, "s")
      inbox.open("a")
      await nextFrame()
      keyOn(document.querySelector(".inbox-sheet-title") ?? document.body, "ArrowRight")
      await nextFrame()
      expect(current(inbox)).toBe("c")
      await nextFrame()
      inbox.view.unmount()
    })

    it("snoozed from its sheet, opens what asks next, past any other snoozed", async () => {
      const inbox = mount(
        [permission("a", 1), permission("b", 2), permission("c", 3)],
        false,
        false,
        false,
        true,
      )
      keyOn(inbox.row("b").querySelector(".inbox-row-select")!, "s")
      inbox.open("a")
      await nextFrame()
      act(() => document.querySelector<HTMLElement>('.inbox-sheet [aria-label="Snooze"]')!.click())
      await nextFrame()

      expect(inbox.row("a").dataset.snoozed).toBe("true")
      expect(current(inbox)).toBe("c")
      expect(count(inbox)).toBe("1 waiting")
      await nextFrame()
      inbox.view.unmount()
    })
  })
})
