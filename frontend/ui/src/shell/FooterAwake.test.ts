import { nextFrame, render, type Rendered } from "@novadeck/test-kit/render"
import { act, createElement } from "react"
import { afterEach, vi } from "vitest"

import { context, describe, expect, it } from "../test"
import { FooterAwake, timeLeft } from "./FooterAwake"

// jsdom has no layout: an open menu's positioning observes no resizes.
Object.assign(globalThis, {
  ResizeObserver: class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  },
})

const mounted: Rendered[] = []
afterEach(() => {
  mounted.splice(0).forEach((page) => page.unmount())
  vi.useRealTimers()
})

const settle = async () => {
  for (let frame = 0; frame < 6; frame += 1)
    // eslint-disable-next-line no-await-in-loop -- Each frame comes after the one before.
    await nextFrame()
}

const minute = 60_000
const at = 1_700_000_000_000

type Choice = { readonly until: number | null; readonly hours?: 1 | 3 } | null

const show = (choice: Choice, holding = false) => {
  const chosen: Choice[] = []
  const props = (next: Choice, nextHolding: boolean) => ({
    choice: next,
    holding: nextHolding,
    onChoose: (picked: Choice) => void chosen.push(picked),
  })
  const page = render(createElement(FooterAwake, props(choice, holding)))
  mounted.push(page)
  const cup = (): HTMLButtonElement => page.container.querySelector("button.footer-awake")!
  const open = async () => {
    act(() => cup().click())
    await settle()
  }
  const rows = (): HTMLElement[] => [
    ...document.querySelectorAll<HTMLElement>('[data-scope="menu"][data-part="item"]'),
  ]
  const row = (label: string) => rows().find((each) => each.textContent?.startsWith(label))
  return {
    chosen,
    cup,
    open,
    rows,
    row,
    again: (next: Choice, nextHolding: boolean) =>
      page.rerender(createElement(FooterAwake, props(next, nextHolding))),
  }
}

describe("the footer's coffee cup", () => {
  it("is a button named Keep awake, with the cup drawn at the footer's icon size", () => {
    vi.useFakeTimers()
    vi.setSystemTime(at)
    const { cup } = show(null)
    expect(cup().getAttribute("aria-label")).toBe("Keep awake")
    expect(cup().classList.contains("footer-update")).toBe(true)
    const svg = cup().querySelector("svg")!
    expect(svg.getAttribute("width")).toBe("12")
    expect(svg.getAttribute("viewBox")).toBe("0 0 24 24")
  })

  context("by the choice", () => {
    it("is as quiet as its neighbours, with no steam, while agents alone keep it awake", () => {
      vi.useFakeTimers()
      vi.setSystemTime(at)
      const shown = show(null, false)
      shown.again(null, true)
      expect(shown.cup().hasAttribute("data-chosen")).toBe(false)
      expect(shown.cup().querySelectorAll(".awake-steam")).toHaveLength(0)
    })

    it.each([
      ["a timed one", { until: at + 42 * minute, hours: 1 as const }],
      ["one with no end", { until: null }],
    ])("is marked, with its steam, while %s holds", (_name, choice) => {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
      vi.setSystemTime(at)
      const { cup } = show(choice, true)
      expect(cup().hasAttribute("data-chosen")).toBe(true)
      expect(cup().querySelectorAll(".awake-steam")).toHaveLength(3)
    })
  })

  describe("its menu", () => {
    it("has a title and three choices, none checked by default, as agents need none", async () => {
      const { open, rows } = show(null)
      await open()
      const menu = document.querySelector('[data-scope="menu"][data-part="content"]')!
      expect(menu.textContent).toContain("Keep this computer awake")
      expect(rows().map((each) => each.textContent)).toEqual([
        "For 1 hour",
        "For 3 hours",
        "Until you turn it off",
      ])
      expect(rows().map((each) => each.getAttribute("aria-checked"))).toEqual([
        "false",
        "false",
        "false",
      ])
      expect(rows().map((each) => each.getAttribute("role"))).toEqual([
        "menuitemcheckbox",
        "menuitemcheckbox",
        "menuitemcheckbox",
      ])
    })

    it("has no settings row and no switch", async () => {
      const { open } = show(null)
      await open()
      const menu = document.querySelector('[data-scope="menu"][data-part="content"]')!
      expect(menu.textContent).not.toContain("settings")
      expect(menu.querySelector('[role="switch"]')).toBeNull()
    })

    it("checks the timed row chosen, with its time left", async () => {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
      vi.setSystemTime(at)
      const { open, rows } = show({ until: at + 42 * minute, hours: 1 })
      await open()
      expect(rows().map((each) => each.getAttribute("aria-checked"))).toEqual([
        "true",
        "false",
        "false",
      ])
      expect(rows()[0]?.textContent).toBe("For 1 hour42 min left")
    })

    it("says a long time left in hours and minutes", async () => {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
      vi.setSystemTime(at)
      const { open, row } = show({ until: at + 125 * minute, hours: 3 })
      await open()
      expect(row("For 3 hours")?.textContent).toBe("For 3 hours2 h 5 min left")
    })

    it("checks Until you turn it off, with no time", async () => {
      const { open, rows } = show({ until: null })
      await open()
      expect(rows().map((each) => each.getAttribute("aria-checked"))).toEqual([
        "false",
        "false",
        "true",
      ])
      expect(rows()[2]?.textContent).toBe("Until you turn it off")
    })

    it("chooses each row: an hour and three from now, and no end", async () => {
      vi.useFakeTimers({ toFake: ["Date"] })
      vi.setSystemTime(at)
      const shown = show(null)
      for (const label of ["For 1 hour", "For 3 hours", "Until you turn it off"]) {
        // oxlint-disable-next-line no-await-in-loop -- One menu at a time.
        await shown.open()
        act(() => shown.row(label)!.click())
        // oxlint-disable-next-line no-await-in-loop -- Once it has closed.
        await settle()
      }
      expect(shown.chosen).toEqual([
        { until: at + 3_600_000, hours: 1 },
        { until: at + 3 * 3_600_000, hours: 3 },
        { until: null },
      ])
    })

    it.each([
      ["For 1 hour", { until: at + 42 * minute, hours: 1 as const }],
      ["For 3 hours", { until: at + 125 * minute, hours: 3 as const }],
      ["Until you turn it off", { until: null }],
    ])("clears %s when it is picked again, back to agents alone", async (label, choice) => {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
      vi.setSystemTime(at)
      const shown = show(choice)
      await shown.open()
      act(() => shown.row(label)!.click())
      await settle()
      expect(shown.chosen).toEqual([null])
    })
  })

  describe("its tooltip", () => {
    const tip = async (choice: Choice, holding: boolean) => {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
      vi.setSystemTime(at)
      const { cup } = show(choice, holding)
      act(() => {
        cup().dispatchEvent(new FocusEvent("focusin", { bubbles: true }))
        cup().focus()
      })
      await settle()
      return document.querySelector('[data-scope="tooltip"][data-part="content"]')?.textContent
    }

    it.each([
      ["agents work and one does", null, true, "Keeping this computer awake while agents work."],
      ["agents work and none does", null, false, "Awake while agents work. None is working now."],
      [
        "a timer runs",
        { until: at + 42 * minute, hours: 1 as const },
        true,
        "Awake for 42 more minutes.",
      ],
      [
        "a timer runs out soon",
        { until: at + 30_000, hours: 1 as const },
        true,
        "Awake for 1 more minute.",
      ],
      [
        "a timer runs long",
        { until: at + 125 * minute, hours: 3 as const },
        true,
        "Awake for 2 h 5 min more.",
      ],
      ["there is no end", { until: null }, true, "Awake until you turn it off."],
    ])("says, when %s, %s", async (_name, choice, holding, text) => {
      expect(await tip(choice, holding)).toBe(text)
    })
  })

  describe("a timer running", () => {
    it("counts its time left down by the minute", async () => {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
      vi.setSystemTime(at)
      const { open, row } = show({ until: at + 42 * minute, hours: 1 })
      await open()
      expect(row("For 1 hour")?.textContent).toContain("42 min left")
      await act(() => vi.advanceTimersByTimeAsync(5 * minute + 100))
      expect(row("For 1 hour")?.textContent).toContain("37 min left")
    })

    it("clears its choice as its time runs out, by itself", async () => {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] })
      vi.setSystemTime(at)
      const { open, rows } = show({ until: at + 2 * minute, hours: 1 })
      await act(() => vi.advanceTimersByTimeAsync(2 * minute + 100))
      await open()
      expect(rows().map((each) => each.getAttribute("aria-checked"))).toEqual([
        "false",
        "false",
        "false",
      ])
      expect(rows()[0]?.textContent).toBe("For 1 hour")
    })
  })
})

describe("a time left", () => {
  it.each([
    [1, "1 min"],
    [30_000, "1 min"],
    [42 * minute, "42 min"],
    [59 * minute + 1, "1 h"],
    [60 * minute, "1 h"],
    [125 * minute, "2 h 5 min"],
    [180 * minute, "3 h"],
  ])("%s ms reads %s", (ms, text) => {
    expect(timeLeft(ms)).toBe(text)
  })
})
