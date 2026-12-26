import { demoInboxIds } from "@novadeck/demo/inbox/fixtures"
import { onTestFinished } from "vitest"
import { cdp, page, userEvent } from "vitest/browser"

import { desktopWindow } from "../support/backend"
import { preferencesDialog } from "../support/keyboard"
import { pressableToasts } from "../support/toasts"
import { appearsAt, expectStaysAbsent, openWorkspace, sidebarPanel } from "../support/workspace"
import { context, describe, expect, it } from "../test"

// The Inbox's toasts: a new Inbox entry that needs the person rings as a toast while the app has
// their focus, and as the OS notification while it hasn't. The spec's app (`&desktop=on`) is
// desktop-like: it reports the window's focus, which the spec moves, and keeps the
// notifications it was asked to show. The person looks at storefront's first terminal, which
// is where the preview ask (the demo's) comes from.
const route = (extra = "") =>
  `/projects/storefront/sessions/initial/focus?terminal=storefront-initial-01&desktop=on${extra}`

// The demo's Inbox entries that need the person, from terminals other than the one looked at.
const asks = [
  demoInboxIds.webhook,
  demoInboxIds.login,
  demoInboxIds.codexPermission,
  demoInboxIds.stuck,
]

// The grace a new entry waits before it rings; a toast is waited for past it.
const graceMs = 2_000
const rings = { timeout: 8_000 }

const toasts = (): Element[] => [...document.querySelectorAll(".toast")]
const toastTexts = (): string[] => toasts().map((each) => each.textContent ?? "")
// The pill counting the rest: "+1 more" at rest, "1 more in the Inbox" once the pointer is
// over the stack and it fans out.
const more = () => page.getByRole("button", { name: /^\+\d+ more$/ })
// A row's own button, by its words: not the buttons beside it that name it too (Dismiss,
// Snooze, Unsnooze).
const inboxRow = (subject: RegExp | string) => {
  const words = typeof subject === "string" ? new RegExp(subject) : subject
  return page.getByRole("list", { name: "Messages from your agents" }).getByRole("button", {
    name: new RegExp(`^(?!(?:Dismiss|Snooze|Unsnooze): ).*(?:${words.source})`, words.flags),
  })
}

// The tab of the terminal the webhook ask comes from, in api-service, another project.
const webhookTab = '.terminal-tab[data-terminal-tab-id="api-service-initial-02"]'

const open = async (extra?: string): Promise<void> => {
  await openWorkspace(route(extra))
}

const nothingToasts = (): Promise<void> =>
  expectStaysAbsent({ shown: () => toasts().length > 0, name: "a toast" }, { ms: 5_000 })

describe("The Inbox's toasts", () => {
  pressableToasts()

  context("while the app has the person's focus", () => {
    it("rings a new entry that needs them after a grace, and sends no OS notice", async () => {
      await open()

      const toastAt = appearsAt(".toast")
      const arrived = performance.now()
      desktopWindow.arrive(demoInboxIds.webhook)

      await expect.poll(toastTexts, rings).toHaveLength(1)
      // Not at once: the person or the agent may settle it in the grace. Timed from the arrival,
      // so a slow runner only widens the gap (a few ms short of 2 s for the clock's grain).
      expect(toastAt()! - arrived).toBeGreaterThanOrEqual(graceMs - 50)
      expect(toastTexts()[0]).toMatch(/asks you/)
      expect(toastTexts()[0]).toMatch(/api-service/)
      expect(desktopWindow.notices()).toEqual([])
    })

    it("closes at its ×, leaving the entry in the Inbox", async () => {
      await open()
      desktopWindow.arrive(demoInboxIds.webhook)
      await expect.poll(toastTexts, rings).toHaveLength(1)

      // The × takes presses only once the toast is hovered (or focused), and after it landed.
      await userEvent.hover(page.elementLocator(toasts()[0]!))
      await new Promise((resolve) => setTimeout(resolve, 600))
      await page.elementLocator(toasts()[0]!.querySelector(".toast-close")!).click()

      await expect.poll(toastTexts).toHaveLength(0)
      await sidebarPanel("Inbox").click()
      await expect.element(inboxRow(/Webhook|retry|webhook/i).first()).toBeVisible()
    })

    it("opens the entry beside its terminal's tab at a click, in that terminal's project", async () => {
      await open()
      desktopWindow.arrive(demoInboxIds.webhook)
      await expect.poll(toastTexts, rings).toHaveLength(1)
      // A click as a toast lands is ignored (for 400 ms), as one meant for what was under it.
      await new Promise((resolve) => setTimeout(resolve, 600))

      await userEvent.click(page.elementLocator(document.querySelector('.toast[data-rank="0"]')!))

      // Its project, api-service, is in front, its terminal selected, and the sidebar on Terminals.
      const tabOf = (): Element | null => document.querySelector(webhookTab)
      await expect.poll(() => tabOf()?.querySelector('[aria-current="true"]')).toBeTruthy()
      await expect.element(sidebarPanel("Terminals")).toBeChecked()
      // Its entry's sheet, named by the terminal the ask comes from.
      const sheet = page.getByRole("dialog", { name: "Dev server" })
      await expect.element(sheet).toBeVisible()
      const tab = tabOf()!
      // Beside the tab, past the sidebar's edge, as a click on its mark opens it. A sheet is on
      // the page a moment before it is placed, at the page's corner till then.
      await expect
        .poll(() => sheet.element().getBoundingClientRect().left)
        .toBeGreaterThanOrEqual(tab.getBoundingClientRect().right - 1)
      // The keyboard goes to it, where Escape closes it, as from a mark.
      await expect
        .poll(() => document.activeElement?.closest(".inbox-sheet") ?? null)
        .not.toBeNull()
      await expect.poll(toastTexts).toHaveLength(0)
    })

    it("opens the sidebar for it where the person had hidden it", async () => {
      await open()
      // The open panel's own button hides the sidebar.
      await sidebarPanel("Terminals").click()
      await expect
        .poll(() => document.querySelector(".terminal-tab")?.checkVisibility() ?? false)
        .toBe(false)
      desktopWindow.arrive(demoInboxIds.webhook)
      await expect.poll(toastTexts, rings).toHaveLength(1)
      await new Promise((resolve) => setTimeout(resolve, 600))

      await userEvent.click(page.elementLocator(document.querySelector('.toast[data-rank="0"]')!))

      await expect
        .poll(() => document.querySelector(webhookTab)?.checkVisibility() ?? false)
        .toBe(true)
      await expect.element(page.getByRole("dialog", { name: "Dev server" })).toBeVisible()
    })

    it("rings an Antigravity ask, whose entry names Antigravity in its words for it", async () => {
      await open()
      desktopWindow.arriveAs(demoInboxIds.codexPermission, "agy")
      await expect.poll(toastTexts, rings).toHaveLength(1)
      expect(toastTexts()[0]).toMatch(/wants to run a command/)
      await new Promise((resolve) => setTimeout(resolve, 600))

      await userEvent.click(page.elementLocator(document.querySelector('.toast[data-rank="0"]')!))
      const sheet = page.getByRole("dialog", { name: /\S/ })
      // The row that takes the person's words is a field in its place, named by the row.
      const field = sheet.getByRole("textbox", {
        name: "No, and tell Codex what to do differently",
        exact: true,
      })
      await field.click()

      await expect.element(field).toHaveFocus()
    })

    it("opens its entry alone: once answered, the sheet goes and the tabs stay", async () => {
      await open()
      await expect.element(sidebarPanel("Terminals")).toBeChecked()
      desktopWindow.arrive(demoInboxIds.codexPermission)
      await expect.poll(toastTexts, rings).toHaveLength(1)
      await new Promise((resolve) => setTimeout(resolve, 600))

      await userEvent.click(page.elementLocator(document.querySelector('.toast[data-rank="0"]')!))
      const sheet = page.getByRole("dialog", { name: /\S/ })
      await expect.element(sheet).toBeVisible()
      await expect.element(sidebarPanel("Terminals")).toBeChecked()
      // Another ask comes in while it is open, which a sheet opened from the list goes on to.
      desktopWindow.arrive(demoInboxIds.webhook)
      // The agent's context over the card comes in late, and a click is held back for a moment
      // after it moved the card.
      await new Promise((resolve) => setTimeout(resolve, 600))
      await sheet.getByRole("button", { name: "Yes, proceed", exact: true }).click()

      await expect.element(sheet).not.toBeInTheDocument()
      await expect.element(sidebarPanel("Terminals")).toBeChecked()
    })

    it("shows three of four and counts the rest in a pill, which opens the Inbox", async () => {
      await open()

      desktopWindow.arrive(...asks)

      await expect.poll(toastTexts, rings).toHaveLength(4)
      expect(toasts().filter((each) => !each.hasAttribute("data-beyond"))).toHaveLength(3)
      await expect.element(more()).toHaveTextContent("+1 more")

      // Reached by keyboard: the pointer over the stack spreads it out, and the pill it
      // leaves for another place is not one a jump of the pointer can be sure to meet.
      more().element().focus()
      // Presses are ignored for a moment after a toast lands or moves in the stack.
      await new Promise((resolve) => setTimeout(resolve, 600))
      await expect
        .element(page.getByRole("button", { name: "1 more in the Inbox" }))
        .toBeInTheDocument()
      await userEvent.keyboard("{Enter}")

      await expect.element(sidebarPanel("Inbox")).toBeChecked()
      await expect.poll(toastTexts).toHaveLength(0)
    })

    it("shows one at a time on a phone, as a banner over the top, and counts the rest", async () => {
      await open()
      onTestFinished(() => page.viewport(1440, 900))
      await page.viewport(390, 844)

      desktopWindow.arrive(...asks)

      await expect.poll(toastTexts, rings).toHaveLength(4)
      expect(toasts().filter((each) => !each.hasAttribute("data-beyond"))).toHaveLength(1)
      await expect.element(more()).toHaveTextContent("+3 more")
      const front = document.querySelector<HTMLElement>('.toast[data-rank="0"]')!
      await expect.poll(() => Math.round(front.getBoundingClientRect().top)).toBe(0)
      expect(Math.round(front.getBoundingClientRect().width)).toBe(390)
    })

    it("goes away on a phone at a swipe up, and stays at a short one or a tap opens it", async () => {
      await open()
      onTestFinished(() => page.viewport(1440, 900))
      await page.viewport(390, 844)
      desktopWindow.arrive(demoInboxIds.webhook)
      await expect.poll(toastTexts, rings).toHaveLength(1)
      // A press as it lands is ignored, as one meant for what was under it.
      await new Promise((resolve) => setTimeout(resolve, 600))
      const front = () => document.querySelector<HTMLElement>('.toast[data-state="open"]')!

      // A real finger, so the browser's own touch handling (capture, no scrolling) is in it.
      const touch = (type: "touchStart" | "touchMove" | "touchEnd", y = 0) =>
        cdp().send("Input.dispatchTouchEvent", {
          type,
          touchPoints: type === "touchEnd" ? [] : [{ x: 200, y }],
        })
      const swipe = async (by: number): Promise<void> => {
        const start = front().getBoundingClientRect().bottom - 20
        await touch("touchStart", start)
        for (let step = 1; step <= 6; step += 1) {
          // eslint-disable-next-line no-await-in-loop -- Each move comes a frame after the last.
          await touch("touchMove", start - (by * step) / 6)
          // eslint-disable-next-line no-await-in-loop -- Each move comes a frame after the last.
          await new Promise((resolve) => setTimeout(resolve, 16))
        }
        // It holds still before letting go: no flick.
        await new Promise((resolve) => setTimeout(resolve, 120))
        await touch("touchEnd")
      }

      await swipe(20)
      // Back where it was.
      await expect.poll(() => new DOMMatrix(getComputedStyle(front()).transform).m42).toBe(0)
      expect(toastTexts()).toHaveLength(1)

      await swipe(80)
      await expect.poll(toastTexts).toHaveLength(0)
      // The swipe opened nothing: the entry waits in the Inbox.
      await expect.element(sidebarPanel("Inbox")).not.toBeChecked()
      await sidebarPanel("Inbox").click()
      await expect.element(inboxRow(/Webhook|retry|webhook/i).first()).toBeVisible()
      await sidebarPanel("Terminals").click()

      desktopWindow.arrive(demoInboxIds.login)
      await expect.poll(toastTexts, rings).toHaveLength(1)
      await new Promise((resolve) => setTimeout(resolve, 600))
      const { top } = front().getBoundingClientRect()
      await touch("touchStart", top + 40)
      await touch("touchEnd")
      await expect.element(sidebarPanel("Inbox")).toBeChecked()
    })

    it("takes a toast away when its entry is answered elsewhere", async () => {
      await open()
      desktopWindow.arrive(demoInboxIds.webhook, demoInboxIds.login)
      await expect.poll(toastTexts, rings).toHaveLength(2)

      desktopWindow.withdraw(demoInboxIds.login)

      // After its own grace, as the entry may come back.
      await expect.poll(toastTexts, rings).toHaveLength(1)
      expect(toastTexts()[0]).toMatch(/api-service/)
    })

    it("rings nothing for an update, which needs no one", async () => {
      await open()

      desktopWindow.arrive(demoInboxIds.told)

      await nothingToasts()
      expect(desktopWindow.notices()).toEqual([])
    })

    it("rings nothing for the terminal the person has selected", async () => {
      await open()

      desktopWindow.arrive(demoInboxIds.preview)

      await nothingToasts()
      expect(desktopWindow.notices()).toEqual([])
    })

    it("rings nothing while the Inbox panel is open", async () => {
      await open()
      await sidebarPanel("Inbox").click()
      await expect.element(sidebarPanel("Inbox")).toBeChecked()

      desktopWindow.arrive(demoInboxIds.webhook)

      await nothingToasts()
    })

    it("holds one while Preferences is open, and rings it once closed", async () => {
      await open()
      await page.getByRole("button", { name: "Workspace preferences" }).click()
      await expect.element(preferencesDialog()).toBeVisible()

      desktopWindow.arrive(demoInboxIds.webhook)
      await nothingToasts()
      await userEvent.keyboard("{Escape}")

      await expect.poll(toastTexts, rings).toHaveLength(1)
    })
  })

  context("where the person opens toasts in the Inbox", () => {
    const openInInbox = async (): Promise<void> => {
      localStorage.setItem("novadeck.preferences", JSON.stringify({ toastBeside: false }))
      await open()
    }

    it("opens the entry in the Inbox at a click, in the project they're on", async () => {
      await openInInbox()
      desktopWindow.arrive(demoInboxIds.webhook)
      await expect.poll(toastTexts, rings).toHaveLength(1)
      await new Promise((resolve) => setTimeout(resolve, 600))

      await userEvent.click(page.elementLocator(document.querySelector('.toast[data-rank="0"]')!))

      await expect.element(sidebarPanel("Inbox")).toBeChecked()
      await expect.element(page.getByRole("dialog", { name: /\S/ })).toBeVisible()
      // The project they were on stays in front.
      expect(document.querySelector(webhookTab)).toBeNull()
      await expect.poll(toastTexts).toHaveLength(0)
    })

    it("opens its entry alone: once answered, the sidebar goes back to what it showed", async () => {
      await openInInbox()
      await expect.element(sidebarPanel("Terminals")).toBeChecked()
      desktopWindow.arrive(demoInboxIds.codexPermission)
      await expect.poll(toastTexts, rings).toHaveLength(1)
      await new Promise((resolve) => setTimeout(resolve, 600))

      await userEvent.click(page.elementLocator(document.querySelector('.toast[data-rank="0"]')!))
      const sheet = page.getByRole("dialog", { name: /\S/ })
      await expect.element(sidebarPanel("Inbox")).toBeChecked()
      // Another ask comes in while it is open, which a sheet opened from the list goes on to.
      desktopWindow.arrive(demoInboxIds.webhook)
      // The agent's context over the card comes in late, and a click is held back for a moment
      // after it moved the card.
      await new Promise((resolve) => setTimeout(resolve, 600))
      await sheet.getByRole("button", { name: "Yes, proceed", exact: true }).click()

      await expect.element(sidebarPanel("Terminals")).toBeChecked()
      await expect.element(sheet).not.toBeInTheDocument()
    })
  })

  context("while the app is in the background", () => {
    it("pings through the OS instead, and shows no toast", async () => {
      await open()
      desktopWindow.focus(false)

      desktopWindow.arrive(demoInboxIds.webhook)

      await expect.poll(desktopWindow.notices, rings).toHaveLength(1)
      expect(desktopWindow.notices()[0]).toMatch(/asks you/)
      await nothingToasts()
    })
  })

  context("when the person doesn't want to be notified", () => {
    it("rings no toast, and no OS notice", async () => {
      await open()
      await page.getByRole("button", { name: "Workspace preferences" }).click()
      await preferencesDialog().getByRole("tab", { name: "Notifications" }).click()
      const toggle = preferencesDialog().getByRole("switch", {
        name: "When an agent needs you",
      })
      await toggle.click()
      await expect.element(toggle).toHaveAttribute("aria-checked", "false")
      await userEvent.keyboard("{Escape}")
      await expect.element(preferencesDialog()).not.toBeInTheDocument()

      desktopWindow.arrive(demoInboxIds.webhook)

      await nothingToasts()
      expect(desktopWindow.notices()).toEqual([])
    })
  })
})
