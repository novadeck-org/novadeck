import type { AgentConnection } from "@novadeck/core/port"
import { createStore } from "@novadeck/core/store"
import { nextFrame, render, type Rendered } from "@novadeck/test-kit/render"
import { act, createElement, type ComponentProps } from "react"
import { afterEach, vi } from "vitest"

import { describe, eventually, expect, it } from "../test"
import { Preferences } from "./Preferences"
import { readPreferences } from "./preferences-storage"

// jsdom has no layout: observe no resizes.
vi.hoisted(() => {
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
})

const mounted: Rendered[] = []
afterEach(() => mounted.splice(0).forEach((page) => page.unmount()))

const show = async (addons: Partial<ComponentProps<typeof Preferences>>): Promise<void> => {
  const page = render(
    createElement(Preferences, {
      open: true,
      tab: "addons",
      onTabChange: () => {},
      value: readPreferences(),
      onChange: () => {},
      onClose: () => {},
      ...addons,
    }),
  )
  mounted.push(page)
  // The tabs' segment group measures its indicator a frame later: let that frame pass here.
  await nextFrame()
}

const tabs = (): string[] =>
  [...document.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent ?? "")
const selected = (): string | null =>
  document.querySelector('[role="tab"][aria-selected="true"]')?.textContent ?? null

describe("the preferences of a backend with no addons", () => {
  it("opens Appearance, not the Addons page, when a URL names Addons", async () => {
    await show({})

    expect(tabs()).not.toContain("Addons")
    expect(selected()).toBe("Appearance")
    expect(document.querySelector('[role="tabpanel"][aria-labelledby$="addons"]')).toBeNull()
  })

  it("has no Addons tab for the chat view, which is in Appearance", async () => {
    await show({ chat: true })

    expect(tabs()).not.toContain("Addons")
    expect(selected()).toBe("Appearance")
  })
})

describe("a tab the narrow window's list has scrolled out of sight", () => {
  it("is brought into view when the dialog opens on it, and when another is chosen", async () => {
    const brought: (string | null)[] = []
    const scrollIntoView = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (this: Element) {
      brought.push(this.textContent)
    }
    const props = (open: boolean, tab: ComponentProps<typeof Preferences>["tab"]) => ({
      open,
      tab,
      version: "0.4.2",
      onTabChange: () => {},
      value: readPreferences(),
      onChange: () => {},
      onClose: () => {},
    })
    try {
      // The dialog mounts its content only once it opens.
      const page = render(createElement(Preferences, props(false, "about")))
      mounted.push(page)
      await nextFrame()
      expect(brought).toEqual([])

      page.rerender(createElement(Preferences, props(true, "about")))
      await nextFrame()
      expect(brought).toEqual(["About"])

      page.rerender(createElement(Preferences, props(true, "terminal")))
      await nextFrame()
      expect(brought).toEqual(["About", "Terminal"])
    } finally {
      Element.prototype.scrollIntoView = scrollIntoView
    }
  })
})

describe("the Agents tab", () => {
  const agent = (name: "claude" | "codex" | "agy") => ({
    agent: name,
    available: true,
    connected: false,
    busy: false,
  })
  const panel = (): Element | null =>
    document.querySelector('[role="tabpanel"][aria-labelledby$="agents"]')

  it("comes first, and a URL naming it opens it", async () => {
    await show({
      tab: "agents",
      agents: { list: [agent("claude")], onChange: () => {} },
    })

    expect(tabs().slice(0, 3)).toEqual(["Agents", "Appearance", "Terminal"])
    expect(selected()).toBe("Agents")
  })

  it("holds the agents' switches and when to stop the idle ones", async () => {
    await show({
      tab: "agents",
      agents: { list: [agent("claude"), agent("codex"), agent("agy")], onChange: () => {} },
      hibernation: { minutes: 60, onChange: () => {} },
    })

    expect(panel()?.querySelectorAll('ul[aria-label="Agents"] [role=switch]')).toHaveLength(3)
    expect(panel()?.textContent).toContain("Stop idle agents")
    const notifications = document.querySelector(
      '[role="tabpanel"][aria-labelledby$="notifications"]',
    )
    expect(notifications?.textContent).not.toContain("Stop idle agents")
    expect(notifications?.querySelector('ul[aria-label="Agents"]')).toBeNull()
  })

  it("is absent where the backend has neither agents nor a wait, and a URL naming it opens Appearance", async () => {
    await show({ tab: "agents" })

    expect(tabs()).not.toContain("Agents")
    expect(selected()).toBe("Appearance")
  })

  it("is there for the idle wait alone", async () => {
    await show({ tab: "agents", hibernation: { minutes: 60, onChange: () => {} } })

    expect(selected()).toBe("Agents")
    expect(panel()?.textContent).toContain("Stop idle agents")
  })

  it("always stops idle agents, with only their wait to choose", async () => {
    await show({ tab: "agents", hibernation: { minutes: 30, onChange: () => {} } })
    expect(panel()?.querySelector('[role="switch"]')).toBeNull()
    const wait = panel()?.querySelector('[role="combobox"]')
    expect(wait?.textContent).toContain("30 minutes")
    // The row's words are what the choice is described by.
    expect(document.getElementById(wait?.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
      "An agent with nothing to do stops after this long. A message wakes it.",
    )
  })

  const worktreesSwitch = (): HTMLElement | null =>
    document.querySelector('[role="switch"][aria-labelledby="agent-worktrees-label"]')

  it("holds the agent worktrees switch, on as the backend says, which writes its setting", async () => {
    const changes: boolean[] = []
    await show({
      tab: "agents",
      worktrees: { enabled: true, onChange: (enabled) => changes.push(enabled) },
    })

    expect(selected()).toBe("Agents")
    expect(worktreesSwitch()?.closest('[role="tabpanel"]')).toBe(panel())
    expect(worktreesSwitch()?.getAttribute("aria-checked")).toBe("true")
    worktreesSwitch()?.click()
    expect(changes).toEqual([false])
  })

  const keepMainSwitch = (): HTMLElement | null =>
    document.querySelector('[role="switch"][aria-labelledby="keep-main-label"]')

  it("holds the Keep main current switch beside the worktrees one, each apart from the other", async () => {
    const changes: boolean[] = []
    await show({
      tab: "agents",
      worktrees: { enabled: false, onChange: () => {} },
      keepMain: { enabled: true, onChange: (enabled) => changes.push(enabled) },
    })
    expect(keepMainSwitch()?.closest('[role="tabpanel"]')).toBe(panel())
    expect(keepMainSwitch()?.getAttribute("aria-checked")).toBe("true")
    expect(worktreesSwitch()?.getAttribute("aria-checked")).toBe("false")
    keepMainSwitch()?.click()
    expect(changes).toEqual([false])
    mounted.splice(0).forEach((page) => page.unmount())

    // With no worktrees switch at all, it still stands on its own.
    await show({ tab: "agents", keepMain: { enabled: false, onChange: () => {} } })
    expect(worktreesSwitch()).toBeNull()
    expect(keepMainSwitch()?.getAttribute("aria-checked")).toBe("false")
  })

  it("says the Files card has the command to run, not an Update button", async () => {
    await show({ tab: "agents", keepMain: { enabled: true, onChange: () => {} } })
    const text = keepMainSwitch()?.closest("[role=tabpanel]")?.textContent ?? ""
    expect(text).toContain("with the command that moves it")
    expect(text).not.toContain("Update button")
  })

  it("leaves Keep main current out where the backend has no such switch", async () => {
    await show({ tab: "agents", worktrees: { enabled: true, onChange: () => {} } })
    expect(keepMainSwitch()).toBeNull()
  })

  it("leaves agent worktrees out where the backend has none, and out of Experimental", async () => {
    await show({ tab: "agents", hibernation: { minutes: 60, onChange: () => {} } })
    expect(worktreesSwitch()).toBeNull()
    mounted.splice(0).forEach((page) => page.unmount())

    await show({
      tab: "experimental",
      experimental: experimental(true),
      worktrees: { enabled: true, onChange: () => {} },
    })
    const experimentalPanel = document.querySelector(
      '[role="tabpanel"][aria-labelledby$="experimental"]',
    )
    expect(experimentalPanel?.textContent).not.toContain("Agent worktrees")
  })
})

const experimental = (on: boolean | undefined, revealed = false) => ({
  on,
  onChange: () => {},
  revealed,
  onReveal: () => {},
})

describe("the Agents work as choice", () => {
  const panel = (): Element | null =>
    document.querySelector('[role="tabpanel"][aria-labelledby$="agents"]')
  const modes = (): HTMLInputElement[] => [
    ...document.querySelectorAll<HTMLInputElement>(
      '[role="radiogroup"][aria-label="Agents work as"] input[type="radio"]',
    ),
  ]
  const radio = (label: "Solo" | "Herd" | "Swarm"): HTMLInputElement | null =>
    modes().find((input) => input.getAttribute("aria-label") === label) ?? null
  const map = (): Element | null => document.querySelector('[role="img"][data-mode]')
  // The segment a person clicks: the hidden input's label.
  const segment = (label: "Solo" | "Herd" | "Swarm"): HTMLElement | null =>
    radio(label)?.closest("label") ?? null

  it("offers Solo, Herd and Swarm on the Agents tab, with Herd chosen", async () => {
    await show({
      tab: "agents",
      agentMode: { mode: "herd", onChange: () => {} },
    })

    expect(selected()).toBe("Agents")
    expect(panel()?.textContent).toContain("Agents work as")
    expect(modes().map((input) => input.getAttribute("aria-label"))).toEqual([
      "Solo",
      "Herd",
      "Swarm",
    ])
    // No Experimental mark: every mode is offered on stable.
    expect(panel()?.querySelector(".settings-badge")).toBeNull()
    expect(radio("Herd")?.checked).toBe(true)
    expect(radio("Solo")?.checked).toBe(false)
    expect(radio("Swarm")?.checked).toBe(false)
  })

  it("says only what the picked mode does, beside its map", async () => {
    await show({
      tab: "agents",
      agentMode: { mode: "herd", onChange: () => {} },
    })

    expect(panel()?.textContent).toContain("Best when you run several agents side by side.")
    expect(panel()?.textContent).not.toContain("steer each yourself")
    expect(panel()?.textContent).not.toContain("closes itself")
    expect(map()?.getAttribute("data-mode")).toBe("herd")
    expect(map()?.getAttribute("aria-label")).toContain("@owl tells @fern it holds port 5173")
  })

  it("says what agents do in Swarm with Swarm", async () => {
    await show({
      tab: "agents",
      agentMode: { mode: "swarm", onChange: () => {} },
    })

    expect(panel()?.textContent).toContain(
      "Agents open agents for parts of a task on their own, and lead, release and close them without asking.",
    )
    expect(panel()?.textContent).toContain(
      "An agent opened by another agent closes itself when it's done.",
    )
    expect(map()?.getAttribute("data-mode")).toBe("swarm")
  })

  it("says Solo keeps overlaps with you", async () => {
    await show({
      tab: "agents",
      agentMode: { mode: "solo", onChange: () => {} },
    })

    expect(panel()?.textContent).toContain("Overlaps between agents come to you.")
    expect(panel()?.textContent).not.toContain("without asking")
    expect(map()?.getAttribute("data-mode")).toBe("solo")
  })

  it("saves the mode picked", async () => {
    const changes: string[] = []
    await show({
      tab: "agents",
      agentMode: { mode: "herd", onChange: (mode) => changes.push(mode) },
    })

    // The segment group tells of a pick a moment after the click.
    act(() => segment("Solo")!.click())
    await eventually(() => expect(changes).toEqual(["solo"]))
    act(() => segment("Swarm")!.click())
    await eventually(() => expect(changes).toEqual(["solo", "swarm"]))
  })
})

describe("the Help menu row", () => {
  const helpSwitch = (): HTMLElement | null =>
    document.querySelector('[role="switch"][aria-labelledby="tour-help-label"]')

  it("isn't there where the runner has no such switch, as one from before revision 33", async () => {
    await show({ tab: "experimental", experimental: experimental(true), tour: true })
    expect(document.getElementById("tour-help-label")).toBeNull()
  })

  it("isn't there where the backend has no tour to offer", async () => {
    await show({
      tab: "experimental",
      experimental: experimental(true),
      tourHelp: { enabled: false, onChange: () => {} },
    })
    expect(document.getElementById("tour-help-label")).toBeNull()
  })

  it("writes the backend's setting, and says what the menu offers", async () => {
    const changes: boolean[] = []
    await show({
      tab: "experimental",
      experimental: experimental(true),
      tour: true,
      tourHelp: { enabled: false, onChange: (enabled) => changes.push(enabled) },
    })
    expect(document.getElementById("tour-help-label")?.textContent).toBe("Help menu")
    expect(document.getElementById("tour-help-description")?.textContent).toContain(
      "where you can take the tour any time",
    )
    expect(helpSwitch()?.getAttribute("aria-checked")).toBe("false")
    helpSwitch()?.click()
    expect(changes).toEqual([true])
  })

  it("stands on About's Help section too, while Experimental is on", async () => {
    await show({
      tab: "about",
      version: "1.0.0",
      experimental: experimental(true),
      tour: true,
      tourHelp: { enabled: true, onChange: () => {} },
    })
    expect(helpSwitch()?.getAttribute("aria-checked")).toBe("true")
  })
})

describe("the Murmur row", () => {
  const murmurSwitch = (): HTMLElement | null =>
    document.querySelector('[role="switch"][aria-labelledby="murmur-label"]')

  it("isn't there where the backend has no such switch, as a runner from before revision 20", async () => {
    await show({ tab: "experimental", experimental: experimental(true) })
    expect(document.getElementById("murmur-label")).toBeNull()
  })

  it("writes the backend's setting, and says what turning it on brings", async () => {
    const changes: boolean[] = []
    await show({
      tab: "experimental",
      experimental: experimental(true),
      murmurSwitch: { enabled: false, onChange: (enabled) => changes.push(enabled) },
    })
    expect(document.getElementById("murmur-label")?.textContent).toBe("Murmur")
    expect(document.getElementById("murmur-description")?.textContent).toContain("Addons page")
    expect(murmurSwitch()?.getAttribute("aria-checked")).toBe("false")
    murmurSwitch()?.click()
    expect(changes).toEqual([true])
  })
})

describe("Keep awake", () => {
  it("has no switch where the app can't keep the computer awake, as in a browser", async () => {
    await show({ tab: "agents", experimental: experimental(true) })
    expect(document.getElementById("awake-label")).toBeNull()
  })

  it("shows its switch on the Agents page, off by default and unbadged, with Experimental off", async () => {
    const changes: boolean[] = []
    await show({
      tab: "agents",
      experimental: experimental(false),
      awake: true,
      onChange: (next) => changes.push(next.stayAwake),
    })
    const awake = document.querySelector<HTMLElement>(
      '[role="switch"][aria-labelledby="awake-label"]',
    )
    expect(document.getElementById("awake-label")?.textContent).toBe("Keep awake while agents work")
    expect(awake?.getAttribute("aria-checked")).toBe("false")
    expect(awake?.closest(".preference-row")?.textContent).not.toContain("Experimental")
    awake?.click()
    expect(changes).toEqual([true])
  })

  it("forgets the cup's choice as its switch changes, so turning it on starts with none", async () => {
    const changes: unknown[] = []
    await show({
      tab: "agents",
      awake: true,
      value: { ...readPreferences(), stayAwake: true, stayAwakeFor: { until: null } },
      onChange: (next) => changes.push([next.stayAwake, next.stayAwakeFor]),
    })
    document.querySelector<HTMLElement>('[role="switch"][aria-labelledby="awake-label"]')?.click()
    expect(changes).toEqual([[false, null]])
  })

  it("has no row on the Experimental page", async () => {
    await show({ tab: "experimental", experimental: experimental(true), awake: true })
    expect(document.getElementById("keep-awake-label")).toBeNull()
  })
})

describe("Agent avatars", () => {
  it("stands on the Appearance page, off by default and unbadged, with Experimental off", async () => {
    const changes: boolean[] = []
    await show({
      tab: "appearance",
      experimental: experimental(false),
      onChange: (next) => changes.push(next.agentAvatars),
    })
    const avatars = document.querySelector<HTMLElement>(
      '[role="switch"][aria-labelledby="agent-avatars-label"]',
    )
    expect(avatars?.getAttribute("aria-checked")).toBe("false")
    expect(avatars?.closest(".preference-row")?.textContent).not.toContain("Experimental")
    avatars?.click()
    expect(changes).toEqual([true])
  })

  it("has no row on the Experimental page", async () => {
    await show({ tab: "experimental", experimental: experimental(true) })
    expect(document.getElementById("index-agent-avatars-label")).toBeNull()
  })
})

describe("the tab Preferences opens on when none is named", () => {
  const agent = { agent: "claude" as const, available: true, connected: false, busy: false }

  it("is Agents, the first tab, where there are agents", async () => {
    await show({ tab: null, agents: { list: [agent], onChange: () => {} } })

    expect(selected()).toBe("Agents")
  })

  it("is Agents where there is only the idle wait", async () => {
    await show({ tab: null, hibernation: { minutes: 60, onChange: () => {} } })

    expect(selected()).toBe("Agents")
  })

  it("is Appearance where the backend has no agents", async () => {
    await show({ tab: null })

    expect(tabs()).not.toContain("Agents")
    expect(selected()).toBe("Appearance")
  })

  it("is the page the URL names, though Agents is first", async () => {
    await show({ tab: "terminal", agents: { list: [agent], onChange: () => {} } })

    expect(selected()).toBe("Terminal")
  })
})

describe("the Agent Chat choice", () => {
  const choice = (label: "Chat" | "Terminal"): HTMLInputElement | null =>
    [...document.querySelectorAll<HTMLInputElement>('input[name="agent-presentation"]')].find(
      (input) => input.closest("label")?.textContent === label,
    ) ?? null

  it("sits under Appearance's Layout, without Experimental, and shows the saved choice", async () => {
    await show({
      tab: "appearance",
      chat: true,
      value: { ...readPreferences(), chatView: true },
    })

    expect(tabs()).not.toContain("Experimental")
    const panel = document.querySelector('[role="tabpanel"][aria-labelledby$="appearance"]')
    expect(panel?.contains(choice("Chat"))).toBe(true)
    expect(panel?.textContent).toContain("Agent Chat")
    expect(choice("Chat")?.checked).toBe(true)
    expect(choice("Terminal")?.checked).toBe(false)
  })

  it("saves Terminal as the chat view off, and Chat as it on", async () => {
    const saved: boolean[] = []
    await show({
      tab: "appearance",
      chat: true,
      value: { ...readPreferences(), chatView: true },
      onChange: ({ chatView }) => saved.push(chatView),
    })

    choice("Terminal")!.click()
    expect(saved).toEqual([false])
    mounted.splice(0).forEach((page) => page.unmount())

    await show({
      tab: "appearance",
      chat: true,
      value: { ...readPreferences(), chatView: false },
      onChange: ({ chatView }) => saved.push(chatView),
    })
    choice("Chat")!.click()
    expect(saved).toEqual([false, true])
  })

  it("is absent where the backend reads no conversations", async () => {
    await show({ tab: "appearance" })

    expect(choice("Chat")).toBeNull()
    expect(document.body.textContent).not.toContain("Agent Chat")
    expect(document.body.textContent).toContain("View modes")
  })
})

describe("the About tab", () => {
  it("is absent where the backend has no version, updates, logs or removal", async () => {
    await show({ tab: "about" })

    expect(tabs()).not.toContain("About")
    expect(selected()).toBe("Appearance")
  })

  it("holds the version, the Experimental switch and the logs, which Notifications doesn't", async () => {
    await show({
      tab: "about",
      version: "0.4.2",
      logs: () => {},
      experimental: experimental(false, true),
    })

    expect(selected()).toBe("About")
    const panel = document.querySelector('[role="tabpanel"][aria-labelledby$="about"]')
    expect(panel?.textContent).toContain("0.4.2")
    expect(
      panel?.querySelector('[role="switch"][aria-labelledby="experimental-label"]'),
    ).not.toBeNull()
    expect(panel?.textContent).toContain("Open logs folder")
    const notifications = document.querySelector(
      '[role="tabpanel"][aria-labelledby$="notifications"]',
    )
    expect(notifications?.textContent).not.toContain("0.4.2")
    expect(notifications?.textContent).not.toContain("Experimental")
  })
})

describe("This phone, over the tunnel", () => {
  it("brings About, with the phone's name and its sign-out", async () => {
    await show({
      tab: "about",
      thisPhone: { name: "Safari on iPhone", computer: "studio-mac", signOut: async () => {} },
    })

    expect(selected()).toBe("About")
    const panel = document.querySelector('[role="tabpanel"][aria-labelledby$="about"]')
    expect(panel?.textContent).toContain("Safari on iPhone")
    expect(panel?.textContent).toContain("won't reach studio-mac until you pair it again")
    expect(panel?.textContent).toContain("Sign out this phone")
  })
})

describe("the hidden Experimental switch", () => {
  const panel = (): Element | null =>
    document.querySelector('[role="tabpanel"][aria-labelledby$="about"]')
  const toggle = (): Element | null | undefined =>
    panel()?.querySelector('[role="switch"][aria-labelledby="experimental-label"]')
  const versionText = (): HTMLElement | null =>
    [...(panel()?.querySelectorAll<HTMLElement>("dd") ?? [])].find(
      (each) => each.textContent === "0.4.2",
    ) ?? null
  const hint = (): string => panel()?.querySelector('[role="status"]')?.textContent ?? ""
  const tap = async (times: number): Promise<void> => {
    for (let at = 0; at < times; at += 1)
      // eslint-disable-next-line no-await-in-loop -- Each tap after the one before.
      await act(() => versionText()?.click())
  }

  it("is hidden while off, until the version is tapped ten times, counting the last taps down", async () => {
    let reveals = 0
    await show({
      tab: "about",
      version: "0.4.2",
      experimental: { ...experimental(false), onReveal: () => (reveals += 1) },
    })

    expect(toggle()).toBeNull()
    expect(panel()?.textContent).not.toContain("Experimental")
    await tap(4)
    expect(hint()).toBe("")
    await tap(1)
    expect(hint()).toBe("Tap 5 more times to show Experimental")
    await tap(4)
    expect(hint()).toBe("Tap once more to show Experimental")
    expect(reveals).toBe(0)
    await tap(1)
    expect(reveals).toBe(1)
    expect(hint()).toBe("")
  })

  it("shows while on, and while off once revealed, where tapping counts nothing", async () => {
    let reveals = 0
    const onReveal = (): void => void (reveals += 1)
    await show({
      tab: "about",
      version: "0.4.2",
      experimental: { ...experimental(true), onReveal },
    })
    expect(toggle()?.getAttribute("aria-checked")).toBe("true")
    await tap(10)
    expect(hint()).toBe("")
    expect(reveals).toBe(0)
    mounted.splice(0).forEach((page) => page.unmount())

    await show({
      tab: "about",
      version: "0.4.2",
      experimental: { ...experimental(false, true), onReveal },
    })
    expect(toggle()?.getAttribute("aria-checked")).toBe("false")
  })
})

describe("the Experimental tab", () => {
  it("is absent while the Experimental switch is off, and a URL naming it opens Appearance", async () => {
    await show({ tab: "experimental", experimental: experimental(false) })

    expect(tabs()).not.toContain("Experimental")
    expect(selected()).toBe("Appearance")
  })

  it("is absent until the app has said whether the switch is on", async () => {
    await show({ tab: "experimental", experimental: experimental(undefined) })

    expect(tabs()).not.toContain("Experimental")
  })

  it("shows, last, while the switch is on, with the shipping gate but not the chat view", async () => {
    await show({
      tab: "experimental",
      chat: true,
      experimental: experimental(true),
      shippingGate: { enabled: false, onChange: () => {} },
    })

    expect(tabs().at(-1)).toBe("Experimental")
    expect(selected()).toBe("Experimental")
    const panel = document.querySelector('[role="tabpanel"][aria-labelledby$="experimental"]')
    expect(panel?.querySelector('input[name="agent-presentation"]')).toBeNull()
    expect(
      panel?.querySelector('[role="switch"][aria-labelledby$="shipping-gate-label"]'),
    ).not.toBeNull()
  })

  it("holds the shipping gate switch, which writes the backend's setting", async () => {
    const changes: boolean[] = []
    await show({
      tab: "experimental",
      experimental: experimental(true),
      shippingGate: { enabled: false, onChange: (enabled) => changes.push(enabled) },
    })
    const gate = document.querySelector('[role="switch"][aria-labelledby="shipping-gate-label"]')
    expect(gate?.getAttribute("aria-checked")).toBe("false")
    ;(gate as HTMLElement).click()
    expect(changes).toEqual([true])
  })
})

describe("the Appearance tab", () => {
  const panel = (): Element | null =>
    document.querySelector('[role="tabpanel"][aria-labelledby$="appearance"]')

  it("comes second, and a URL naming it opens it", async () => {
    await show({ tab: "appearance" })

    expect(tabs().slice(0, 2)).toEqual(["Appearance", "Terminal"])
    expect(selected()).toBe("Appearance")
  })

  it("holds the theme, the scale and the layout, and neither the text nor a bell", async () => {
    await show({ tab: "appearance", notices: true, scalable: true })

    expect(panel()?.textContent).toContain("Theme")
    expect(panel()?.textContent).toContain("Scale")
    expect(panel()?.textContent).toContain("View modes")
    expect(panel()?.textContent).not.toContain("Text size")
    expect(panel()?.textContent).not.toContain("Bell")
    expect(panel()?.textContent).not.toContain("Hear it")
  })

  it("holds Scale under Size, apart from the theme", async () => {
    await show({ tab: "appearance", scalable: true })

    const size = panel()?.querySelector('section[aria-labelledby="preferences-size"]')
    expect(size?.textContent).toContain("Scale")
    const theme = panel()?.querySelector('section[aria-labelledby="preferences-theme"]')
    expect(theme?.textContent).not.toContain("Scale")
  })
})

describe("the Terminal page", () => {
  const panel = (): Element | null =>
    document.querySelector('[role="tabpanel"][aria-labelledby$="terminal"]')

  it("holds the text, screen reader support and the transcripts", async () => {
    await show({
      tab: "terminal",
      transcripts: { enabled: true, available: true, onChange: () => {} },
    })

    expect(selected()).toBe("Terminal")
    expect(panel()?.textContent).toContain("Text size")
    expect(panel()?.textContent).toContain("Terminal font")
    expect(panel()?.textContent).toContain("Ligatures")
    expect(panel()?.textContent).toContain("Screen reader support")
    expect(panel()?.textContent).toContain("Keep recent output")
    expect(panel()?.textContent).not.toContain("View modes")
  })

  const sections = (): (string | null | undefined)[] =>
    [...(panel()?.querySelectorAll("section > header") ?? [])].map((header) =>
      header.textContent?.trim(),
    )
  const shellSection = (): Element | null | undefined =>
    panel()?.querySelector('section[aria-labelledby="preferences-shell"]')

  it("holds the shell for new terminals and the transcripts under Shell, between Text and Accessibility", async () => {
    await show({
      tab: "terminal",
      terminalShell: {
        shell: "system",
        shells: { system: "bash", offered: ["bash"] },
        onChange: () => {},
      },
      transcripts: { enabled: true, available: true, onChange: () => {} },
    })

    expect(sections()).toEqual(["Text", "Shell", "Accessibility"])
    const text = shellSection()?.textContent ?? ""
    expect(text.indexOf("Shell for new terminals")).toBeGreaterThanOrEqual(0)
    expect(text.indexOf("Keep recent output")).toBeGreaterThan(
      text.indexOf("Shell for new terminals"),
    )
  })

  it("shows Shell with either row alone, and leaves it out with neither", async () => {
    await show({
      tab: "terminal",
      transcripts: { enabled: true, available: true, onChange: () => {} },
    })
    expect(sections()).toEqual(["Text", "Shell", "Accessibility"])
    expect(shellSection()?.textContent).toContain("Keep recent output")
    expect(shellSection()?.textContent).not.toContain("Shell for new terminals")
    mounted.splice(0).forEach((page) => page.unmount())

    await show({
      tab: "terminal",
      terminalShell: {
        shell: "system",
        shells: { system: "bash", offered: [] },
        onChange: () => {},
      },
    })
    expect(shellSection()?.textContent).toContain("Shell for new terminals")
    expect(shellSection()?.textContent).not.toContain("Keep recent output")
    mounted.splice(0).forEach((page) => page.unmount())

    await show({ tab: "terminal" })
    expect(sections()).toEqual(["Text", "Accessibility"])
  })

  it("offers screen reader support as three choices where the app can tell, else a switch", async () => {
    await show({ tab: "terminal", screenReaderKnown: true })
    const choices = [...(panel()?.querySelectorAll('[role="radiogroup"] input') ?? [])]
    expect(choices.map((choice) => choice.getAttribute("aria-label"))).toEqual([
      "Automatic",
      "On",
      "Off",
    ])
    mounted.splice(0).forEach((page) => page.unmount())

    await show({ tab: "terminal" })
    expect(
      panel()?.querySelector('[role="switch"][aria-labelledby="screen-reader-label"]'),
    ).not.toBeNull()
  })

  it("draws a sample of the terminal text in the size and font set", async () => {
    await show({ tab: "terminal", value: { ...readPreferences(), fontSize: 21 } })

    const sample = panel()?.querySelector<HTMLElement>(".settings-sample pre")
    expect(sample?.style.fontSize).toBe("21px")
    expect(sample?.style.fontFamily).toContain("JetBrains Mono")
    expect(sample?.closest("[aria-hidden]")?.getAttribute("aria-hidden")).toBe("true")
    expect(panel()?.querySelector(".settings-sample-caption")?.textContent).toContain("21px")
  })
})

describe("the Notifications page", () => {
  const panel = (): Element | null =>
    document.querySelector('[role="tabpanel"][aria-labelledby$="notifications"]')

  it("holds the notifications, and none of the text, agents or transcripts", async () => {
    await show({
      tab: "notifications",
      transcripts: { enabled: true, available: true, onChange: () => {} },
      agents: { list: [], onChange: () => {} },
    })

    expect(panel()?.textContent).toContain("When an agent needs you")
    expect(panel()?.textContent).toContain("When an agent is done")
    expect(panel()?.textContent).not.toContain("Keep recent output")
    expect(panel()?.textContent).not.toContain("Text size")
    expect(panel()?.textContent).not.toContain("View modes")
  })

  it("holds no bell where the backend shows no desktop notifications", async () => {
    await show({ tab: "notifications" })

    expect(panel()?.textContent).not.toContain("Bell")
    expect(panel()?.textContent).not.toContain("Hear it")
  })

  it("holds the bell, led by the theme's own sound, where it does", async () => {
    await show({ tab: "notifications", notices: true })

    expect(panel()?.textContent).toContain("Ring the bell")
    expect(panel()?.textContent).toContain("Theme's bell (Felt)")
    expect(panel()?.querySelector('[role="radiogroup"][aria-label="Volume"]')).not.toBeNull()
  })

  it("names the sound of the theme in effect", async () => {
    await show({
      tab: "notifications",
      notices: true,
      value: {
        ...readPreferences(),
        appearance: { theme: "phosphor-green", scheme: "dark" },
      },
    })

    expect(panel()?.textContent).toContain("Theme's bell (Afterglow)")
  })
})

describe("coming from a row that needs an agent connected", () => {
  it("brings that agent's switch into view and focuses it, once", async () => {
    let done = 0
    const agent = (name: "claude" | "codex") => ({
      agent: name,
      available: true,
      connected: false,
      busy: false,
    })
    await show({
      tab: "agents",
      agents: { list: [agent("claude"), agent("codex")], onChange: () => {} },
      focusAgent: "codex",
      onFocusedAgent: () => done++,
    })
    const frames = async (left: number): Promise<void> => {
      if (left === 0) return
      await nextFrame()
      await frames(left - 1)
    }
    await frames(8)

    expect(document.activeElement?.getAttribute("aria-labelledby")).toBe("agent-codex")
    expect(done).toBe(1)
  })
})

describe("an agent that is not installed, in Preferences", () => {
  const command = "curl -fsSL https://claude.ai/install.sh | bash"
  const missing = {
    agent: "claude" as const,
    available: false,
    connected: false,
    busy: false,
    installer: command,
  }
  const install = (): HTMLButtonElement | null =>
    document.querySelector<HTMLButtonElement>("button[data-agent-install]")

  const button = (name: string): HTMLButtonElement | undefined =>
    [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.textContent?.trim() === name,
    )

  it("offers Install with its command in place of its switch", async () => {
    await show({
      tab: "agents",
      agents: { list: [missing], onChange: () => {}, onInstall: () => {} },
    })

    expect(install()?.getAttribute("aria-label")).toBe("Install Claude Code")
    expect(document.getElementById("agent-claude-note")?.textContent).toContain(command)
    expect(document.querySelector('ul[aria-label="Agents"] [role=switch]')).toBeNull()
  })

  it("shows the command on Install, and runs it only on Run in terminal", async () => {
    const asked: [string, string][] = []
    await show({
      tab: "agents",
      agents: {
        list: [missing],
        onChange: () => {},
        onInstall: (agent, given) => asked.push([agent, given]),
      },
    })

    await act(async () => install()?.click())
    expect(asked).toEqual([])
    expect(document.querySelector(".settings-row-install code")?.textContent).toBe(command)
    await act(async () => button("Run in terminal")?.click())
    expect(asked).toEqual([["claude", command]])
  })

  it("takes the command back on Cancel, running nothing", async () => {
    let asked = 0
    await show({
      tab: "agents",
      agents: { list: [missing], onChange: () => {}, onInstall: () => asked++ },
    })

    await act(async () => install()?.click())
    await act(async () => button("Cancel")?.click())
    expect(document.querySelector(".settings-row-install")).toBeNull()
    expect(install()).not.toBeNull()
    expect(asked).toBe(0)
  })

  it("lists the agents that are installed before the ones that are not", async () => {
    await show({
      tab: "agents",
      agents: {
        list: [
          missing,
          { agent: "codex", available: true, connected: true, busy: false },
          { agent: "agy", available: true, connected: false, busy: false },
        ],
        onChange: () => {},
        onInstall: () => {},
      },
    })

    const names = [...document.querySelectorAll('ul[aria-label="Agents"] .settings-label')].map(
      (label) => label.textContent,
    )
    expect(names).toEqual(["Codex", "Antigravity", "Claude Code"])
  })

  it("reads as installing, and takes no clicks, while its installer runs", async () => {
    let asked = 0
    await show({
      tab: "agents",
      agents: {
        list: [missing],
        onChange: () => {},
        onInstall: () => asked++,
        installing: new Set(["claude"]),
      },
    })

    expect(install()?.textContent).toBe("Installing…")
    // Still in the tab order, as a pending switch is.
    expect(install()?.getAttribute("aria-disabled")).toBe("true")
    expect(install()?.disabled).toBe(false)
    install()?.click()
    expect(asked).toBe(0)
  })

  it("keeps a disabled switch where nothing can install it", async () => {
    await show({ tab: "agents", agents: { list: [missing], onChange: () => {} } })

    expect(install()).toBeNull()
    expect(
      document.querySelector('ul[aria-label="Agents"] [role=switch]')?.hasAttribute("disabled"),
    ).toBe(true)
    expect(document.getElementById("agent-claude-note")?.textContent).toBe("Not installed")
  })

  it("is focused by its Install from a row that needs it connected", async () => {
    await show({
      tab: "agents",
      agents: { list: [missing], onChange: () => {}, onInstall: () => {} },
      focusAgent: "claude",
      onFocusedAgent: () => {},
    })
    await Array.from({ length: 8 }).reduce<Promise<void>>(
      (frames) => frames.then(nextFrame),
      Promise.resolve(),
    )

    expect(document.activeElement).toBe(install())
  })
})

describe("a choice with words under it", () => {
  it("reads them with its select", async () => {
    await show({ tab: "appearance", scalable: true })

    const trigger = [...document.querySelectorAll('[role="combobox"]')].find((each) =>
      document
        .getElementById(each.getAttribute("aria-labelledby") ?? "")
        ?.textContent?.includes("Scale"),
    )
    const described = document.getElementById(trigger?.getAttribute("aria-describedby") ?? "")
    expect(described?.textContent).toContain("Terminal text has its own size")
  })
})

describe("the forges, in Preferences", () => {
  const forges = () => ({
    list: [{ forge: "github" as const, available: true, enabled: true, busy: false, hosts: [] }],
  })
  const agentsPanel = () => document.querySelector('[role="tabpanel"][aria-labelledby$="agents"]')
  const section = () =>
    agentsPanel()?.querySelector(
      'section[aria-labelledby="preferences-worktrees-and-pull-requests"]',
    )
  const list = () => section()?.querySelector('ul[aria-label="Forges"]')

  it("are rows with no switch under Agents, beside agent worktrees, where the backend has forges", async () => {
    await show({
      tab: "agents",
      forges: forges(),
      worktrees: { enabled: true, onChange: () => {} },
    })
    expect(selected()).toBe("Agents")
    expect(section()?.querySelector("h3")?.textContent).toBe("Worktrees and pull requests")
    expect(section()?.textContent).toContain("Agent worktrees")
    expect(list()?.querySelector("li")).not.toBeNull()
    expect(list()?.querySelector('[role="switch"]')).toBeNull()
  })

  it("go with agent worktrees, whose panel shows the pull requests, and aren't in Experimental", async () => {
    await show({
      tab: "agents",
      forges: forges(),
      worktrees: { enabled: false, onChange: () => {} },
    })
    expect(list()).toBeNull()
    mounted.splice(0).forEach((page) => page.unmount())

    await show({ tab: "experimental", experimental: experimental(true), forges: forges() })
    const experimentalPanel = document.querySelector(
      '[role="tabpanel"][aria-labelledby$="experimental"]',
    )
    expect(experimentalPanel?.textContent).not.toContain("Pull requests")
    expect(experimentalPanel?.querySelector('ul[aria-label="Forges"]')).toBeNull()
  })

  it("are absent where the backend has none", async () => {
    await show({ tab: "agents", worktrees: { enabled: true, onChange: () => {} } })
    expect(section()).not.toBeNull()
    expect(list()).toBeNull()
  })
})

describe("searching Preferences", () => {
  const field = (): HTMLInputElement =>
    document.querySelector<HTMLInputElement>('input[aria-label="Search preferences"]')!
  const type = async (text: string): Promise<void> => {
    await act(async () => {
      const input = field()
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text)
      input.dispatchEvent(new Event("input", { bubbles: true }))
    })
  }
  const results = (): string[] =>
    [...document.querySelectorAll(".preferences-result")].map(
      (result) => result.firstElementChild?.textContent ?? "",
    )

  it("lists the settings of every page that match, in place of the pages", async () => {
    await show({ tab: "appearance", notices: true })
    await type("bell")

    expect(results()).toContain("Ring the bell")
    expect(document.querySelector('[role="tablist"]')?.closest("[hidden]")).not.toBeNull()
  })

  it("says so where nothing matches", async () => {
    await show({ tab: "appearance" })
    await type("zebra")

    expect(results()).toEqual([])
    expect(document.body.textContent).toContain("Nothing matches “zebra”.")
  })

  it("takes the search away on Escape, and leaves Preferences open", async () => {
    let closed = 0
    await show({ tab: "appearance", notices: true, onClose: () => (closed += 1) })
    await type("bell")
    await act(async () => {
      field().dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      )
    })

    expect(field().value).toBe("")
    expect(results()).toEqual([])
    expect(closed).toBe(0)
  })

  it("focuses the control of the row it opens", async () => {
    // Opening a page rerenders on it, as the app's route does.
    const props = (tab: ComponentProps<typeof Preferences>["tab"]) => ({
      open: true,
      tab,
      notices: true,
      value: readPreferences(),
      onChange: () => {},
      onClose: () => {},
      onTabChange: (next: ComponentProps<typeof Preferences>["tab"]) =>
        page.rerender(createElement(Preferences, props(next))),
    })
    const page = render(createElement(Preferences, props("appearance")))
    mounted.push(page)
    await nextFrame()
    await type("ring the bell")
    await act(async () => (document.querySelector(".preferences-result") as HTMLElement).click())
    await nextFrame()

    expect(document.activeElement?.getAttribute("role")).toBe("switch")
    expect(document.activeElement?.closest(".settings-row")?.textContent).toContain("Ring the bell")
  })

  it("focuses a card's choice where it has no switch, as Stop idle agents' wait", async () => {
    const props = (tab: ComponentProps<typeof Preferences>["tab"]) => ({
      open: true,
      tab,
      hibernation: { minutes: 30, onChange: () => {} },
      value: readPreferences(),
      onChange: () => {},
      onClose: () => {},
      onTabChange: (next: ComponentProps<typeof Preferences>["tab"]) =>
        page.rerender(createElement(Preferences, props(next))),
    })
    const page = render(createElement(Preferences, props("appearance")))
    mounted.push(page)
    await nextFrame()
    await type("stop idle")
    await act(async () => (document.querySelector(".preferences-result") as HTMLElement).click())
    await nextFrame()

    expect(document.activeElement?.getAttribute("role")).toBe("combobox")
    expect(document.activeElement?.textContent).toContain("30 minutes")
  })

  it("focuses the text size itself, not the buttons around it", async () => {
    const props = (tab: ComponentProps<typeof Preferences>["tab"]) => ({
      open: true,
      tab,
      value: { ...readPreferences(), fontSize: 16 },
      onChange: () => {},
      onClose: () => {},
      onTabChange: (next: ComponentProps<typeof Preferences>["tab"]) =>
        page.rerender(createElement(Preferences, props(next))),
    })
    const page = render(createElement(Preferences, props("appearance")))
    mounted.push(page)
    await nextFrame()
    await type("text size")
    await act(async () => (document.querySelector(".preferences-result") as HTMLElement).click())
    await nextFrame()

    expect(document.activeElement?.getAttribute("role")).toBe("spinbutton")
  })

  it("focuses the chosen option of a set it opens, not the first", async () => {
    const props = (tab: ComponentProps<typeof Preferences>["tab"]) => ({
      open: true,
      tab,
      chat: true,
      value: { ...readPreferences(), chatView: false },
      onChange: () => {},
      onClose: () => {},
      onTabChange: (next: ComponentProps<typeof Preferences>["tab"]) =>
        page.rerender(createElement(Preferences, props(next))),
    })
    const page = render(createElement(Preferences, props("terminal")))
    mounted.push(page)
    await nextFrame()
    await type("show agents as")
    await act(async () => (document.querySelector(".preferences-result") as HTMLElement).click())
    await nextFrame()

    const focused = document.activeElement as HTMLInputElement | null
    expect(focused?.type).toBe("radio")
    expect(focused?.checked).toBe(true)
    expect(focused?.closest("label")?.textContent).toContain("Terminal")
  })

  it("finds a switch only the Experimental page has there, and one that stands on its page once", async () => {
    await show({
      tab: "appearance",
      experimental: experimental(true),
      murmurSwitch: { enabled: false, onChange: () => {} },
      shippingGate: { enabled: false, onChange: () => {} },
    })
    await type("murmur")
    expect(results()).toContain("Murmur")
    await type("shipping gate")
    expect(results()).toEqual(["Shipping gate"])
    expect(document.querySelector(".preferences-result")?.textContent).toContain("Agents")
  })

  it("reads the pages again as a setting changes under the results", async () => {
    const props = (sound: boolean) => ({
      open: true,
      tab: "notifications" as const,
      notices: true,
      value: { ...readPreferences(), sound },
      onChange: () => {},
      onClose: () => {},
      onTabChange: () => {},
    })
    const page = render(createElement(Preferences, props(true)))
    mounted.push(page)
    await nextFrame()
    await type("volume")
    expect(results()).toEqual(["Volume"])

    await act(async () => page.rerender(createElement(Preferences, props(false))))
    await eventually(() => expect(results()).toEqual([]))
  })

  it("is focused by / from the text size, as from any control that doesn't type", async () => {
    await show({ tab: "terminal" })
    const size = document.querySelector<HTMLElement>('[role="spinbutton"]')!
    size.focus()
    await act(async () => {
      size.dispatchEvent(
        new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true }),
      )
    })
    expect(document.activeElement).toBe(field())
  })

  it("opens a match's page, and shows the pages again", async () => {
    const opened: string[] = []
    await show({ tab: "appearance", notices: true, onTabChange: (tab) => opened.push(tab) })
    await type("ring the bell")
    await act(async () => (document.querySelector(".preferences-result") as HTMLElement).click())

    expect(opened).toEqual(["notifications"])
    expect(field().value).toBe("")
    expect(results()).toEqual([])
  })
})

describe("an Experimental feature, while Experimental is on", () => {
  const panel = (page: string): Element | null =>
    document.querySelector(`[role="tabpanel"][aria-labelledby$="${page}"]`)

  it("stands on its own page, marked Experimental", async () => {
    await show({
      tab: "agents",
      experimental: experimental(true),
      shippingGate: { enabled: false, onChange: () => {} },
    })

    const row = panel("agents")
      ?.querySelector('[role="switch"][aria-labelledby="shipping-gate-label"]')
      ?.closest(".settings-row")
    expect(row?.querySelector(".settings-badge")?.textContent).toBe("Experimental")
  })

  it("is listed on the Experimental page with the page it's on, which it opens", async () => {
    const opened: string[] = []
    await show({
      tab: "experimental",
      experimental: experimental(true),
      shippingGate: { enabled: false, onChange: () => {} },
      onTabChange: (tab) => opened.push(tab),
    })

    const row = panel("experimental")
      ?.querySelector('[role="switch"][aria-labelledby="index-shipping-gate-label"]')
      ?.closest(".settings-row")
    const goTo = [...(row?.querySelectorAll("button") ?? [])].find(
      (button) => button.textContent === "On Agents",
    )
    goTo?.click()
    expect(opened).toEqual(["agents"])
  })

  it("leaves focus on the switch on the page it opens", async () => {
    const props = (tab: ComponentProps<typeof Preferences>["tab"]) => ({
      open: true,
      tab,
      experimental: experimental(true),
      shippingGate: { enabled: false, onChange: () => {} },
      value: readPreferences(),
      onChange: () => {},
      onClose: () => {},
      onTabChange: (next: ComponentProps<typeof Preferences>["tab"]) =>
        page.rerender(createElement(Preferences, props(next))),
    })
    const page = render(createElement(Preferences, props("experimental")))
    mounted.push(page)
    await nextFrame()
    const row = document
      .querySelector('[role="switch"][aria-labelledby="index-shipping-gate-label"]')
      ?.closest(".settings-row")
    const goTo = [...(row?.querySelectorAll<HTMLElement>("button") ?? [])].find(
      (button) => button.textContent === "On Agents",
    )
    await act(async () => goTo?.click())
    await nextFrame()

    expect(document.activeElement?.getAttribute("aria-labelledby")).toBe("shipping-gate-label")
  })

  it("offers no way to a page Preferences doesn't show", async () => {
    await show({
      tab: "experimental",
      experimental: experimental(true),
      murmurSwitch: { enabled: false, onChange: () => {} },
    })

    expect(document.body.textContent).toContain("Murmur")
    expect(
      [...document.querySelectorAll("button")].some((button) => button.textContent === "On Addons"),
    ).toBe(false)
  })

  it("is on no page while Experimental is off", async () => {
    await show({
      tab: "agents",
      experimental: experimental(false),
      shippingGate: { enabled: false, onChange: () => {} },
    })

    expect(document.querySelector('[aria-labelledby$="shipping-gate-label"]')).toBeNull()
  })
})

describe("the terminal text size's stepper", () => {
  const sizeOf = (value: ReturnType<typeof readPreferences>[]) => value.map((each) => each.fontSize)
  const spin = (): HTMLElement => document.querySelector<HTMLElement>('[role="spinbutton"]')!
  const named = (name: string): HTMLButtonElement =>
    document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!

  it("steps once for a click with no pointer behind it, as a screen reader's", async () => {
    const saved: ReturnType<typeof readPreferences>[] = []
    await show({ tab: "terminal", onChange: (next) => saved.push(next) })
    await act(async () => {
      named("Larger text").dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }))
    })
    expect(sizeOf(saved)).toEqual([14])
  })

  it("hands focus to the size as Reset brings back 13px and goes", async () => {
    const saved: ReturnType<typeof readPreferences>[] = []
    const props = (fontSize: number) => ({
      open: true,
      tab: "terminal" as const,
      value: { ...readPreferences(), fontSize },
      onTabChange: () => {},
      onClose: () => {},
      onChange: (next: ReturnType<typeof readPreferences>) => {
        saved.push(next)
        page.rerender(createElement(Preferences, props(next.fontSize)))
      },
    })
    const page = render(createElement(Preferences, props(18)))
    mounted.push(page)
    await nextFrame()
    const reset = named("Reset text size to 13px")
    reset.focus()
    await act(async () => reset.click())

    expect(sizeOf(saved)).toEqual([13])
    expect(document.activeElement).toBe(spin())
  })
})

describe("the bell's volume levels", () => {
  const level = (name: string): HTMLElement =>
    [...document.querySelectorAll<HTMLElement>(".segment")].find(
      (each) => each.textContent === name,
    )!

  it("plays the chosen level again, taking its volume where one saved before stood near it", async () => {
    const saved: number[] = []
    const heard: number[] = []
    await show({
      tab: "notifications",
      notices: true,
      value: { ...readPreferences(), sound: true, soundVolume: 0.45 },
      onChange: (next) => saved.push(next.soundVolume),
      hearSound: (volume) => heard.push(volume),
    })
    expect(level("Normal").querySelector<HTMLInputElement>("input")?.checked).toBe(true)
    await act(async () => level("Normal").click())

    expect(saved).toEqual([0.6])
    expect(heard).toEqual([0.6])
  })
})

describe("the Agents tab on several machines", () => {
  const command = "curl -fsSL https://claude.ai/install.sh | bash"
  const vpsId = "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a"
  // vps's harnesses: Codex there and connected, Claude Code not installed.
  const vpsAgents = () => {
    const state = createStore<AgentConnection[]>([
      { agent: "codex", available: true, connected: true, busy: false },
      { agent: "claude", available: false, connected: false, busy: false, installer: command },
    ])
    const set = vi.fn<(agent: string, connected: boolean) => void>()
    const refresh = vi.fn<() => Promise<void>>(() => Promise.resolve())
    return {
      state,
      set,
      refresh,
      welcome: createStore(false),
      finishWelcome: () => {},
    }
  }
  const here = [{ agent: "claude" as const, available: true, connected: true, busy: false }]
  const list = (name: string): Element | null => document.querySelector(`ul[aria-label="${name}"]`)

  it("groups the agents by machine, each machine's switches its own", async () => {
    const agents = vpsAgents()
    await show({
      tab: "agents",
      agents: {
        list: here,
        onChange: () => {},
        here: "laptop",
        elsewhere: [{ id: vpsId, word: "vps", agents, installing: new Set() }],
      },
    })
    expect(document.body.textContent).toContain("Agents on laptop")
    expect(document.body.textContent).toContain("Agents on vps")
    expect(list("Agents")?.querySelectorAll("[role=switch]")).toHaveLength(1)
    const there = list("Agents on vps")!
    expect(there.querySelectorAll("[role=switch]")).toHaveLength(2)
    expect(agents.refresh).toHaveBeenCalled()
    // No project there takes an installer's terminal, so it says how to get one.
    expect(there.querySelector("button[data-agent-install]")).toBeNull()
    expect(document.body.textContent).toContain("open a folder on vps first")
    await act(async () => there.querySelector<HTMLElement>(`[role=switch]`)?.click())
    expect(agents.set).toHaveBeenCalledWith("codex", false)
  })

  it("installs on that machine, from its own group", async () => {
    const asked: [string, string][] = []
    await show({
      tab: "agents",
      agents: {
        list: here,
        onChange: () => {},
        here: "laptop",
        elsewhere: [
          {
            id: vpsId,
            word: "vps",
            agents: vpsAgents(),
            installing: new Set(),
            onInstall: (agent, given) => asked.push([agent, given]),
            failures: new Map([["codex", "The installer ended, but Codex isn't on vps."]]),
          },
        ],
      },
    })
    expect(document.body.textContent).toContain("The installer ended, but Codex isn't on vps.")
    const there = list("Agents on vps")!
    await act(async () =>
      there.querySelector<HTMLButtonElement>("button[data-agent-install]")?.click(),
    )
    const run = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (each) => each.textContent?.trim() === "Run in terminal",
    )
    await act(async () => run?.click())
    expect(asked).toEqual([["claude", command]])
  })

  it("keeps one group, as ever, where no other machine is followed", async () => {
    await show({ tab: "agents", agents: { list: here, onChange: () => {} } })
    expect(document.body.textContent).toContain("Connected agents")
    expect(document.body.textContent).not.toContain("Agents on")
  })
})
