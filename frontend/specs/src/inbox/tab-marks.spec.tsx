import { beforeEach } from "vitest"
import { page, userEvent, type Locator } from "vitest/browser"

import { workspaceSwitcher } from "../support/sessions"
import { openWorkspace, sidebarPanel, terminalTab } from "../support/workspace"
import { describe, expect, it } from "../test"

// These demos read their agents' conversations with the chat view off, so the footer would offer
// Agent Chat, in a live region and a card these specs don't look at: answered.
beforeEach(() => localStorage.setItem("novadeck.agent-chat-offer-answered", "true"))

const sheet = (title: string): Locator => page.getByRole("dialog", { name: title })

type Kind = "unblock" | "ask" | "snoozed" | "done" | "failed"

const shapes: Record<Kind, string> = {
  unblock: ".need-mark[data-need='unblock']",
  ask: ".need-mark[data-need='ask']",
  snoozed: ".need-mark[data-need='snoozed']",
  done: ".phase-glyph:not([data-failed])",
  failed: ".phase-glyph[data-failed]",
}

// A tab's mark that opens its Inbox entry: its `!` or `?`, its bell-off, its check or its cross.
const mark = (tab: string, kind: Kind): Element => {
  const row = terminalTab(tab).element().closest(".terminal-tab")!
  const found = row.querySelector(`.inbox-mark${shapes[kind]}`)
  if (!found) throw new Error(`${tab} has no ${kind} mark that opens its entry`)
  return found
}

// Turns the workspace to one of the agents demo's other projects, once it says `status`.
const switchTo = async (project: string, status: string): Promise<void> => {
  await workspaceSwitcher().click()
  const row = page
    .getByRole("dialog", { name: "Switch workspace" })
    .getByRole("button", { name: new RegExp(`^${project} `) })
  await expect.element(row, { timeout: 10_000 }).toHaveAttribute("aria-description", status)
  await row.click()
}

const pressMark = async (tab: string, kind: Kind): Promise<void> => {
  await expect.poll(() => mark(tab, kind), { timeout: 10_000 }).toBeTruthy()
  await userEvent.click(mark(tab, kind))
}

describe("A terminal tab's marks", () => {
  it("open the entry behind a `!` beside the tab, the Terminals panel staying, and close on a second press", async () => {
    // The demo's Codex in Checkout review waits for permission to run a command.
    await openWorkspace("/?demo=agents")
    await terminalTab("Tests").click()
    await pressMark("Checkout review", "unblock")

    await expect.element(sheet("Checkout review")).toBeVisible()
    await expect.element(sheet("Checkout review")).toMatchTextContent("pnpm test --filter checkout")
    await expect.element(sidebarPanel("Terminals")).toBeChecked()
    // The press is the mark's: the tab it is on isn't selected for it.
    await expect.element(terminalTab("Tests")).toHaveAttribute("aria-current", "true")

    await pressMark("Checkout review", "unblock")
    await expect.element(sheet("Checkout review")).not.toBeInTheDocument()
  })

  it("close on Esc, and as the sidebar shows another panel", async () => {
    await openWorkspace("/?demo=agents")
    await pressMark("Checkout review", "unblock")
    await expect.element(sheet("Checkout review")).toBeVisible()
    await userEvent.keyboard("{Escape}")
    await expect.element(sheet("Checkout review")).not.toBeInTheDocument()

    await pressMark("Checkout review", "unblock")
    await expect.element(sheet("Checkout review")).toBeVisible()
    await sidebarPanel("Files").click()
    await expect.element(sheet("Checkout review")).not.toBeInTheDocument()
  })

  it("close once its entry is snoozed from the sheet, and the bell-off opens it again", async () => {
    await openWorkspace("/?demo=agents")
    await pressMark("Checkout review", "unblock")
    await sheet("Checkout review").getByRole("button", { name: "Snooze" }).click()

    // A one-off: it goes on to no other entry, and the sidebar stays on the terminals.
    await expect.element(sheet("Checkout review")).not.toBeInTheDocument()
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument()
    await expect.element(sidebarPanel("Terminals")).toBeChecked()

    await pressMark("Checkout review", "snoozed")
    await expect.element(sheet("Checkout review")).toBeVisible()
    await expect
      .element(sheet("Checkout review").getByRole("button", { name: "Unsnooze" }))
      .toBeVisible()
  })

  it("open a question from its `?`", async () => {
    // The demo's agent in docs-site asks a question.
    await openWorkspace("/?demo=agents")
    await switchTo("docs-site", "Asks a question")
    const asking = (): string | undefined =>
      document.querySelector(".terminal-tab[data-terminal-need='ask']")?.querySelector("strong")
        ?.textContent ?? undefined
    await expect.poll(asking, { timeout: 10_000 }).toBeTruthy()
    const name = asking()!
    await pressMark(name, "ask")

    await expect.element(sheet(name)).toBeVisible()
    await expect.element(sidebarPanel("Terminals")).toBeChecked()
  })

  it("open a done report from its check", async () => {
    // The demo's agent in design-system finishes with a done report a moment after it opens.
    await openWorkspace("/?demo=agents")
    await switchTo("design-system", "Done · reported")
    const done = (): string | undefined =>
      document
        .querySelector(".terminal-tab[data-terminal-phase='done']:not([data-terminal-failed])")
        ?.querySelector("strong")?.textContent ?? undefined
    await expect.poll(done, { timeout: 10_000 }).toBeTruthy()
    const name = done()!
    await pressMark(name, "done")

    await expect.element(sheet(name)).toBeVisible()
    await expect.element(sheet(name)).toMatchTextContent(/Has an update/)
  })

  it("open a failed turn from its cross", async () => {
    // The demo's agent in infra stops on an error a moment after the demo opens.
    await openWorkspace("/?demo=agents")
    await switchTo("infra", "Stopped with an error")
    await pressMark("Checkout implementation", "failed")

    await expect.element(sheet("Checkout implementation")).toBeVisible()
    await expect
      .element(sheet("Checkout implementation"))
      .toMatchTextContent(/ended its turn on an error/i)
  })
})
