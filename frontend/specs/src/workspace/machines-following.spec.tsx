import { createDemoUpdates } from "@novadeck/demo-debug/desktop/updates"
import type { AgentName, Machine } from "@novadeck/protocol"
import { scriptedRunner } from "@novadeck/runner-adapter/scripted-server"
import { App } from "@novadeck/ui/app/App"
import { pageTheme } from "@novadeck/ui/theme/source"
import { onTestFinished, vi } from "vitest"
import { cleanup, render } from "vitest-browser-react"
import { page } from "vitest/browser"

import { switchProject, workspaceSwitcher } from "../support/sessions"
import {
  layoutSettled,
  nextFrames,
  press,
  sidebarPanel,
  terminalTab,
  typeInto,
} from "../support/workspace"
import { context, describe, expect, it } from "../test"

// The desktop app following another machine (architecture/multi-runner-frontend.md, step 3.5):
// this computer's runner links to vps, whose runner the page reaches beside its own, each over its
// own connection, as the desktop app's main process relays it. vps runs a terminal of each
// harness; the page shows vps's project beside this computer's, its terminals marked as on vps,
// and what the person types reaches vps's runner. With the Experimental `machines` switch off, the
// page reaches only its own runner, as with one.

const laptopId = "0b9d6c43-6d2e-4b8a-9f51-3c2a7e1d5f60"
const vpsId = "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a"
const harnesses: readonly AgentName[] = ["claude", "codex", "agy", "opencode", "pi"]
const preferencesKey = "novadeck.preferences"

const vpsLink: Machine = {
  id: vpsId,
  name: "vps-fra-1",
  word: "vps",
  url: "wss://vps.example.com/api/link",
  state: "connected",
  since: 1,
}

// This computer's runner (project "Laptop work", one terminal) linked to vps's (project "Web", a
// terminal of each harness), the page open over them in an app that follows experimental builds,
// its Machines switch as `machines` says.
const openTwo = async ({
  machines,
  old,
}: {
  readonly machines: boolean
  readonly old?: boolean
}) => {
  localStorage.setItem(preferencesKey, JSON.stringify({ machines }))
  const vps = scriptedRunner({
    terminals: harnesses.length,
    ids: 1_000,
    project: "Web",
    server: { id: vpsId, name: "vps-fra-1" },
    agents: harnesses,
    ...(old && { revision: 57 }),
  })
  const here = scriptedRunner({
    terminals: 1,
    project: "Laptop work",
    server: { id: laptopId, name: "Laptop" },
    machines: [vpsLink],
  })
  // The machines the page asked to reach, by runner id.
  const reached: string[] = []
  const connection = await here.connect(new AbortController().signal, pageTheme, {
    transport: (machine) => {
      reached.push(machine)
      return vps.transport()
    },
    follow: async () => machines,
  })
  const controls = createDemoUpdates(() => {})
  controls.updates?.channel?.set("experimental")
  onTestFinished(async () => {
    await cleanup()
    connection.close()
    localStorage.removeItem(preferencesKey)
  })
  await render(
    <App createBackend={() => ({ ...connection.createBackend(), updates: controls.updates })} />,
  )
  await layoutSettled()
  return { here, vps, reached }
}

// A project's row in the open Switch workspace menu.
const projectRow = (name: string) =>
  page
    .getByRole("dialog", { name: "Switch workspace" })
    .getByRole("button", { name: new RegExp(`^${name} `) })

// The terminals the page marks as running on `word`.
const markedOn = (word: string): number =>
  document.querySelectorAll(`[data-machine="${word}"]`).length

// Desktop input reaches the real adapter and a second runner over the wire.
const desktop = () => {
  let acting = true
  const refused: string[] = []
  const listeners = new Set<(on: boolean) => void>()
  vi.stubGlobal("novadeck", {
    computerActing: () => acting,
    computerRefused: (reason: string) => refused.push(reason),
    onComputerActing: (listener: (on: boolean) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  })
  onTestFinished(() => {
    vi.unstubAllGlobals()
  })
  return {
    refused,
    set: (on: boolean) => {
      acting = on
      listeners.forEach((listen) => listen(on))
    },
  }
}

describe("Following another machine", () => {
  it("keeps a linked approval open through clicks and Enter during computer input", async () => {
    const action = desktop()
    const { here, vps } = await openTwo({ machines: true })
    vps.ask("confirm")
    const dialog = page.getByRole("alertdialog", { name: "Let @moth use vps?" })
    const allow = dialog.getByRole("button", { name: "Allow", exact: true })
    const no = dialog.getByRole("button", { name: "Don't allow" })
    await expect.element(allow).toBeEnabled()
    await nextFrames(5)
    const top = () =>
      [allow.element(), no.element()].map((button) => button.getBoundingClientRect().top)
    const start = top()
    await allow.click()
    const line = dialog.getByRole("alert")
    await expect
      .element(line)
      .toHaveTextContent("An agent is using the computer. Try again in a moment or press Stop.")
    expect(top()).toEqual(start)
    await no.click()
    await press("{Enter}")
    expect(vps.answers()).toEqual([])
    expect(action.refused).toHaveLength(3)
    await dialog.getByRole("button", { name: "Stop", exact: true }).click()
    await expect.poll(() => here.stopped()).toBe(1)
    action.set(false)
    await expect.element(line).not.toBeInTheDocument()
    expect(top()).toEqual(start)
    await allow.click()
    await expect.poll(() => vps.answers()).toMatchObject([{ approved: true }])
    expect(here.answers()).toEqual([])
  })

  it("keeps an unanswered linked request in the Inbox until the person answers", async () => {
    const action = desktop()
    const { vps } = await openTwo({ machines: true })
    vps.ask("ask")
    await sidebarPanel("Inbox").click()
    await page
      .getByRole("list", { name: "Messages from your agents" })
      .getByRole("button", { name: /^(?!(?:Dismiss|Snooze|Unsnooze): ).*Let @moth use vps/ })
      .click()
    const sheet = page.getByRole("dialog").filter({ hasText: "Asks for your OK" })
    const no = sheet.getByRole("button", { name: /Don.t allow/ })
    await no.click()
    const reason = sheet.getByText(/An agent is using the computer/)
    await expect.element(reason).toBeVisible()
    expect(vps.answers()).toEqual([])
    expect(action.refused).toHaveLength(1)
    action.set(false)
    await expect.element(reason).not.toBeInTheDocument()
    await no.click()
    await expect.poll(() => vps.answers()).toMatchObject([{ approved: false }])
  })

  it("refuses marked input on an older linked runner and lets the person type", async () => {
    const action = desktop()
    const { vps } = await openTwo({ machines: true, old: true })
    await switchProject("Web")
    await terminalTab("Agent 1").click()
    await typeInto("Agent 1", "x")
    await expect.poll(() => action.refused.join(" ")).toContain("Update Novadeck")
    expect(vps.typed()).toEqual([])
    action.set(false)
    await typeInto("Agent 1", "y")
    await expect
      .poll(() =>
        vps
          .typed()
          .map(({ data }) => data)
          .join(""),
      )
      .toBe("y")
    expect(vps.typed()[0]?.by).toBeUndefined()
  })

  it("marks typing on this computer and each linked harness at the event", async () => {
    desktop()
    const { here, vps } = await openTwo({ machines: true })
    await terminalTab("Agent 1").click()
    await typeInto("Agent 1", "x")
    await expect.poll(() => here.typed()[0]?.by).toBe("agent")
    await switchProject("Web")
    /* eslint-disable no-await-in-loop -- One terminal at a time has focus. */
    for (const [index] of harnesses.entries()) {
      const name = `Agent ${index + 1}`
      await terminalTab(name).click()
      await typeInto(name, "x")
      await expect
        .poll(() => vps.typed().find((item) => item.terminalId === vps.terminalIds[index])?.by)
        .toBe("agent")
    }
    /* eslint-enable no-await-in-loop */
  })

  context("with the Machines switch on", () => {
    it("lists vps's project beside this computer's", async () => {
      const { reached } = await openTwo({ machines: true })
      expect(reached).toContain(vpsId)
      await workspaceSwitcher().click()
      await expect.element(projectRow("Laptop work")).toBeInTheDocument()
      await expect.element(projectRow("Web")).toBeInTheDocument()
    })

    it("shows each harness's terminal there, marked as on vps", async () => {
      await openTwo({ machines: true })
      await switchProject("Web")
      for (const [index] of harnesses.entries())
        // eslint-disable-next-line no-await-in-loop -- One tab at a time, each in its turn.
        await expect.element(terminalTab(`Agent ${index + 1}`)).toBeInTheDocument()
      await expect.poll(() => markedOn("vps")).toBeGreaterThanOrEqual(harnesses.length)
    })

    it("types into each harness's terminal on vps's runner, not this computer's", async () => {
      const { here, vps } = await openTwo({ machines: true })
      await switchProject("Web")
      // One terminal at a time: typing goes to the one with the keyboard.
      /* eslint-disable no-await-in-loop */
      for (const [index, harness] of harnesses.entries()) {
        const name = `Agent ${index + 1}`
        await terminalTab(name).click()
        await typeInto(name, `hi ${harness}`)
        await expect
          .poll(() =>
            vps
              .typed()
              .filter(({ terminalId }) => terminalId === vps.terminalIds[index])
              .map(({ data }) => data)
              .join(""),
          )
          .toContain(`hi ${harness}`)
      }
      /* eslint-enable no-await-in-loop */
      expect(here.typed()).toEqual([])
    })
  })

  context("with the Machines switch off", () => {
    it("reaches no other machine and shows this computer's alone, as with one runner", async () => {
      const { reached } = await openTwo({ machines: false })
      await nextFrames(10)
      expect(reached).toEqual([])
      await workspaceSwitcher().click()
      await expect.element(projectRow("Laptop work")).toBeInTheDocument()
      expect(projectRow("Web").query()).toBeNull()
      expect(markedOn("vps")).toBe(0)
      expect(document.querySelector("[data-machine]")).toBeNull()
    })
  })
})
