import { onTestFinished } from "vitest"
import { page, userEvent } from "vitest/browser"

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

import { closeConfirmation, confirmClose, tabAction } from "../support/terminals"
import {
  openWorkspace,
  sidebarPanel,
  terminal,
  terminalTab,
  terminalTabNames,
} from "../support/workspace"
import { context, describe, expect, it } from "../test"

// The agents demo keeps closed terminals: the storefront's rows, one for each state, and what
// the person closes here. Restoring takes the row away a moment after, as the runner confirms.
const agents = "/?demo=agents"

const closed = () => page.getByRole("list", { name: "Closed terminals" })
const find = () => page.getByRole("searchbox", { name: "Find a closed terminal" })
// A row's select button, by its title and how it stands.
const row = (label: string) =>
  closed().getByRole("button", { name: `Select ${label}`, exact: true })
// Restores a row from its Restore button, which comes in under the pointer.
const restore = async (title: string) => {
  await row(title).hover()
  await closed()
    .getByRole("button", { name: `Restore ${title}` })
    .click()
}
const openHistory = async () => {
  await openWorkspace(agents)
  await sidebarPanel("History").click()
  await expect.element(closed()).toBeVisible()
}

describe("The History panel", () => {
  context("where the backend keeps closed terminals", () => {
    it("has the rail's last toggle, and lists the project's rows with a count", async () => {
      await openHistory()
      const toggles = page
        .getByRole("radiogroup", { name: "Sidebar actions" })
        .getByRole("radio")
        .elements()
        .map((each) => each.getAttribute("aria-label"))
      expect(toggles.at(-1)).toBe("History")
      await expect.element(row("Coupon codes")).toBeVisible()
      await expect.element(page.getByRole("heading", { name: /^History 15$/ })).toBeVisible()
    })

    it("names a plain terminal's folder after its title, where a tab names its program", async () => {
      await openHistory()
      await expect.poll(() => row("pnpm dev").element().textContent).toMatch(/^pnpm devweb/)
    })

    it("shows a row's summary under its title, without the handle it had", async () => {
      await openHistory()
      const coupon = row("Coupon codes")
      await expect
        .poll(() => coupon.element().textContent)
        .toMatch(/^Coupon codes.*Coupon codes in the cart and at checkout$/)
      expect(coupon.element().textContent).not.toMatch(/@wren/)
      expect(coupon.element().querySelector("mark")).toBeNull()
    })
  })

  context("when searching", () => {
    it("keeps a phone's panel on Escape in the search, which clears it", async () => {
      await openHistory()
      onTestFinished(() => page.viewport(1440, 900))
      await page.viewport(390, 800)
      await expect.element(closed()).toBeVisible()
      await find().fill("tax")
      await userEvent.keyboard("{Escape}")
      await expect.element(find()).toHaveValue("")
      await expect.element(closed()).toBeVisible()
    })

    it("finds a row by its title, with the matches over the total as the count", async () => {
      await openHistory()
      await find().fill("tax")
      await expect.element(row("Tax rounding")).toBeVisible()
      await expect.element(row("Coupon codes")).not.toBeInTheDocument()
      await expect.element(page.getByRole("heading", { name: /^History 1\/15$/ })).toBeVisible()
    })

    it("finds a row by its handle, typed with its @", async () => {
      await openHistory()
      await find().fill("@pike")
      await expect.element(row("Tax rounding")).toBeVisible()
    })

    it("lights a search's match in the summary", async () => {
      await openHistory()
      await find().fill("webhook")
      const payment = row("Payment retries")
      await expect.poll(() => payment.element().textContent).toMatch(/Stripe webhook retries/)
      expect(payment.element().querySelector("mark")?.textContent).toBe("webhook")
    })

    it("says what it looked for when nothing matches", async () => {
      await openHistory()
      await find().fill("vat invoices")
      await expect
        .element(page.getByText("No closed terminal matches “vat invoices”."))
        .toBeVisible()
    })

    it("has no search box in a project with nothing closed", async () => {
      await openWorkspace(agents)
      await sidebarPanel("History").click()
      await page.getByRole("button", { name: "Switch workspace", exact: true }).click()
      await page
        .getByRole("dialog", { name: "Switch workspace" })
        .getByRole("button", { name: /^docs-site / })
        .click()
      await expect
        .element(page.getByText("Terminals you close appear here, so you can bring them back."))
        .toBeVisible()
      await expect.element(find()).not.toBeInTheDocument()
    })
  })

  context("when a row is clicked", () => {
    it("selects it and does nothing more, its Restore in sight", async () => {
      await openHistory()
      await row("Coupon codes").click()
      const item = row("Coupon codes").element().closest(".history-row")!
      await expect.poll(() => item.getAttribute("data-selected")).toBe("true")
      await expect.element(row("Coupon codes")).toHaveAttribute("aria-current", "true")
      // No terminal came of it: the row is still listed, and so is every other.
      await expect.element(page.getByRole("heading", { name: /^History 15$/ })).toBeVisible()
      expect(document.body.textContent).toMatch(/6 terminals/)
      // Its Restore stays out while the pointer is elsewhere, as it is selected.
      await page.getByRole("heading", { name: /^History/ }).hover()
      const action = item.querySelector(".history-row-action")!
      await expect.poll(() => getComputedStyle(action).transform).toBe("none")
      await expect.poll(() => getComputedStyle(action).opacity).toBe("1")
    })

    it("moves the selection to the next row clicked", async () => {
      await openHistory()
      await row("Coupon codes").click()
      await row("Tax rounding").click()
      await expect.element(row("Tax rounding")).toHaveAttribute("aria-current", "true")
      await expect.element(row("Coupon codes")).not.toHaveAttribute("aria-current")
    })
  })

  context("when a row can't be restored", () => {
    it("says why without a tooltip, to assistive technology, and offers no restore", async () => {
      await openHistory()
      const gone = row("Product filters, unavailable")
      await expect
        .element(gone)
        .toHaveAccessibleDescription(/Claude Code no longer has this conversation/)
      await expect
        .element(row("Image CDN, unavailable"))
        .toHaveAccessibleDescription(/folder it ran in is gone/)
      await expect
        .element(closed().getByRole("button", { name: "Restore Product filters" }))
        .not.toBeInTheDocument()
      // A click selects it, as any row, and restores nothing.
      await gone.click()
      await expect.element(gone).toHaveAttribute("aria-current", "true")
      await expect.element(page.getByRole("heading", { name: /^History 15$/ })).toBeVisible()
    })

    it("offers to connect a disconnected agent, reachable by keyboard, in Preferences", async () => {
      await openHistory()
      const disconnected = row("Release notes, not connected")
      await expect
        .element(disconnected)
        .toHaveAccessibleDescription(/Connect Codex to restore this/)
      const plug = page.getByRole("button", { name: "Connect Codex in Preferences" })
      plug.element().focus()
      await expect.element(plug).toHaveFocus()
      await userEvent.keyboard("{Enter}")
      await expect.element(page.getByRole("dialog", { name: /Preferences/ })).toBeVisible()
      // At that agent's own switch, in the Agents section.
      await expect.element(page.getByRole("switch", { name: "Codex" })).toHaveFocus()
    })

    it("says an agent that isn't installed can't be connected, and offers nothing", async () => {
      await openHistory()
      await expect
        .element(row("Receipt emails, not connected"))
        .toHaveAccessibleDescription(/Antigravity isn't installed/)
      await expect
        .element(page.getByRole("button", { name: /Connect Antigravity/ }))
        .not.toBeInTheDocument()
    })

    it("goes to the terminal that holds an open conversation, from its Show", async () => {
      await openWorkspace(agents)
      await sidebarPanel("History").click()
      await row("Shipping rates, open as @fox").hover()
      await closed().getByRole("button", { name: "Show Shipping rates in @fox" }).click()
      // @fox is the second terminal, "Dev server".
      await expect.element(terminal("Dev server")).toBeVisible()
    })
  })

  context("from a row's menu", () => {
    it("restores it, as its Restore does", async () => {
      await openHistory()
      await userEvent.click(row("Coupon codes"), { button: "right" })
      await page.getByRole("menuitem", { name: "Restore" }).click()
      await expect.element(terminal("Coupon codes")).toBeVisible()
    })

    it("offers a disconnected agent's connection, and no restore", async () => {
      await openHistory()
      await userEvent.click(row("Release notes, not connected"), { button: "right" })
      await expect
        .element(page.getByRole("menuitem", { name: "Restore" }))
        .toHaveAttribute("aria-disabled", "true")
      await page.getByRole("menuitem", { name: "Connect Codex…" }).click()
      await expect.element(page.getByRole("dialog", { name: /Preferences/ })).toBeVisible()
    })
  })

  context("when restoring", () => {
    it("adds a new terminal beside the session's, selected, and the row leaves once restored", async () => {
      await openHistory()
      await restore("Coupon codes")
      await expect.element(terminal("Coupon codes")).toBeVisible()
      // The sidebar stays on History, and the row shows it is restoring, inert, until it goes.
      await expect.element(sidebarPanel("History")).toBeChecked()
      await expect.element(row("Coupon codes")).not.toBeInTheDocument()
      await expect.element(page.getByRole("heading", { name: /^History 14$/ })).toBeVisible()
    })

    it("lists the restored terminal at the top of the Terminals list", async () => {
      await openHistory()
      await restore("Coupon codes")
      await expect.element(terminal("Coupon codes")).toBeVisible()
      await sidebarPanel("Terminals").click()
      await expect.poll(() => terminalTabNames()[0]).toBe("Coupon codes")
    })
  })

  context("when Restore is clicked twice at once", () => {
    it("restores it once", async () => {
      await openHistory()
      const button = closed()
        .getByRole("button", { name: "Restore Coupon codes" })
        .element() as HTMLElement
      button.click()
      button.click()
      await expect.element(terminal("Coupon codes")).toBeVisible()
      await expect.element(page.getByRole("heading", { name: /^History 14$/ })).toBeVisible()
      // However long the runner takes, one terminal was made from the row.
      await sleep(300)
      // The footer counts six terminals and the one restored, not two.
      await expect.poll(() => document.body.textContent).toMatch(/7 terminals/)
      expect(document.body.textContent).not.toMatch(/8 terminals/)
    })
  })

  context("when closing a terminal", () => {
    it("asks for a program that runs, and keeps what is closed in History", async () => {
      await openWorkspace(agents)
      await tabAction("Close Dev server").click()
      await expect.element(closeConfirmation()).toBeVisible()
      await confirmClose()
      await expect.element(terminalTab("Dev server")).not.toBeInTheDocument()
      await sidebarPanel("History").click()
      await expect.element(row("Dev server")).toBeVisible()
    })

    it("flares a dot on the History toggle for a moment, and names what landed", async () => {
      await openWorkspace(agents)
      const toggle = page.getByRole("radio", { name: "History" })
      await tabAction("Close Dev server").click()
      await confirmClose()
      await expect.poll(() => toggle.element().querySelector(".flare-dot")).not.toBeNull()
      await expect
        .element(
          page.getByRole("status").filter({ hasText: "Dev server closed. It’s in History." }),
        )
        .toBeInTheDocument()
      // The dot leaves once its flare has played; nothing stays until History is seen.
      await expect
        .poll(() => toggle.element().querySelector(".flare-dot"), { timeout: 4_000 })
        .toBeNull()
    })

    it("says on its × where a closed terminal goes", async () => {
      await openWorkspace(agents)
      await tabAction("Close Dev server").hover()
      await expect.element(page.getByText("Close · stays in History")).toBeVisible()
    })

    it("asks for an agent mid-turn, in words about its turn", async () => {
      await openWorkspace(agents)
      await tabAction("Close Checkout implementation").click()
      await expect
        .poll(() => closeConfirmation().element().textContent)
        .toMatch(/Closing this terminal stops its turn/)
    })
  })
})
