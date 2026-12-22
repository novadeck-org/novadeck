import { afterEach, onTestFailed, onTestFinished, vi } from "vitest"
import { cleanup } from "vitest-browser-react"
import { page, userEvent, type Locator } from "vitest/browser"

import { pageScheme, saveFromAnotherWindow, systemScheme } from "../support/appearance"
import { onlySystemShell, scalesShown, setScreenReaderRunning } from "../support/backend"
import {
  closePreferences,
  escapeFrom,
  openPreferences,
  openPreferencesOn,
  preferencesDialog,
} from "../support/keyboard"
import { expectStaysTrue } from "../support/layouts"
import {
  clickInto,
  expectStaysAbsent,
  openWorkspace,
  outputTextElement,
  reloadWorkspace,
  terminal,
  view,
  viewSwitcher,
} from "../support/workspace"
import { context, describe, expect, it } from "../test"

/** Opens Preferences on its Appearance page, which holds the theme, the mode, the scale and the layout. */
const openAppearance = async (): Promise<void> => {
  await openPreferencesOn("Appearance")
  await expect.element(tab("Appearance")).toHaveAttribute("aria-selected", "true")
}

/** Opens Preferences on its Terminal page, which holds the text, screen reader support and the transcripts. */
const openTerminal = async (): Promise<void> => {
  await openPreferencesOn("Terminal")
  await expect.element(tab("Terminal")).toHaveAttribute("aria-selected", "true")
}

/** Opens Preferences on its Notifications page, which holds the notifications and the bell. */
const openNotifications = async (): Promise<void> => {
  await openPreferencesOn("Notifications")
  await expect.element(tab("Notifications")).toHaveAttribute("aria-selected", "true")
}

const tab = (
  name:
    | "Agents"
    | "Appearance"
    | "Terminal"
    | "Notifications"
    | "Addons"
    | "Machines"
    | "Shortcuts"
    | "About"
    | "Experimental",
): Locator => preferencesDialog().getByRole("tab", { name })

const viewModeChoice = (name: "Focus" | "Grid" | "Canvas"): Locator =>
  preferencesDialog().getByRole("group", { name: "View modes" }).getByRole("checkbox", { name })

/** The shortcuts listed in a group, as "action: keys" in the order shown. */
const shortcutList = (group: "Anywhere" | "Navigating"): string[] => {
  const section = preferencesDialog().getByRole("region", { name: `${group} shortcuts` })
  const keys = section.getByRole("definition").elements()
  return section
    .getByRole("term")
    .elements()
    .map((action, index) => `${action.textContent}: ${keys[index]?.textContent}`)
}

const showShortcuts = async (): Promise<void> => {
  await openPreferences()
  await tab("Shortcuts").click()
  await expect.element(tab("Shortcuts")).toHaveAttribute("aria-selected", "true")
}

/** Rendered size of a terminal's output text. */
const outputTextSize = (): number =>
  parseFloat(
    getComputedStyle(
      outputTextElement("Checkout implementation", "Nothing to commit, working tree clean."),
    ).fontSize,
  )

const textSize = (): Locator => preferencesDialog().getByRole("spinbutton", { name: "Text size" })

/** Steps the terminal text size to `size` with the keyboard, from where it stands. */
const setTextSize = async (size: number): Promise<void> => {
  const now = Number(textSize().element().getAttribute("aria-valuenow"))
  await textSize().click()
  const key = size > now ? "{ArrowUp}" : "{ArrowDown}"
  await userEvent.keyboard(key.repeat(Math.abs(size - now)))
  await expect.element(textSize()).toHaveAttribute("aria-valuenow", String(size))
}

const volumeLevel = (name: "Quiet" | "Normal" | "Loud" | "Max"): Locator =>
  preferencesDialog().getByRole("radiogroup", { name: "Volume" }).getByRole("radio", { name })

const modeChoice = (name: "System" | "Light" | "Dark"): Locator =>
  preferencesDialog().getByRole("radiogroup", { name: "Mode" }).getByRole("radio", { name })

/** Chooses a mode the way a person does: on its visible label. */
const chooseMode = async (name: "System" | "Light" | "Dark"): Promise<void> => {
  await preferencesDialog()
    .getByRole("radiogroup", { name: "Mode" })
    .getByText(name, { exact: true })
    .click()
  await expect.element(modeChoice(name)).toBeChecked()
}

const transcriptsSwitch = (): Locator =>
  preferencesDialog().getByRole("switch", { name: "Keep recent output" })

const ligaturesSwitch = (): Locator =>
  preferencesDialog().getByRole("switch", { name: "Ligatures" })

/** A style of a terminal's output text, as drawn. */
const outputStyle = (property: "fontVariantLigatures" | "fontFamily"): string =>
  getComputedStyle(
    outputTextElement("Checkout implementation", "Nothing to commit, working tree clean."),
  )[property]

/**
 * Waits for the checkout terminal to draw its output: an opened workspace may not have yet,
 * on a busy machine, and a read of its text's style before then finds no row.
 */
const outputDrawn = async (): Promise<void> => {
  await expect.poll(() => outputStyle("fontFamily")).toBeTruthy()
}

describe("Preferences' version", () => {
  it("shows the version the backend gives, to copy", async () => {
    await openWorkspace()
    await openPreferences()
    await tab("About").click()
    const about = preferencesDialog().getByRole("tabpanel", { name: "About" })
    await expect.element(about.getByText("Version")).toBeVisible()
    await expect.element(about.getByText("0.0.79")).toBeVisible()
    expect(getComputedStyle(about.getByText("0.0.79").element()).userSelect).toBe("text")
  })

  it("names a build that carries 0.0.0 a development build", async () => {
    await openWorkspace("/?version=dev")
    await openPreferences()
    await tab("About").click()
    const about = preferencesDialog().getByRole("tabpanel", { name: "About" })
    await expect.element(about.getByText("Development build")).toBeVisible()
    await expect.element(about.getByText("0.0.0")).not.toBeInTheDocument()
  })

  it("offers the logs folder, which the backend opens", async () => {
    await openWorkspace()
    await openPreferences()
    await tab("About").click()
    const about = preferencesDialog().getByRole("tabpanel", { name: "About" })
    await expect.element(about.getByText("Logs", { exact: true })).toBeVisible()
    await expect
      .element(about.getByRole("button", { name: "Open logs folder" }))
      .toHaveAccessibleDescription(/Attach them to a bug report/)
  })

  it("leaves About out where the backend gives no version and keeps no logs", async () => {
    await openWorkspace("/?version=none")
    await openPreferences()
    await expect.element(tab("Appearance")).toBeVisible()
    await expect.element(tab("About")).not.toBeInTheDocument()
  })
})

describe("Preferences", () => {
  context("when choosing whether terminals keep transcripts", () => {
    it("keeps them by default, says they are saved encrypted, and turns them off", async () => {
      await openWorkspace()
      await openTerminal()
      await expect.element(transcriptsSwitch()).toHaveAttribute("aria-checked", "true")
      await expect
        .element(transcriptsSwitch())
        .toHaveAccessibleDescription(/saved encrypted on this computer/)
      await transcriptsSwitch().click()
      await expect.element(transcriptsSwitch()).toHaveAttribute("aria-checked", "false")
      await closePreferences()
      await openTerminal()
      await expect.element(transcriptsSwitch()).toHaveAttribute("aria-checked", "false")
    })
  })

  context("when choosing how long idle agents run", () => {
    it("stops them after an hour by default, keeps another wait, and can't be turned off", async () => {
      await openWorkspace()
      await openPreferencesOn("Agents")
      const idle = () => preferencesDialog().getByRole("combobox", { name: "Stop idle agents" })
      await expect
        .element(preferencesDialog().getByRole("switch", { name: "Stop idle agents" }))
        .not.toBeInTheDocument()
      await expect.element(idle()).toHaveTextContent("1 hour")
      await idle().click()
      await preferencesDialog().getByRole("option", { name: "4 hours" }).click()
      await expect.element(idle()).toHaveTextContent("4 hours")
      await closePreferences()
      await openPreferencesOn("Agents")
      await expect.element(idle()).toHaveTextContent("4 hours")
    })
  })

  context("when choosing the shell for new terminals", () => {
    const picker = () =>
      preferencesDialog().getByRole("combobox", { name: "Shell for new terminals" })

    it("starts the system shell until another is picked, of those installed, and keeps the pick", async () => {
      await openWorkspace()
      await openTerminal()
      await expect.element(picker()).toHaveTextContent("System shell (zsh)")
      await expect
        .element(picker())
        .toHaveAccessibleDescription(
          /New terminals start in this shell.*Open terminals keep theirs/,
        )
      await picker().click()
      await expect
        .poll(() =>
          preferencesDialog()
            .getByRole("option")
            .elements()
            .map((option) => option.textContent),
        )
        .toEqual(["System shell (zsh)", "bash", "fish", "PowerShell 7"])
      await preferencesDialog().getByRole("option", { name: "fish" }).click()
      await expect.element(picker()).toHaveTextContent("fish")
      await closePreferences()
      await openTerminal()
      await expect.element(picker()).toHaveTextContent("fish")
    })

    it("says new terminals start the system shell once the picked one isn't installed", async () => {
      await openWorkspace()
      await openTerminal()
      await picker().click()
      await preferencesDialog().getByRole("option", { name: "fish" }).click()
      onlySystemShell()
      await expect.element(picker()).toHaveTextContent("fish (not installed)")
      await expect
        .element(picker())
        .toHaveAccessibleDescription(
          /fish isn't installed on the computer your terminals run on, so new terminals start the system shell/,
        )
    })
  })

  context("when the app cannot keep transcripts encrypted", () => {
    it("shows the switch off and disabled, and says why", async () => {
      await openWorkspace("/?transcripts=unavailable")
      await openTerminal()
      await expect.element(transcriptsSwitch()).toHaveAttribute("aria-checked", "false")
      await expect.element(transcriptsSwitch()).toBeDisabled()
      await expect
        .element(transcriptsSwitch())
        .toHaveAccessibleDescription(/Not available on this computer.*no safe place for the key/)
    })
  })

  context("when choosing whether to join ligatures", () => {
    it("draws terminals in the bundled mono without them, then joins them once turned on", async () => {
      await openWorkspace()
      await outputDrawn()
      expect(outputStyle("fontFamily")).toMatch(/^"JetBrains Mono Variable"/)
      expect(outputStyle("fontVariantLigatures")).toBe("none")
      await openTerminal()
      await expect.element(ligaturesSwitch()).toHaveAttribute("aria-checked", "false")
      await ligaturesSwitch().click()
      await expect.element(ligaturesSwitch()).toHaveAttribute("aria-checked", "true")
      await closePreferences()

      await expect.poll(() => outputStyle("fontVariantLigatures")).toBe("normal")
      await reloadWorkspace()
      await expect.poll(() => outputStyle("fontVariantLigatures")).toBe("normal")
    })
  })

  context("when choosing screen reader support", () => {
    const support = () => preferencesDialog().getByRole("switch", { name: "Screen reader support" })
    // The text xterm keeps for a screen reader: its tree of rows and its live region.
    const liveRegion = () =>
      terminal("Checkout implementation").element().querySelector(".xterm-accessibility")

    it("keeps a reader's text in the terminal in focus until turned off, and keeps that after reopening", async () => {
      await openWorkspace()
      await outputDrawn()
      await openTerminal()
      // A browser can't tell whether a reader runs, so it offers a switch, no Automatic, and keeps
      // the text.
      await expect.element(support()).toHaveAttribute("aria-checked", "true")
      await expect
        .element(preferencesDialog().getByRole("radio", { name: "Automatic" }))
        .not.toBeInTheDocument()
      await support().click()
      await expect.element(support()).toHaveAttribute("aria-checked", "false")
      await closePreferences()

      await clickInto("Checkout implementation")
      await expectStaysTrue(() => liveRegion() === null, "the terminal keeps no reader's text")

      await reloadWorkspace()
      await openTerminal()
      await expect.element(support()).toHaveAttribute("aria-checked", "false")
      await support().click()
      await closePreferences()
      await clickInto("Checkout implementation")
      await expect.poll(liveRegion).not.toBeNull()
    })
  })

  context("when the app can tell whether a screen reader runs", () => {
    const liveRegion = () =>
      terminal("Checkout implementation").element().querySelector(".xterm-accessibility")

    it("keeps no reader's text on Automatic, the default, while none runs", async () => {
      await openWorkspace("/?screenReader=none")
      await outputDrawn()
      await openTerminal()
      await expect
        .element(preferencesDialog().getByRole("radio", { name: "Automatic" }))
        .toBeChecked()
      await closePreferences()
      await clickInto("Checkout implementation")
      await expectStaysTrue(() => liveRegion() === null, "the terminal keeps no reader's text")
    })

    it("keeps a reader's text on Automatic once one starts, and drops it once it stops", async () => {
      // A failure says the step it was at and the page's longest task: on a macOS runner it once
      // ran out its 30 s with no wait failing, the page held up (2026-11-30, not reproduced).
      let at = "opening"
      let longest = 0
      const tasks = new PerformanceObserver((list) => {
        for (const task of list.getEntries()) longest = Math.max(longest, task.duration)
      })
      tasks.observe({ type: "longtask", buffered: true })
      onTestFinished(() => tasks.disconnect())
      onTestFailed(() => {
        console.error(`Stopped at ${at}; the page's longest task took ${Math.round(longest)} ms`)
      })
      await openWorkspace("/?screenReader=none")
      await outputDrawn()
      at = "a click into the terminal"
      await clickInto("Checkout implementation")
      await expectStaysTrue(() => liveRegion() === null, "the terminal keeps no reader's text")

      at = "a reader starting"
      setScreenReaderRunning(true)
      await expect.poll(liveRegion).not.toBeNull()

      at = "a reader stopping"
      setScreenReaderRunning(false)
      await expect.poll(liveRegion).toBeNull()
    })
  })

  context("when opened from the header", () => {
    it("opens the first tab, Agents, with the agents' settings", async () => {
      await openWorkspace()

      await openPreferences()

      await expect.element(tab("Agents")).toHaveAttribute("aria-selected", "true")
      await expect.element(tab("Notifications")).toHaveAttribute("aria-selected", "false")
      const agents = preferencesDialog().getByRole("tabpanel", { name: "Agents" })
      await expect.element(agents.getByRole("switch", { name: "Claude Code" })).toBeVisible()
    })

    it("opens Notifications, which holds the notifications, when it is chosen", async () => {
      await openWorkspace()

      await openNotifications()

      await expect.element(tab("Shortcuts")).toHaveAttribute("aria-selected", "false")
      const notifications = preferencesDialog().getByRole("tabpanel", { name: "Notifications" })
      await expect
        .element(notifications.getByRole("switch", { name: "When an agent needs you" }))
        .toBeVisible()
      await expect
        .element(notifications.getByRole("switch", { name: "Keep recent output" }))
        .not.toBeInTheDocument()
    })

    it("lists Agents first, then Appearance and Terminal", async () => {
      await openWorkspace()

      await openPreferences()

      const names = preferencesDialog()
        .getByRole("tab")
        .elements()
        .map((element) => element.textContent)
      expect(names.slice(0, 3)).toEqual(["Agents", "Appearance", "Terminal"])
    })
  })

  it("lets you use Machines on the stable channel and keeps the choice after a reload", async () => {
    await openWorkspace()
    await openPreferences()
    await expect.element(tab("Experimental")).not.toBeInTheDocument()
    await tab("Machines").click()
    const toggle = () => preferencesDialog().getByRole("switch", { name: "Use Machines" })
    const link = () => preferencesDialog().getByText("Link a remote runner", { exact: true })
    await expect.element(toggle()).toHaveAttribute("aria-checked", "false")
    await expect.element(link()).not.toBeInTheDocument()
    await toggle().click()
    await expect.element(link()).toBeVisible()
    await closePreferences()
    await reloadWorkspace()
    await openPreferences()
    await tab("Machines").click()
    await expect.element(toggle()).toHaveAttribute("aria-checked", "true")
    await toggle().click()
    await expect.element(link()).not.toBeInTheDocument()
    await expect.element(tab("Machines")).toBeVisible()
  })

  context("when linked to an old General section", () => {
    it("opens Notifications, which holds what it did of the notifications", async () => {
      await openWorkspace(
        "/projects/storefront/sessions/initial/focus?dialog=preferences&section=general",
      )

      await expect.element(tab("Notifications")).toHaveAttribute("aria-selected", "true")
      await expect
        .element(preferencesDialog().getByRole("switch", { name: "When an agent needs you" }))
        .toBeVisible()
    })
  })

  context("when linked to the Agents section", () => {
    it("opens it with the agents and when to stop the idle ones", async () => {
      await openWorkspace(
        "/projects/storefront/sessions/initial/focus?dialog=preferences&section=agents",
      )

      await expect.element(tab("Agents")).toHaveAttribute("aria-selected", "true")
      const agents = preferencesDialog().getByRole("tabpanel", { name: "Agents" })
      await expect.element(agents.getByRole("switch", { name: "Claude Code" })).toBeVisible()
      await expect.element(agents.getByRole("switch", { name: "Codex" })).toBeVisible()
      await expect.element(agents.getByRole("combobox", { name: "Stop idle agents" })).toBeVisible()
    })
  })

  context("when choosing the Shortcuts tab", () => {
    it("replaces the open page's settings with the shortcut lists", async () => {
      await openWorkspace()

      await showShortcuts()

      const shortcuts = preferencesDialog().getByRole("tabpanel", { name: "Shortcuts" })
      await expect.element(shortcuts.getByRole("heading", { name: "Navigating" })).toBeVisible()
      await expect.element(shortcuts.getByRole("heading", { name: "Anywhere" })).toBeVisible()
      await expect
        .element(preferencesDialog().getByRole("tabpanel", { name: "Agents" }))
        .not.toBeInTheDocument()
    })
  })

  for (const [label, dismiss] of [
    ["Escape", () => escapeFrom(preferencesDialog())],
    ["Close preferences", () => closePreferences()],
  ] as const) {
    context(`when dismissed with ${label}`, () => {
      it("closes and returns to the workspace", async () => {
        await openWorkspace()
        await openPreferences()

        await dismiss()

        await expect.element(preferencesDialog()).not.toBeInTheDocument()
        await expect.element(view("Focus")).toBeChecked()
      })
    })
  }
})

/** The Addons tab's panel. */
const addons = (): Locator => preferencesDialog().getByRole("tabpanel", { name: "Addons" })

/** The Addons tab's voice input card, with its heading. */
const voiceCard = (): Locator => addons().getByRole("region", { name: "Voice input" })

/** The Addons tab's Murmur card, with its heading. */
const murmurCard = (): Locator => addons().getByRole("region", { name: "Murmur" })

/**
 * What an install's card shows as it goes, kept from now on: each text it showed, and whether
 * a progress bar and a Cancel ever showed. The demo moves an install on by its clock (1.2 s a
 * step), so a step a slow machine took past while a spec clicked is still seen here.
 */
const watchCard = (card: Locator) => {
  const element = card.element() as HTMLElement
  const texts: string[] = []
  let progress = false
  let cancel = false
  const look = (): void => {
    texts.push(element.textContent ?? "")
    progress ||= element.querySelector('[role="progressbar"]') !== null
    cancel ||= [...element.querySelectorAll("button")].some(
      (button) => button.textContent?.trim() === "Cancel",
    )
  }
  const observer = new MutationObserver(look)
  observer.observe(element, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  })
  onTestFinished(() => observer.disconnect())
  look()
  return {
    showed: (text: string): boolean => texts.some((each) => each.includes(text)),
    progress: (): boolean => progress,
    cancel: (): boolean => cancel,
  }
}

describe("Preferences Addons", () => {
  const showAddons = async (): Promise<void> => {
    await openPreferences()
    await tab("Addons").click()
    await expect.element(tab("Addons")).toHaveAttribute("aria-selected", "true")
  }

  context("when voice input is not installed", () => {
    it("offers it with its size, and installs with progress until it is on", async () => {
      await openWorkspace("/?voice=uninstalled")
      await showAddons()

      await expect.element(voiceCard().getByText(/never leaves it/)).toBeVisible()
      await expect.element(voiceCard().getByText(/Downloads 602 MB once/)).toBeVisible()
      // The person never chooses a model.
      await expect.element(voiceCard().getByText("Model", { exact: true })).not.toBeInTheDocument()
      // Off until it is installed, and the install turns it on.
      await expect
        .element(voiceCard().getByRole("switch", { name: "Use voice input" }))
        .toHaveAttribute("aria-checked", "false")
      await expect
        .element(voiceCard().getByRole("switch", { name: "Use voice input" }))
        .toBeDisabled()
      const card = watchCard(voiceCard())
      await voiceCard().getByRole("button", { name: "Install" }).click()

      const enabled = voiceCard().getByRole("switch", { name: "Use voice input" })
      // The demo's install takes a few seconds, its three steps together.
      await expect.element(enabled, { timeout: 10_000 }).toHaveAttribute("aria-checked", "true")
      // On its way, it said each download with a bar and a Cancel.
      expect(card.showed("Downloading engine")).toBe(true)
      expect(card.showed("Downloading model")).toBe(true)
      expect(card.progress()).toBe(true)
      expect(card.cancel()).toBe(true)
      await expect.element(voiceCard().getByText(/A test clip took/)).toBeVisible()
      await expect.element(voiceCard().getByText("Model", { exact: true })).not.toBeInTheDocument()
      await expect.element(voiceCard().getByText(/Also install/)).not.toBeInTheDocument()
    })

    it("stops an install on Cancel", async () => {
      // Held at its first step, so Cancel stops it there, however slow the machine.
      await openWorkspace("/?voice=uninstalled&install=held")
      await showAddons()
      await voiceCard().getByRole("button", { name: "Install" }).click()

      await voiceCard().getByRole("button", { name: "Cancel" }).click()

      await expect.element(voiceCard().getByRole("button", { name: "Install" })).toBeVisible()
      await expect.element(voiceCard().getByRole("progressbar")).not.toBeInTheDocument()
    })
  })

  context("when voice input is installed", () => {
    it("turns off, and asks before uninstalling, saying what it frees", async () => {
      // The demo starts it installed and on.
      await openWorkspace()
      await showAddons()
      await expect
        .element(voiceCard().getByRole("switch", { name: "Use voice input" }))
        .toHaveAttribute("aria-checked", "true")

      await voiceCard().getByRole("switch", { name: "Use voice input" }).click()
      await expect
        .element(voiceCard().getByRole("switch", { name: "Use voice input" }))
        .toHaveAttribute("aria-checked", "false")

      await voiceCard().getByRole("button", { name: "Uninstall" }).click()
      const confirm = page.getByRole("alertdialog", { name: "Uninstall this add-on?" })
      await expect.element(confirm.getByText(/freeing 602 MB/)).toBeVisible()
      await confirm.getByRole("button", { name: "Cancel" }).click()
      await expect.element(confirm).not.toBeInTheDocument()
      await expect
        .element(voiceCard().getByRole("switch", { name: "Use voice input" }))
        .toBeVisible()

      await voiceCard().getByRole("button", { name: "Uninstall" }).click()
      await confirm.getByRole("button", { name: "Uninstall" }).click()
      await expect.element(voiceCard().getByRole("button", { name: "Install" })).toBeVisible()
      // Back to the card before an install: off until the next install turns it on.
      await expect
        .element(voiceCard().getByRole("switch", { name: "Use voice input" }))
        .toHaveAttribute("aria-checked", "false")
    })
  })

  context("when murmur is not installed", () => {
    it("says what it does and installs with progress until it is on", async () => {
      await openWorkspace("/?murmur=uninstalled")
      await showAddons()

      await expect.element(addons().getByText(/Names your terminals/)).toBeVisible()
      await expect
        .element(murmurCard().getByText("Downloads 1.2 GB once, then works offline."))
        .toBeVisible()
      await expect.element(murmurCard().getByText(/GPU/)).not.toBeInTheDocument()
      // Off until it is installed, and the install turns it on.
      await expect
        .element(murmurCard().getByRole("switch", { name: "Name terminals" }))
        .toHaveAttribute("aria-checked", "false")
      await expect
        .element(murmurCard().getByRole("switch", { name: "Name terminals" }))
        .toBeDisabled()
      const card = watchCard(murmurCard())
      await murmurCard().getByRole("button", { name: "Install" }).click()

      await expect
        .element(murmurCard().getByText("Runs on Intel Arc Graphics."), { timeout: 10_000 })
        .toBeVisible()
      // On its way, it said each download with a bar and a Cancel, then its check.
      expect(card.showed("Downloading engine")).toBe(true)
      expect(card.showed("Downloading model")).toBe(true)
      expect(card.showed("Checking this computer")).toBe(true)
      expect(card.progress()).toBe(true)
      expect(card.cancel()).toBe(true)
      await expect
        .element(murmurCard().getByRole("switch", { name: "Name terminals" }))
        .toHaveAttribute("aria-checked", "true")
    })

    it("stops an install on Cancel", async () => {
      // Held at its first step, so Cancel stops it there, however slow the machine.
      await openWorkspace("/?murmur=uninstalled&install=held")
      await showAddons()
      await murmurCard().getByRole("button", { name: "Install" }).click()

      await murmurCard().getByRole("button", { name: "Cancel" }).click()

      await expect.element(murmurCard().getByRole("button", { name: "Install" })).toBeVisible()
      await expect.element(murmurCard().getByRole("progressbar")).not.toBeInTheDocument()
    })
  })

  context("when this computer can't run murmur", () => {
    it("says Not available in place of Install, with the reason behind Details", async () => {
      await openWorkspace("/?murmur=unsupported")
      await showAddons()

      await expect.element(murmurCard().getByText("Not available on this computer")).toBeVisible()
      await expect
        .element(murmurCard().getByRole("button", { name: "Install" }))
        .not.toBeInTheDocument()
      await expect.element(murmurCard().getByText(/Vulkan driver/)).not.toBeVisible()
      await murmurCard().getByText("Details").click()
      await expect.element(murmurCard().getByText(/Vulkan driver/)).toBeVisible()
    })

    it("checks again from Details, which installs afresh", async () => {
      await openWorkspace("/?murmur=unsupported")
      await showAddons()
      await murmurCard().getByText("Details").click()
      await murmurCard().getByRole("button", { name: "Check again" }).click()

      await expect.element(murmurCard().getByText(/Downloading/)).toBeVisible()
      await expect
        .element(murmurCard().getByText("Runs on Intel Arc Graphics."), { timeout: 10_000 })
        .toBeVisible()
    })

    it("lands there when the install's check finds no device, with no error to try again", async () => {
      await openWorkspace("/?murmur=no-device")
      await showAddons()
      await murmurCard().getByRole("button", { name: "Install" }).click()

      await expect
        .element(murmurCard().getByText("Not available on this computer"), { timeout: 10_000 })
        .toBeVisible()
      await expect
        .element(murmurCard().getByRole("button", { name: "Try again" }))
        .not.toBeInTheDocument()
      await expect.element(murmurCard().getByRole("alert")).not.toBeInTheDocument()
    })
  })

  context("while Murmur's Experimental switch is off, as it starts", () => {
    it("leaves Murmur out of Addons until the switch is turned on", async () => {
      // An app that follows experimental builds, which has the Experimental tab.
      await openWorkspace("/?channel=experimental")
      await showAddons()
      await expect.element(voiceCard()).toBeVisible()
      await expect.element(murmurCard()).not.toBeInTheDocument()

      await tab("Experimental").click()
      const murmurSwitch = preferencesDialog().getByRole("switch", { name: "Murmur" })
      await expect.element(murmurSwitch).toHaveAttribute("aria-checked", "false")
      await murmurSwitch.click()
      await expect.element(murmurSwitch).toHaveAttribute("aria-checked", "true")

      await tab("Addons").click()
      await expect.element(murmurCard()).toBeVisible()
    })
  })

  context("when the person turns Experimental off", () => {
    it("keeps an installed Murmur in Addons until it is uninstalled, then offers no install", async () => {
      await openWorkspace("/?channel=experimental&murmur=installed")
      await showAddons()
      await expect.element(murmurCard()).toBeVisible()

      await tab("About").click()
      const experimental = preferencesDialog().getByRole("switch", { name: "Experimental builds" })
      await expect.element(experimental).toHaveAttribute("aria-checked", "true")
      await experimental.click()
      await expect.element(tab("Experimental")).not.toBeInTheDocument()

      await tab("Addons").click()
      await expect
        .element(murmurCard().getByRole("switch", { name: "Name terminals" }))
        .toHaveAttribute("aria-checked", "true")
      await murmurCard().getByRole("button", { name: "Uninstall" }).click()
      const confirm = page.getByRole("alertdialog", { name: "Uninstall this add-on?" })
      await confirm.getByRole("button", { name: "Uninstall" }).click()

      await expect.element(murmurCard()).not.toBeInTheDocument()
      await expect.element(voiceCard()).toBeVisible()
    })
  })

  context("when murmur is installed", () => {
    it("turns off, and asks before uninstalling, saying what it frees", async () => {
      await openWorkspace("/?murmur=uninstalled")
      await showAddons()
      await murmurCard().getByRole("button", { name: "Install" }).click()
      const enabled = murmurCard().getByRole("switch", { name: "Name terminals" })
      await expect.element(murmurCard().getByText(/Runs on/), { timeout: 10_000 }).toBeVisible()

      await enabled.click()
      await expect.element(enabled).toHaveAttribute("aria-checked", "false")

      await murmurCard().getByRole("button", { name: "Uninstall" }).click()
      const confirm = page.getByRole("alertdialog", { name: "Uninstall this add-on?" })
      await expect.element(confirm.getByText(/freeing 1\.2 GB/)).toBeVisible()
      await confirm.getByRole("button", { name: "Cancel" }).click()
      await expect.element(confirm).not.toBeInTheDocument()

      await murmurCard().getByRole("button", { name: "Uninstall" }).click()
      await confirm.getByRole("button", { name: "Uninstall" }).click()
      await expect.element(murmurCard().getByRole("button", { name: "Install" })).toBeVisible()
      await expect
        .element(murmurCard().getByRole("switch", { name: "Name terminals" }))
        .toHaveAttribute("aria-checked", "false")
    })
  })

  context("when linked to directly", () => {
    it("opens on the Addons tab", async () => {
      await openWorkspace(
        "/projects/storefront/sessions/initial/focus?dialog=preferences&section=addons",
      )
      await expect.element(tab("Addons")).toHaveAttribute("aria-selected", "true")
    })
  })
})

describe("Shortcut list", () => {
  context("on Windows and Linux", () => {
    it("groups modifier shortcuts under Anywhere with Ctrl labels", async () => {
      vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32")
      await openWorkspace()

      await showShortcuts()

      expect(shortcutList("Anywhere")).toEqual([
        "Find a terminal: CtrlShiftK",
        "Recent terminals: CtrlTab",
        "Previous recent terminal: CtrlShiftTab",
        "Toggle Focus view: CtrlShiftEnter",
        "Toggle Zen mode: CtrlShiftZ",
        "New terminal: CtrlShiftT",
        "New session: CtrlShiftN",
        "Toggle Terminals: CtrlShiftE",
        "Toggle Sessions: CtrlShiftS",
        "Toggle Inbox: CtrlShiftB",
        "Toggle Worktrees: CtrlShiftG",
        "Toggle Files: CtrlShiftF",
        "Toggle History: CtrlShiftH",
        "Open preferences: Ctrl,",
        "Navigate the workspace: ShiftEsc",
        "Hold to dictate: CtrlShiftM",
        "Terminal in that direction: CtrlShift↑↓←→",
        "Switch to pinned project: CtrlShift1–9",
      ])
    })

    it("lists the keys that work after Shift+Esc under Navigating", async () => {
      await openWorkspace()

      await showShortcuts()

      expect(shortcutList("Navigating")).toEqual([
        "Terminal in that direction: ↑↓←→",
        "Previous / next view: Shift←→",
        "Back into the terminal: EnterEsc",
        "Rename active terminal: F2",
        "Close active terminal: Delete",
        "Zoom canvas in / out: +−",
        "Fit canvas to all terminals: 0",
      ])
      await expect
        .element(
          preferencesDialog().getByText(
            "These keys work after you press Shift+Esc. They stop when you type, click, or press Enter or Esc.",
          ),
        )
        .toBeVisible()
    })
  })

  context("on macOS", () => {
    it("labels Command shortcuts with ⌘ and keeps Ctrl for recent terminals", async () => {
      // Chromium reports the real platform; stand in for a Mac so the app picks its bindings.
      vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel")
      await openWorkspace()

      await showShortcuts()

      expect(shortcutList("Anywhere")).toEqual([
        "Find a terminal: ⌘K",
        "Recent terminals: CtrlTab",
        "Previous recent terminal: CtrlShiftTab",
        "Toggle Focus view: ⌘Enter",
        "Toggle Zen mode: ⌘ShiftZ",
        "New terminal: ⌘T",
        "New session: ⌘ShiftN",
        "Toggle Terminals: ⌘ShiftE",
        "Toggle Sessions: ⌘ShiftS",
        "Toggle Inbox: ⌘ShiftB",
        "Toggle Worktrees: ⌘ShiftG",
        "Toggle Files: ⌘ShiftF",
        "Toggle History: ⌘ShiftH",
        "Open preferences: ⌘,",
        "Navigate the workspace: ShiftEsc",
        "Hold to dictate: CtrlShiftM",
        "Terminal in that direction: ⌘⌥↑↓←→",
        "Switch to pinned project: ⌘1–9",
      ])
    })
  })
})

describe("View mode preferences", () => {
  context("when a view is turned off", () => {
    it("removes it from the view switcher and keeps that after reopening", async () => {
      await openWorkspace()
      await openAppearance()

      await viewModeChoice("Grid").click()
      await closePreferences()

      await expect.element(view("Grid")).not.toBeInTheDocument()
      await expect.element(view("Canvas")).toBeInTheDocument()

      await reloadWorkspace()
      await expect.element(viewSwitcher().getByRole("radio")).toHaveLength(2)
      await expect.element(view("Grid")).not.toBeInTheDocument()
    })
  })

  context("when the current view is turned off", () => {
    it("moves to the next enabled view", async () => {
      await openWorkspace()
      await openAppearance()

      await viewModeChoice("Focus").click()
      await closePreferences()

      await expect.element(view("Focus")).not.toBeInTheDocument()
      await expect.element(view("Grid")).toBeChecked()
      await expect.element(terminal("Checkout implementation")).toBeVisible()
    })
  })

  context("when only one view is left", () => {
    it("keeps that view from being turned off", async () => {
      await openWorkspace()
      await openAppearance()

      await viewModeChoice("Grid").click()
      await viewModeChoice("Canvas").click()

      await expect.element(viewModeChoice("Focus")).toBeChecked()
      await expect.element(viewModeChoice("Focus")).toBeDisabled()
      await expect.element(viewModeChoice("Grid")).toBeEnabled()
    })
  })
})

describe("Terminal text size preference", () => {
  context("when a larger size is chosen", () => {
    it("enlarges terminal text and keeps it after reopening", async () => {
      await openWorkspace()
      await outputDrawn()
      const initial = outputTextSize()
      await openTerminal()

      await setTextSize(24)
      await expect.element(textSize()).toHaveAttribute("aria-valuetext", "24px")
      await closePreferences()

      await expect.poll(outputTextSize).toBeGreaterThan(initial)

      await reloadWorkspace()
      await expect.poll(outputTextSize).toBeGreaterThan(initial)
      await openTerminal()
      await expect.element(textSize()).toHaveAttribute("aria-valuenow", "24")
    })
  })

  context("when it is stepped", () => {
    it("steps a pixel with − and +, and Reset brings back 13px", async () => {
      await openWorkspace()
      await openTerminal()
      const reset = preferencesDialog().getByRole("button", { name: "Reset text size to 13px" })
      await expect.element(reset).not.toBeInTheDocument()

      await preferencesDialog().getByRole("button", { name: "Larger text" }).click()
      await expect.element(textSize()).toHaveAttribute("aria-valuenow", "14")
      await preferencesDialog().getByRole("button", { name: "Smaller text" }).click()
      await preferencesDialog().getByRole("button", { name: "Smaller text" }).click()
      await expect.element(textSize()).toHaveAttribute("aria-valuenow", "12")
      await reset.click()
      await expect.element(textSize()).toHaveAttribute("aria-valuenow", "13")
      await expect.element(reset).not.toBeInTheDocument()
    })

    it("goes to its ends with Home and End, where − or + stands disabled", async () => {
      await openWorkspace()
      await openTerminal()
      await textSize().click()
      await userEvent.keyboard("{End}")
      await expect.element(textSize()).toHaveAttribute("aria-valuenow", "32")
      await expect
        .element(preferencesDialog().getByRole("button", { name: "Larger text" }))
        .toBeDisabled()
      await userEvent.keyboard("{Home}")
      await expect.element(textSize()).toHaveAttribute("aria-valuenow", "10")
      await expect
        .element(preferencesDialog().getByRole("button", { name: "Smaller text" }))
        .toBeDisabled()
    })
  })
})

describe("Appearance preference", () => {
  afterEach(() => systemScheme(null))

  context("when Dark is chosen", () => {
    it("draws the app dark and keeps it after reopening", async () => {
      await systemScheme("light")
      await openWorkspace()
      expect(pageScheme()).toBe("light")
      await openAppearance()

      await chooseMode("Dark")

      await expect.poll(pageScheme).toBe("dark")
      await closePreferences()
      // As a fresh load finds it: nothing on <html> until the app shows what it saved.
      document.documentElement.removeAttribute("data-scheme")
      await reloadWorkspace()
      expect(document.documentElement.dataset).toMatchObject({ theme: "coolant", scheme: "dark" })
      await expect.poll(pageScheme).toBe("dark")
      await openAppearance()
      await expect.element(modeChoice("Dark")).toBeChecked()
    })
  })

  context("when Light is chosen", () => {
    it("stays light while the system is dark", async () => {
      await systemScheme("dark")
      await openWorkspace()
      await expect.poll(pageScheme).toBe("dark")
      await openAppearance()

      await chooseMode("Light")

      await expect.poll(pageScheme).toBe("light")
    })
  })

  context("when a theme with only a dark scheme is chosen", () => {
    it("disables Mode and keeps the page dark while the system is light", async () => {
      await systemScheme("light")
      await openWorkspace()
      await expect.poll(pageScheme).toBe("light")
      await openAppearance()

      await preferencesDialog().getByRole("combobox", { name: "Theme" }).click()
      await preferencesDialog().getByRole("option", { name: "Phosphor Green" }).click()

      await expect
        .element(preferencesDialog().getByRole("combobox", { name: "Theme" }))
        .toHaveTextContent("Phosphor Green")
      await expect.element(modeChoice("Light")).toBeDisabled()
      await expect.element(modeChoice("Dark")).toBeChecked()
      await expect
        .element(preferencesDialog().getByRole("group", { name: "Mode" }))
        .toHaveAccessibleDescription("Phosphor Green comes only in dark.")
      await expect.poll(pageScheme).toBe("dark")
      expect(document.documentElement.dataset.theme).toBe("phosphor-green")
    })

    it("keeps the theme after reloading and gives Coolant its mode back", async () => {
      await systemScheme("light")
      await openWorkspace()
      await openAppearance()
      await chooseMode("Light")
      await preferencesDialog().getByRole("combobox", { name: "Theme" }).click()
      await preferencesDialog().getByRole("option", { name: "Phosphor Green" }).click()
      await expect.poll(pageScheme).toBe("dark")
      await closePreferences()

      // As a fresh load finds it: nothing on <html> until the app shows what it saved.
      document.documentElement.removeAttribute("data-theme")
      document.documentElement.removeAttribute("data-scheme")
      await reloadWorkspace()
      expect(document.documentElement.dataset).toMatchObject({
        theme: "phosphor-green",
        scheme: "dark",
      })
      await openAppearance()

      await preferencesDialog().getByRole("combobox", { name: "Theme" }).click()
      await preferencesDialog().getByRole("option", { name: "Coolant" }).click()

      await expect.poll(pageScheme).toBe("light")
      await expect.element(modeChoice("Light")).toBeChecked()
    })
  })

  context("when the saved theme is one the app does not know", () => {
    it("draws and lists Coolant, and keeps the saved id", async () => {
      await systemScheme("light")
      await openWorkspace()
      await openAppearance()

      const saved = JSON.parse(localStorage.getItem("novadeck.preferences") ?? "{}")
      saveFromAnotherWindow("novadeck.preferences", {
        ...saved,
        appearance: { theme: "ember", scheme: "light" },
      })

      await expect
        .element(preferencesDialog().getByRole("combobox", { name: "Theme" }))
        .toHaveTextContent("Coolant")
      expect(JSON.parse(localStorage.getItem("novadeck.preferences")!).appearance.theme).toBe(
        "ember",
      )
    })

    it("saves Coolant when the person picks it", async () => {
      await systemScheme("light")
      await openWorkspace()
      await openAppearance()
      const saved = JSON.parse(localStorage.getItem("novadeck.preferences") ?? "{}")
      saveFromAnotherWindow("novadeck.preferences", {
        ...saved,
        appearance: { theme: "ember", scheme: "light" },
      })
      await expect
        .element(preferencesDialog().getByRole("combobox", { name: "Theme" }))
        .toHaveTextContent("Coolant")

      await preferencesDialog().getByRole("combobox", { name: "Theme" }).click()
      await preferencesDialog().getByRole("option", { name: "Coolant" }).click()

      await expect
        .poll(() => JSON.parse(localStorage.getItem("novadeck.preferences")!).appearance.theme)
        .toBe("coolant")
    })
  })

  context("when following the system", () => {
    it("changes with the system's scheme while the app is open", async () => {
      await systemScheme("light")
      await openWorkspace()
      expect(pageScheme()).toBe("light")

      await systemScheme("dark")
      await expect.poll(pageScheme).toBe("dark")

      await systemScheme("light")
      await expect.poll(pageScheme).toBe("light")
    })
  })

  context("when another window chooses a mode", () => {
    it("draws this window in it too and shows the choice", async () => {
      await systemScheme("light")
      await openWorkspace()
      await openAppearance()
      await expect.element(modeChoice("System")).toBeChecked()

      const saved = JSON.parse(localStorage.getItem("novadeck.preferences") ?? "{}")
      saveFromAnotherWindow("novadeck.preferences", {
        ...saved,
        appearance: { theme: "coolant", scheme: "dark" },
      })

      await expect.poll(pageScheme).toBe("dark")
      await expect.element(modeChoice("Dark")).toBeChecked()
    })
  })

  context("on the Appearance tab", () => {
    it("holds the theme, the mode and the layout, and leaves the text to Terminal", async () => {
      await openWorkspace()
      await openAppearance()

      const appearance = preferencesDialog().getByRole("tabpanel", { name: "Appearance" })
      await expect
        .element(appearance.getByRole("combobox", { name: "Theme" }))
        .toHaveTextContent("Coolant")
      await expect.element(modeChoice("System")).toBeChecked()
      await expect.element(viewModeChoice("Focus")).toBeChecked()
      await expect.element(viewModeChoice("Grid")).toBeChecked()
      await expect.element(viewModeChoice("Canvas")).toBeChecked()
      await expect
        .element(appearance.getByRole("spinbutton", { name: "Text size" }))
        .not.toBeInTheDocument()
      await tab("Terminal").click()
      await expect.element(textSize()).toHaveAttribute("aria-valuenow", "13")
      await expect
        .element(preferencesDialog().getByRole("switch", { name: "Ligatures" }))
        .toBeVisible()
      await expect
        .element(preferencesDialog().getByRole("combobox", { name: "Theme" }))
        .not.toBeInTheDocument()
    })
  })

  describe("the bell", () => {
    const sound = () => preferencesDialog().getByRole("combobox", { name: "Bell" })
    const savedChoice = () =>
      JSON.parse(localStorage.getItem("novadeck.preferences") ?? "{}").soundChoice

    it("follows the theme until another sound is chosen, which it keeps", async () => {
      await openWorkspace("/?desktop=on")
      await openAppearance()
      await preferencesDialog().getByRole("combobox", { name: "Theme" }).click()
      await preferencesDialog().getByRole("option", { name: "Phosphor Amber" }).click()
      await tab("Notifications").click()
      await expect.element(sound()).toHaveTextContent("Theme's bell (Afterglow)")

      await sound().click()
      // The theme's own first, then every sound, by name.
      await expect
        .poll(() =>
          preferencesDialog()
            .getByRole("option")
            .elements()
            .map((option) => option.textContent),
        )
        .toEqual(["Theme's bell (Afterglow)", "Felt", "Afterglow", "Settle", "Beam"])
      await preferencesDialog().getByRole("option", { name: "Beam" }).click()
      await expect.element(sound()).toHaveTextContent("Beam")
      await expect.poll(savedChoice).toBe("beam")
      await closePreferences()
      await openNotifications()
      await expect.element(sound()).toHaveTextContent("Beam")
    })

    it("plays a sound as it is picked", async () => {
      const played: string[] = []
      const play = HTMLMediaElement.prototype.play
      HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
        played.push(this.src)
        return Promise.resolve()
      }
      try {
        await openWorkspace("/?desktop=on")
        await openNotifications()

        await sound().click()
        await preferencesDialog().getByRole("option", { name: "Settle" }).click()
        await expect.poll(() => played).toHaveLength(1)
        expect(played[0]).toContain("settle")
      } finally {
        HTMLMediaElement.prototype.play = play
      }
    })

    const soundSwitch = () => preferencesDialog().getByRole("switch", { name: "Ring the bell" })

    it("is set where the app shows desktop notifications, its sound and volume only while it rings", async () => {
      await openWorkspace("/?desktop=on")
      await openNotifications()
      const volume = () => preferencesDialog().getByRole("radiogroup", { name: "Volume" })

      await expect.element(soundSwitch()).toBeChecked()
      await expect.element(sound()).toBeVisible()
      await expect.element(volume()).toBeVisible()
      await soundSwitch().click()
      await expect.element(soundSwitch()).not.toBeChecked()
      await expect.element(sound()).not.toBeInTheDocument()
      await expect.element(volume()).not.toBeInTheDocument()
      await soundSwitch().click()
      await expect.element(volume()).toBeVisible()
    })

    it("keeps the volume level it is set to, and plays the bell at it as it is picked", async () => {
      const played: number[] = []
      const play = HTMLMediaElement.prototype.play
      HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
        played.push(this.volume)
        return Promise.resolve()
      }
      try {
        await openWorkspace("/?desktop=on")
        await openNotifications()

        await expect.element(volumeLevel("Normal")).toBeChecked()
        // The segment's words take the click; its radio input is hidden behind them.
        await preferencesDialog()
          .getByRole("radiogroup", { name: "Volume" })
          .getByText("Quiet")
          .click()
        await expect.element(volumeLevel("Quiet")).toBeChecked()
        await expect.poll(() => played.length).toBe(1)
        expect(played[0]).toBeLessThan(0.6)
        // The chosen level plays again on a click, once.
        await preferencesDialog()
          .getByRole("radiogroup", { name: "Volume" })
          .getByText("Quiet")
          .click()
        await expect.poll(() => played.length).toBe(2)
        await expectStaysTrue(() => played.length === 2, "the chosen level plays once")
        await closePreferences()
        await openNotifications()
        await expect.element(volumeLevel("Quiet")).toBeChecked()
      } finally {
        HTMLMediaElement.prototype.play = play
      }
    })

    it("is left out where the app shows no desktop notifications", async () => {
      await openWorkspace()
      await openNotifications()

      await expect
        .element(preferencesDialog().getByRole("switch", { name: "When an agent needs you" }))
        .toBeVisible()
      await expect.element(soundSwitch()).not.toBeInTheDocument()
      await expectStaysAbsent(soundSwitch())
      await expect
        .element(preferencesDialog().getByRole("combobox", { name: "Bell" }))
        .not.toBeInTheDocument()
    })
  })
})

describe("Preferences' tabs in a narrow window", () => {
  context("when they are wider than the dialog", () => {
    it("scroll in their own list, keep the last tab in view and the focus ring whole", async () => {
      onTestFinished(() => page.viewport(1440, 900))
      await openWorkspace()
      await openPreferences()
      await page.viewport(400, 800)
      const dialog = preferencesDialog().element()
      const list = dialog.querySelector<HTMLElement>(".preferences-tabs")!
      expect(list.scrollWidth).toBeGreaterThan(list.clientWidth)

      const last = preferencesDialog().getByRole("tab").last()
      await last.click()
      await expect.element(last).toHaveAttribute("aria-selected", "true")
      // The list scrolled to it; the dialog and its body stayed put.
      expect(dialog.scrollLeft).toBe(0)
      expect(dialog.scrollWidth).toBe(dialog.clientWidth)
      const panels = dialog.querySelector<HTMLElement>(".preferences-panels")!
      expect(panels.scrollWidth).toBeLessThanOrEqual(panels.clientWidth)
      const box = list.getBoundingClientRect()
      const at = last.element().getBoundingClientRect()
      expect(at.left).toBeGreaterThanOrEqual(box.left)
      expect(at.right).toBeLessThanOrEqual(box.right)

      // A tab focused from the keyboard draws its whole ring inside the list's box: the
      // scrolling list clips whatever the ring draws beyond its padding.
      await userEvent.keyboard("{Shift>}{Tab}{/Shift}")
      await userEvent.keyboard("{Tab}")
      last.element().focus()
      const style = getComputedStyle(last.element())
      expect(style.outlineStyle).toBe("solid")
      const ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset)
      const tabBox = last.element().getBoundingClientRect()
      expect(tabBox.top - ring).toBeGreaterThanOrEqual(box.top)
      expect(tabBox.bottom + ring).toBeLessThanOrEqual(box.bottom)
      expect(tabBox.right + ring).toBeLessThanOrEqual(box.right)
    })
  })
})

describe("Terminal's text sample", () => {
  context("when the largest text size is chosen in the smallest desktop window", () => {
    it("clips inside the page, which keeps every control in view", async () => {
      onTestFinished(() => page.viewport(1440, 900))
      await page.viewport(760, 800)
      await openWorkspace()
      await openTerminal()

      await textSize().click()
      await userEvent.keyboard("{End}")
      const panels = preferencesDialog()
        .element()
        .querySelector<HTMLElement>(".preferences-panels")!
      await expect.poll(() => panels.scrollWidth).toBeLessThanOrEqual(panels.clientWidth)
      const box = panels.getBoundingClientRect()
      const ligatures = preferencesDialog().getByRole("switch", { name: "Ligatures" })
      expect(ligatures.element().getBoundingClientRect().right).toBeLessThanOrEqual(box.right)
    })
  })
})

describe("Preferences' menu at the narrow layout's edge", () => {
  context("when the window is exactly as wide as the menu still stands down the side", () => {
    it("moves between pages with the arrow keys that run along it", async () => {
      onTestFinished(() => page.viewport(1440, 900))
      await page.viewport(640, 800)
      await openWorkspace()
      await openAppearance()
      const list = preferencesDialog().element().querySelector<HTMLElement>(".preferences-tabs")!
      // The menu still stands down the side here, the page beside it.
      expect(getComputedStyle(list).flexDirection).toBe("column")
      const main = preferencesDialog().element().querySelector<HTMLElement>(".preferences-main")!
      expect(getComputedStyle(main).borderTopWidth).toBe("0px")
      expect(getComputedStyle(main).borderLeftWidth).not.toBe("0px")

      tab("Appearance").element().focus()
      await userEvent.keyboard("{ArrowDown}")
      await expect.element(tab("Terminal")).toHaveAttribute("aria-selected", "true")
    })

    it("runs the menu along the top one pixel narrower, its keys with it", async () => {
      onTestFinished(() => page.viewport(1440, 900))
      await page.viewport(639, 800)
      await openWorkspace()
      await openAppearance()
      const list = preferencesDialog().element().querySelector<HTMLElement>(".preferences-tabs")!
      expect(getComputedStyle(list).flexDirection).toBe("row")

      tab("Appearance").element().focus()
      await userEvent.keyboard("{ArrowRight}")
      await expect.element(tab("Terminal")).toHaveAttribute("aria-selected", "true")
    })
  })
})

describe("Preferences on a phone", () => {
  // Every page in one scroll, each under its own title.
  const pages = () =>
    preferencesDialog().element().querySelector<HTMLElement>(".preferences-panels")!
  const pageTop = (name: string): number => {
    const heading = preferencesDialog().getByRole("heading", { name, exact: true }).element()
    const section = heading.closest("section[aria-labelledby]")!
    return section.getBoundingClientRect().top - pages().getBoundingClientRect().top
  }

  context("when Preferences opens on a page", () => {
    it("takes the whole screen, its close button beside its title", async () => {
      onTestFinished(() => page.viewport(1440, 900))
      await page.viewport(390, 800)
      await openWorkspace()
      await openAppearance()
      const box = preferencesDialog().element().getBoundingClientRect()
      expect([box.left, box.top, box.width, box.height]).toEqual([0, 0, 390, 800])
      const title = preferencesDialog().getByRole("heading", { name: "Preferences" }).element()
      const close = preferencesDialog().getByRole("button", { name: "Close preferences" })
      const { top, bottom } = title.getBoundingClientRect()
      const middle = close.element().getBoundingClientRect()
      expect(middle.top + middle.height / 2).toBeGreaterThan(top)
      expect(middle.top + middle.height / 2).toBeLessThan(bottom)

      await close.click()
      await expect.element(preferencesDialog()).not.toBeInTheDocument()
    })

    it("shows every page in one scroll, scrolled to the page the address names", async () => {
      onTestFinished(() => page.viewport(1440, 900))
      await page.viewport(390, 800)
      await openWorkspace(
        "/projects/storefront/sessions/initial/focus?dialog=preferences&section=shortcuts",
      )
      await expect.element(tab("Shortcuts")).toHaveAttribute("aria-selected", "true")
      await expect.poll(() => Math.abs(Math.round(pageTop("Shortcuts")))).toBe(0)
      for (const name of ["Appearance", "Terminal", "Notifications"]) {
        expect(
          preferencesDialog().getByRole("heading", { name, exact: true }).query(),
        ).not.toBeNull()
      }
      // Each tab controls its page in the scroll.
      const controlled = tab("Terminal").element().getAttribute("aria-controls")!
      expect(
        document
          .getElementById(controlled)
          ?.contains(
            preferencesDialog().getByRole("heading", { name: "Terminal", exact: true }).element(),
          ),
      ).toBe(true)
    })
  })

  context("when the person jumps to a setting from search", () => {
    it("marks the page the setting is on, though the setting stops below its top", async () => {
      onTestFinished(() => page.viewport(1440, 900))
      await page.viewport(390, 800)
      await openWorkspace()
      await openPreferences()
      await preferencesDialog().getByRole("searchbox", { name: "Search preferences" }).fill("Theme")
      await preferencesDialog()
        .getByRole("button", { name: /^Theme/ })
        .first()
        .click()
      await expect
        .element(preferencesDialog().getByRole("combobox", { name: "Theme" }))
        .toBeVisible()
      await expectStaysTrue(
        () => tab("Appearance").element().getAttribute("aria-selected") === "true",
        "Appearance stays marked once the scroll to Theme ends",
        { ms: 600 },
      )
    })
  })

  context("when the person scrolls the pages", () => {
    it("marks the page scrolled to in the menu", async () => {
      onTestFinished(() => page.viewport(1440, 900))
      await page.viewport(390, 800)
      await openWorkspace()
      await openAppearance()
      await expect.poll(() => Math.abs(Math.round(pageTop("Appearance")))).toBe(0)
      // The person's own scroll, by a wheel, as a finger or the keys would.
      pages().dispatchEvent(new WheelEvent("wheel", { deltaY: 100, bubbles: true }))
      pages().scrollBy({ top: pageTop("Terminal") + 10 })
      await expect.element(tab("Terminal")).toHaveAttribute("aria-selected", "true")
      await expect.element(tab("Appearance")).toHaveAttribute("aria-selected", "false")
    })
  })

  context("when the person picks a page in the menu", () => {
    it("scrolls to that page", async () => {
      onTestFinished(() => page.viewport(1440, 900))
      await page.viewport(390, 800)
      await openWorkspace()
      await openAppearance()
      await tab("Notifications").click()
      await expect.poll(() => Math.abs(Math.round(pageTop("Notifications")))).toBe(0)
      await expect.element(tab("Notifications")).toHaveAttribute("aria-selected", "true")
    })
  })

  context("on a computer's window", () => {
    it("shows one page at a time", async () => {
      await openWorkspace()
      await openAppearance()
      expect(
        preferencesDialog().getByRole("heading", { name: "Terminal", exact: true }).query(),
      ).toBeNull()
    })
  })
})

describe("Scale preference", () => {
  const scaleSelect = () => preferencesDialog().getByRole("combobox", { name: "Scale" })

  it("is offered only where the app can scale its windows", async () => {
    await openWorkspace()
    await openAppearance()
    await expect.element(preferencesDialog().getByRole("combobox", { name: "Theme" })).toBeVisible()
    expect(scaleSelect().query()).toBeNull()
  })

  context("in the desktop app", () => {
    it("tells the window each scale chosen, and keeps it after reopening", async () => {
      await openWorkspace("/?scale=desktop")
      expect(scalesShown.at(-1)).toBe(1)
      await openAppearance()
      await expect.element(scaleSelect()).toHaveTextContent("100%")

      await scaleSelect().click()
      await Promise.all(
        ["80%", "90%", "100%", "110%", "125%", "150%", "175%", "200%"].map((name) =>
          expect.element(preferencesDialog().getByRole("option", { name })).toBeVisible(),
        ),
      )
      await preferencesDialog().getByRole("option", { name: "200%" }).click()
      await expect.element(scaleSelect()).toHaveTextContent("200%")
      expect(scalesShown.at(-1)).toBe(2)
      expect(JSON.parse(localStorage.getItem("novadeck.preferences")!).appScale).toBe(200)

      await cleanup()
      await openWorkspace("/?scale=desktop")
      await openAppearance()
      await expect.element(scaleSelect()).toHaveTextContent("200%")
      await expect.poll(() => scalesShown.at(-1)).toBe(2)
    })
  })
})
