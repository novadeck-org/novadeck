import { beforeEach } from "vitest"
import { page, userEvent, type Locator } from "vitest/browser"

import { workspaceSwitcher } from "../support/sessions"
import { openWorkspace, sidebarPanel, terminalTab } from "../support/workspace"
import { describe, expect, it } from "../test"

// These demos read their agents' conversations with the chat view off, so the footer would offer
// Agent Chat, in a live region and a card these specs don't look at: answered.
beforeEach(() => localStorage.setItem("novadeck.agent-chat-offer-answered", "true"))

const sheet = (title: string): Locator => page.getByRole("dialog", { name: title })

// A tab's mark that opens its Inbox entry: its need mark, or its done glyph.
const mark = (tab: string, kind: "need" | "done"): Element => {
  const row = terminalTab(tab).element().closest(".terminal-tab")!
  const found = row.querySelector(`.inbox-mark.${kind === "need" ? "need-mark" : "phase-glyph"}`)
  if (!found) throw new Error(`${tab} has no ${kind} mark that opens its entry`)
  return found
}

const pressMark = async (tab: string, kind: "need" | "done"): Promise<void> => {
  await expect.poll(() => mark(tab, kind), { timeout: 10_000 }).toBeTruthy()
  await userEvent.click(mark(tab, kind))
}

describe("A terminal tab's marks", () => {
  it("open the entry behind a `!` beside the tab, the Terminals panel staying, and close on a second press", async () => {
    // The demo's Codex in Checkout review waits for permission to run a command.
    await openWorkspace("/?demo=agents")
    await terminalTab("Tests").click()
    await pressMark("Checkout review", "need")

    await expect.element(sheet("Checkout review")).toBeVisible()
    await expect.element(sheet("Checkout review")).toMatchTextContent("pnpm test --filter checkout")
    await expect.element(sidebarPanel("Terminals")).toBeChecked()
    // The press is the mark's: the tab it is on isn't selected for it.
    await expect.element(terminalTab("Tests")).toHaveAttribute("aria-current", "true")

    await pressMark("Checkout review", "need")
    await expect.element(sheet("Checkout review")).not.toBeInTheDocument()
  })

  it("close on Esc, and as the sidebar shows another panel", async () => {
    await openWorkspace("/?demo=agents")
    await pressMark("Checkout review", "need")
    await expect.element(sheet("Checkout review")).toBeVisible()
    await userEvent.keyboard("{Escape}")
    await expect.element(sheet("Checkout review")).not.toBeInTheDocument()

    await pressMark("Checkout review", "need")
    await expect.element(sheet("Checkout review")).toBeVisible()
    await sidebarPanel("Files").click()
    await expect.element(sheet("Checkout review")).not.toBeInTheDocument()
  })

  it("open a failed turn from its done mark", async () => {
    // The demo's agent in infra stops on an error a moment after the demo opens.
    await openWorkspace("/?demo=agents")
    await workspaceSwitcher().click()
    const infra = page
      .getByRole("dialog", { name: "Switch workspace" })
      .getByRole("button", { name: /^infra / })
    await expect
      .element(infra, { timeout: 10_000 })
      .toHaveAttribute("aria-description", "Stopped with an error")
    await infra.click()
    await pressMark("Checkout implementation", "done")

    await expect.element(sheet("Checkout implementation")).toBeVisible()
    await expect
      .element(sheet("Checkout implementation"))
      .toMatchTextContent(/ended its turn on an error/i)
  })
})
