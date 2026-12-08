import { expect } from "vitest"
import { page, type Locator } from "vitest/browser"

import { draftOf, isMac, press, sidebarPanel, typeInto } from "./workspace"

// Vocabulary for projects, saved sessions, and navigation through the address bar.

export const workspaceSwitcher = (): Locator =>
  page.getByRole("button", { name: "Switch workspace", exact: true })

/** Chooses a project from the Switch workspace menu, e.g. `switchProject("api-service")`. */
export const switchProject = async (name: string): Promise<void> => {
  await workspaceSwitcher().click()
  await page
    .getByRole("dialog", { name: "Switch workspace" })
    .getByRole("button", { name: new RegExp(`^${name} `) })
    .click()
  await expect.element(workspaceSwitcher()).toHaveTextContent(name)
}

/** The names of the projects in the open Switch workspace menu, top to bottom. */
export const listedProjects = (): string[] =>
  page
    .getByRole("dialog", { name: "Switch workspace" })
    .getByRole("button", { name: /~\// })
    .elements()
    .map((row) => row.querySelector("strong")!.textContent!.trim())

export const savedSessions = (): Locator => page.getByRole("list", { name: "Saved sessions" })

/** A session's entry in the Sessions sidebar. */
export const savedSession = (name: string): Locator =>
  savedSessions().getByRole("button", { name: `Open ${name}`, exact: true })

/** Picks a session in the Sessions sidebar, which then turns to the session's terminals. */
export const pickSession = async (name: string): Promise<void> => {
  await savedSession(name).click()
  await expect.element(page.getByRole("complementary")).toHaveAccessibleName("Terminals")
}

const currentEntry = (): Element | undefined =>
  savedSessions()
    .getByRole("button")
    .elements()
    .find((entry) => entry.getAttribute("aria-current") === "true")

/** The name of the session marked current in the Sessions sidebar. */
export const currentSessionName = async (): Promise<string> => {
  await expect.poll(currentEntry).toBeDefined()
  return currentEntry()!
    .getAttribute("aria-label")!
    .replace(/^Open /, "")
}

/**
 * The name of a session just created while `original` was current: waits until the
 * Sessions sidebar marks a different entry current.
 */
export const newSessionName = async (original: string): Promise<string> => {
  await expect.poll(currentSessionName).not.toBe(original)
  return currentSessionName()
}

/** Checks the Sessions sidebar marks `name` current, turning the sidebar to it first. */
export const expectCurrentSession = async (name: string): Promise<void> => {
  // A session picked there turns the sidebar to its terminals.
  if (!savedSessions().query()) await sidebarPanel("Sessions").click()
  await expect.element(savedSession(name)).toHaveAttribute("aria-current", "true")
}

export const emptyWorkspace = (): Locator =>
  page.getByRole("heading", { name: "No terminals open" })

/** Presses the new-session shortcut: Cmd+Shift+N on macOS, Ctrl+Shift+N elsewhere. */
export const pressNewSession = (): Promise<void> => {
  const modifier = isMac() ? "Meta" : "Control"
  return press(`{${modifier}>}{Shift>}N{/Shift}{/${modifier}}`)
}

/** Types a command into a terminal and runs it. */
export const run = async (name: string, command: string): Promise<void> => {
  await typeInto(name, command)
  await press("{Enter}")
  await expect.poll(() => draftOf(name)).toBe("")
}

/** The current address as a workspace route, e.g. `/projects/storefront/sessions/initial/focus?terminal=01`. */
export const currentRoute = (): string => window.location.hash.replace(/^#/, "")

/** Follows a link inside the running app, as when a person edits the address bar. */
export const visit = (route: string): void => {
  window.location.hash = route
}
