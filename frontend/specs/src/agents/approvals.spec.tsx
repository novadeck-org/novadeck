import { page } from "vitest/browser"

import { approvals } from "../support/backend"
import {
  commandInput,
  expectStaysAbsent,
  openWorkspace,
  press,
  sidebarPanel,
  terminalTab,
} from "../support/workspace"
import { describe, expect, it } from "../test"

// What an agent asks the person to allow: closing a terminal, leading one, or running a
// command. It waits in the Inbox first, answered from its sheet when the person chooses; once
// the agent asks again, as after the person told it yes in its terminal, a modal over the
// workspace asks. The spec's backend (`&approvals=on`) takes the asks the spec makes for an
// agent, and keeps the person's answers.

// @moth's "Checkout implementation" asks about @crow's "Checkout review", and the other way.
const moth = "storefront-initial-01"
const crow = "storefront-initial-04"

const open = (): Promise<void> => openWorkspace("/?approvals=on")
const asking = (name: RegExp) => page.getByRole("alertdialog", { name })
const closing = () => asking(/^Close @crow’s terminal\?$/)
const leading = () => asking(/^Let @crow lead @moth\?$/)
// An ask the agent made again, which the dialog asks at once.
const dialog = { stage: "confirm", at: 0 } as const
// The Inbox's rows, and the sheet a row opens.
// A row's own button: not the buttons beside it that name it too (Dismiss, Snooze).
const inboxRow = (words: RegExp) =>
  page.getByRole("list", { name: "Messages from your agents" }).getByRole("button", {
    name: new RegExp(`^(?!(?:Dismiss|Snooze|Unsnooze): ).*(?:${words.source})`),
  })
const inboxSheet = () => page.getByRole("dialog").filter({ hasText: "Asks for your OK" })

describe("An agent's ask for the person's approval", () => {
  it("names the agent, its reason and the scope of computer access before allowing it", async () => {
    await open()
    const why = "I want to try the checkout form."
    approvals.ask({
      requestId: "computer",
      from: moth,
      terminalId: moth,
      action: { type: "computer" },
      why,
      ...dialog,
    })
    const question = asking(/^Let @moth use your computer/)
    await expect.element(question.getByText("Checkout implementation")).toBeVisible()
    await expect.element(question.getByText(why)).toBeVisible()
    const warning = /Screenshots of the whole screen go to the agent’s model provider/
    await expect.element(question).toHaveAccessibleDescription(warning)
    await expect.element(question.getByText(warning)).toBeVisible()
    await expect.element(question.getByText(/Private messages and notifications/)).toBeVisible()
    await expect.element(question.getByText(/mouse and keyboard in any app/)).toBeVisible()
    await expect
      .element(question.getByText(/Your OK lasts until the agent’s session ends/))
      .toBeVisible()
    await expect.element(question.getByRole("button", { name: "Don't allow" })).toHaveFocus()
    const allow = question.getByRole("button", { name: "Allow access", exact: true })
    await expect.element(allow).toBeEnabled()
    await allow.click()
    expect(approvals.answers()).toEqual([{ requestId: "computer", approved: true }])
    await sidebarPanel("Inbox").click()
    await inboxRow(/Let @moth use your computer/).click()
    await expect.element(inboxSheet().getByText(why)).toBeVisible()
    await expect.element(inboxSheet().getByText(warning)).toBeVisible()
  })

  it("names the linked computer and says where Stop is in the dialog and Inbox", async () => {
    await open()
    approvals.ask({
      requestId: "linked",
      from: moth,
      terminalId: moth,
      action: { type: "computer", machine: "studio" },
      ...dialog,
    })
    const question = asking(/^Let @moth use studio\?$/)
    await expect.element(question.getByText(/Stop on studio/)).toBeVisible()
    await question.getByRole("button", { name: "Allow access", exact: true }).click()
    expect(approvals.answers()).toEqual([{ requestId: "linked", approved: true }])
    await sidebarPanel("Inbox").click()
    await inboxRow(/Let @moth use studio/).click()
    await expect.element(inboxSheet().getByText("Let @moth use studio?")).toBeVisible()
    await expect.element(inboxSheet().getByText(/Stop on studio/)).toBeVisible()
    expect(
      inboxSheet()
        .getByText(/your computer/)
        .query(),
    ).toBeNull()
  })

  it("says when no reason was given, in both the dialog and Inbox", async () => {
    await open()
    approvals.ask({
      requestId: "computer",
      from: moth,
      terminalId: moth,
      action: { type: "computer" },
      ...dialog,
    })
    const question = asking(/^Let @moth use your computer/)
    await expect.element(question.getByText("It didn't say why.")).toBeVisible()
    await question.getByRole("button", { name: "Don't allow" }).click()
    expect(approvals.answers()).toEqual([{ requestId: "computer", approved: false }])
    await sidebarPanel("Inbox").click()
    await inboxRow(/Let @moth use your computer/).click()
    await expect.element(inboxSheet().getByText("It didn't say why.")).toBeVisible()
  })

  it("waits in the Inbox with the agent's reason, and is answered from its sheet", async () => {
    await open()
    approvals.ask({
      requestId: "close-1",
      from: moth,
      terminalId: crow,
      action: { type: "close" },
      stage: "ask",
      why: "Its review is done and reported.",
      at: Date.now(),
    })

    await expectStaysAbsent(page.getByRole("alertdialog"))
    await sidebarPanel("Inbox").click()
    await inboxRow(/Let @moth close @crow\?/).click()
    await expect.element(inboxSheet().getByText("Its review is done and reported.")).toBeVisible()
    // Letting it is hard to take back: the first press arms it, and answers nothing.
    const yes = inboxSheet().getByRole("button", { name: /Close terminal/ })
    // The sheet holds a press back while its card still moves, as the agent's context comes in:
    // pressed again until it took.
    await expect
      .poll(
        async () => {
          if (yes.query()?.getAttribute("data-armed") !== "true") await yes.click()
          return yes.query()?.getAttribute("data-armed")
        },
        { interval: 500, timeout: 15_000 },
      )
      .toBe("true")
    expect(approvals.answers()).toEqual([])
    // The second press sends.
    await expect
      .poll(
        async () => {
          if (approvals.answers().length === 0 && yes.query()) await yes.click()
          return approvals.answers()
        },
        { interval: 500, timeout: 15_000 },
      )
      .toEqual([{ requestId: "close-1", approved: true }])
    await expectStaysAbsent(page.getByRole("alertdialog"))
  })

  it("lets a command run from the sheet once it shows there whole", async () => {
    await open()
    approvals.ask({
      requestId: "run-1",
      from: moth,
      terminalId: moth,
      action: { type: "run", command: "pnpm build", cwd: "/work/storefront" },
      stage: "ask",
      why: "The migration needs a fresh build.",
      at: Date.now(),
    })
    await sidebarPanel("Inbox").click()
    await inboxRow(/Run this in a new terminal\?/).click()
    const yes = inboxSheet().getByRole("button", { name: /Run command/ })
    await expect.element(inboxSheet().getByText("pnpm build")).toBeVisible()
    // Read to its end where it shows whole: the row says who is told, not what to read first.
    await expect.poll(() => yes.query()?.textContent).toMatch(/@moth is told\./)
    await expect
      .poll(
        async () => {
          if (approvals.answers().length === 0 && yes.query()) await yes.click()
          return approvals.answers()
        },
        { interval: 500, timeout: 15_000 },
      )
      .toEqual([{ requestId: "run-1", approved: true }])
  })

  it("requires the end of each queued command to be in view before allowing it", async () => {
    await open()
    const lines = "echo hello\n".repeat(80)
    for (const requestId of ["first", "second"]) {
      approvals.ask({
        requestId,
        from: moth,
        terminalId: moth,
        action: {
          type: "run",
          command: lines + requestId,
          cwd: "/work/storefront",
        },
        ...dialog,
      })
    }
    const question = asking(/^Run this command in a new terminal/)
    const run = question.getByRole("button", { name: "Run command" })
    const command = question.getByLabelText("The command")
    await expect.element(question).toHaveAccessibleDescription(/Requested by @moth\./)
    await expect.element(command).toBeVisible()
    await expect.element(question.getByText(/Scroll to the end/)).toBeVisible()
    await expect.element(run).toBeDisabled()
    command.element().scrollTop = command.element().scrollHeight
    await expect.element(run).toBeEnabled()
    await run.click()
    await expect.poll(() => command.query()?.textContent).toBe(lines + "second")
    await expect.element(question.getByText(/Scroll to the end/)).toBeVisible()
    expect(command.element().scrollTop).toBe(0)
    await expect.element(run).toBeDisabled()
    await press("{Escape}")
    expect(approvals.answers()).toEqual([
      { requestId: "first", approved: true },
      { requestId: "second", approved: false },
    ])
  })

  it("asks in the dialog once the agent asks again, which resolves its Inbox entry", async () => {
    await open()
    approvals.ask({
      requestId: "close-1",
      from: moth,
      terminalId: crow,
      action: { type: "close" },
      stage: "ask",
      at: Date.now(),
    })
    await sidebarPanel("Inbox").click()
    await expect.element(inboxRow(/Let @moth close @crow\?/)).toBeVisible()
    // The click is over once the keyboard is back in the terminal, a frame later. A dialog that
    // comes before then gives focus back to the Inbox's toggle, whose tooltip covers the row.
    await expect.element(commandInput("Checkout implementation")).toHaveFocus()

    approvals.raise("close-1")
    await expect.element(closing()).toBeVisible()
    await press("{Escape}")

    expect(approvals.answers()).toEqual([{ requestId: "close-1", approved: false }])
    await inboxRow(/Let @moth close @crow\?/).click()
    await expect.element(inboxSheet().getByText(/You declined/)).toBeVisible()
  })

  it("asks with declining focused, and declines on Escape", async () => {
    await open()
    approvals.ask({
      requestId: "close-1",
      from: moth,
      terminalId: crow,
      action: { type: "close" },
      ...dialog,
    })

    await expect.element(closing()).toBeVisible()
    await expect
      .element(closing())
      .toHaveAccessibleDescription(/Requested by @moth\..*Closing this terminal/)
    await expect.element(closing().getByRole("button", { name: "Keep open" })).toHaveFocus()
    await press("{Escape}")

    await expect.element(closing()).not.toBeInTheDocument()
    expect(approvals.answers()).toEqual([{ requestId: "close-1", approved: false }])
  })

  it("holds yes back a moment, then asks the next one waiting on its own", async () => {
    await open()
    approvals.ask({
      requestId: "close-1",
      from: moth,
      terminalId: crow,
      action: { type: "close" },
      ...dialog,
    })
    approvals.ask({
      requestId: "lead-1",
      from: crow,
      terminalId: moth,
      action: { type: "lead", brief: "Review the checkout." },
      ...dialog,
    })

    const yes = closing().getByRole("button", { name: "Close terminal" })
    await expect.element(yes).toBeVisible()
    // Keys typed ahead can't take it: yes is held back as the ask shows.
    await expect.element(yes).toBeDisabled()
    await expect.element(yes).toBeEnabled()
    await yes.click()

    await expect.element(leading()).toBeVisible()
    expect(approvals.answers()).toEqual([{ requestId: "close-1", approved: true }])
    await expect.element(leading().getByText("Review the checkout.")).toBeVisible()
    await expect.element(leading().getByRole("button", { name: "Decline" })).toHaveFocus()
    // Its own Escape: the first ask's answer doesn't carry over to it.
    await press("{Escape}")

    await expectStaysAbsent(page.getByRole("alertdialog"))
    expect(approvals.answers()).toEqual([
      { requestId: "close-1", approved: true },
      { requestId: "lead-1", approved: false },
    ])
  })

  // A newer Novadeck's agent asks for an action this build doesn't know: it can't be answered
  // here, so nothing is; it waits on, and shows again at the terminal that asked.
  it("puts an ask it can't answer aside unanswered, and brings it back at the asking terminal", async () => {
    await open()
    approvals.ask({
      requestId: "newer-1",
      from: moth,
      terminalId: crow,
      action: { type: "newer" },
      ...dialog,
    })
    const newer = asking(/^This version of Novadeck can't show @moth’s request$/)

    await expect.element(newer).toBeVisible()
    await expect.element(newer.getByRole("button", { name: "Not now" })).toHaveFocus()
    await expect
      .element(newer.getByRole("button", { name: "Close terminal" }))
      .not.toBeInTheDocument()
    await newer.getByRole("button", { name: "Not now" }).click()

    await expectStaysAbsent(page.getByRole("alertdialog"))
    expect(approvals.answers()).toEqual([])
    await terminalTab("Checkout review").click()
    await expectStaysAbsent(page.getByRole("alertdialog"))
    await terminalTab("Checkout implementation").click()
    await expect.element(newer).toBeVisible()
    expect(approvals.answers()).toEqual([])
  })
})
