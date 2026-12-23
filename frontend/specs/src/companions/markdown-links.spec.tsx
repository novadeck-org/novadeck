import { itemIdOf } from "@novadeck/core/items"
import { markdownSamples } from "@novadeck/demo/showcase/markdown-samples"
import { vi } from "vitest"

import { buildStudioShows } from "../support/backend"
import { companionPane, openShowcase } from "../support/companions"
import { describe, expect, it } from "../test"

// Each test's guide is an item of its own, as one shown before opens where it was scrolled to.
let guides = 0
const guide = () => {
  const { linked } = markdownSamples
  guides += 1
  return { ...linked, item: { ...linked.item, id: itemIdOf(`guide-${guides}`) } }
}

const open = async () => {
  await openShowcase("focus")
  buildStudioShows(guide())
  const pane = companionPane("Build Studio")
  await expect.element(pane.getByRole("tab", { name: "guide.md" })).toBeVisible()
  await expect.element(pane.getByRole("link", { name: "Shots & takes" })).toBeVisible()
  return pane
}

describe("A Markdown file an agent shows with links in it", () => {
  it("reads each link as its words, and a table's cells formatted", async () => {
    const pane = await open()
    const text = () => pane.element().querySelector(".cm-content")!.textContent
    expect(text()).toContain("Install with pnpm install, once")
    expect(text()).not.toMatch(/\]\(|\*\*|\]\[/)
  })

  it("scrolls to the section a contents table links to", async () => {
    const pane = await open()
    const heading = () =>
      [...pane.element().querySelectorAll<HTMLElement>(".cm-md-h2")].find((line) =>
        line.textContent.includes("Shots & takes"),
      )
    await pane.getByRole("link", { name: "Shots & takes" }).click()
    await expect
      .poll(() => {
        const at = heading()?.getBoundingClientRect().top
        return at === undefined ? Infinity : at - pane.element().getBoundingClientRect().top
      })
      .toBeLessThan(160)
  })

  it("opens another file it links to in a tab of its own", async () => {
    const pane = await open()
    const voice = pane.getByRole("tab", { name: "brand-voice.md" })
    await expect.element(voice).toHaveAttribute("aria-selected", "false")
    await pane.getByRole("link", { name: "the brand voice" }).click()
    await expect.element(voice).toHaveAttribute("aria-selected", "true")
    await expect.element(pane.getByRole("tab", { name: "guide.md" })).toBeVisible()
  })

  it("says so when a file it links to can't be opened", async () => {
    const pane = await open()
    await pane.getByRole("link", { name: "the sheet" }).first().click()
    await expect.element(pane.getByRole("alert")).toHaveTextContent("sheet.md couldn't be opened.")
  })

  it("opens a web page in the browser", async () => {
    const opened = vi.spyOn(window, "open").mockReturnValue(null)
    const pane = await open()
    await pane.getByRole("link", { name: "the whole story" }).click()
    expect(opened).toHaveBeenCalledWith(
      "https://example.com/story",
      "_blank",
      "noopener,noreferrer",
    )
    opened.mockRestore()
  })
})
