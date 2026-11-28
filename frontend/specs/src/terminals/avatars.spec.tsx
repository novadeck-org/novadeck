import { clickBackground, settled } from "../support/canvas"
import { chooseView, openWorkspace, press, terminal, terminalTab } from "../support/workspace"
import { context, describe, expect, it } from "../test"

// Agent avatars: each terminal's critter, the avatar Messages draws, in its program's place in
// its tab and window header, Canvas's included.

const name = "Checkout implementation"

/** Opens the agents demo, at `address`, with Agent avatars switched on. */
const openWithAvatars = async (address = "/?demo=agents"): Promise<void> => {
  localStorage.setItem("novadeck.preferences", JSON.stringify({ agentAvatars: true }))
  await openWorkspace(address)
  await expect.element(terminalTab(name)).toBeVisible()
}

const avatarIn = (element: Element, selector = ".message-av"): HTMLElement | null =>
  element.querySelector<HTMLElement>(selector)

const headerAvatar = (): HTMLElement =>
  avatarIn(terminal(name).element(), ".terminal-switch .message-av")!

// The Canvas's zoom, from the window's size on screen against its own.
const zoom = (): number => {
  const element = terminal(name).element() as HTMLElement
  return element.getBoundingClientRect().width / element.offsetWidth
}

/** Presses a zoom key, one step after another, until the zoom has passed `target`. */
const zoomPast = async (key: "+" | "-", target: number): Promise<void> => {
  for (let step = 0; step < 12; step++) {
    // eslint-disable-next-line no-await-in-loop -- Each step reads the zoom the last one left.
    const now = await settled(zoom)
    if (key === "+" ? now >= target : now <= target) return
    // eslint-disable-next-line no-await-in-loop -- One zoom step after another.
    await press(key)
  }
}

describe("agent avatars", () => {
  context("when switched on", () => {
    it("puts the terminal's critter in its tab and window header", async () => {
      await openWithAvatars()

      await expect.poll(() => avatarIn(terminalTab(name).element())).not.toBeNull()
      await expect
        .poll(() => avatarIn(terminal(name).element(), ".terminal-switch .message-av"))
        .not.toBeNull()
      // Its slot widens to the critter's 24px, so the name moves over rather than under it.
      const slot = terminalTab(name).element().querySelector(".sidebar-item-icon")!
      expect(slot.getBoundingClientRect().width).toBe(24)
      // It stands as Messages draws it: Dev server runs no agent, so its critter is dim.
      expect(avatarIn(terminalTab("Dev server").element())?.dataset.live).toBe("gone")
    })
  })

  context("in an app that follows experimental builds", () => {
    it("shows them all the same", async () => {
      await openWithAvatars("/?demo=agents&channel=experimental")

      await expect.poll(() => avatarIn(terminalTab(name).element())).not.toBeNull()
    })
  })

  context("when switched off", () => {
    it("keeps the program's icon", async () => {
      await openWorkspace("/?demo=agents")
      await expect.element(terminalTab(name)).toBeVisible()

      expect(avatarIn(terminalTab(name).element())).toBeNull()
      expect(avatarIn(terminal(name).element(), ".terminal-switch .message-av")).toBeNull()
    })
  })

  context("on Canvas", () => {
    it("keeps the critter in its header as it zooms out, beside the title", async () => {
      await openWithAvatars()
      await chooseView("Canvas")
      await expect.element(terminal(name)).toBeVisible()
      await clickBackground({ x: 150, y: 100 })
      await zoomPast("-", 0.2)

      const critter = await settled(
        () => headerAvatar().getBoundingClientRect().toJSON() as DOMRect,
      )
      const frame = terminal(name).element().getBoundingClientRect()
      const title = terminal(name).element().querySelector("[data-terminal-name]")!
      expect(critter.left).toBeGreaterThanOrEqual(frame.left)
      expect(critter.top).toBeGreaterThanOrEqual(frame.top)
      expect(critter.right).toBeLessThanOrEqual(title.getBoundingClientRect().left)
    })
  })
})
