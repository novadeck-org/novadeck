import { farPicture, markdownSamples, sheetAgain } from "@novadeck/demo/showcase/markdown-samples"

import { buildStudioShows } from "../support/backend"
import { companionPane, openShowcase } from "../support/companions"
import { describe, expect, it } from "../test"

const open = async () => {
  await openShowcase("focus")
  buildStudioShows(markdownSamples.shown)
  const pane = companionPane("Build Studio")
  await expect.element(pane.getByRole("tab", { name: "sheet.md" })).toBeVisible()
  return pane
}

describe("A Markdown file an agent shows with pictures in it", () => {
  it("draws each picture in its place, beside it or by an absolute path", async () => {
    const pane = await open()
    for (const name of ["X1 load", "X1 started", "X1 playing", "The sun"])
      // eslint-disable-next-line no-await-in-loop -- One picture after another.
      await expect.element(pane.getByRole("img", { name })).toBeVisible()
    const load = pane.getByRole("img", { name: "X1 load" }).element() as HTMLImageElement
    await expect.poll(() => load.naturalWidth).toBeGreaterThan(0)
    // Its text is gone from the document: only the picture reads.
    expect(pane.getByText("X1/load.svg").query()).toBeNull()
    expect(pane.getByText(farPicture).query()).toBeNull()
  })

  it("shows the words of a picture on the web, and of one not saved", async () => {
    const pane = await open()
    await expect.element(pane.getByText("A chart on the web", { exact: true })).toBeVisible()
    await expect.element(pane.getByText("X2 load", { exact: true })).toBeVisible()
    expect(pane.getByRole("img", { name: "X2 load" }).query()).toBeNull()
  })

  it("draws a picture again as it is saved again, leaving the others", async () => {
    const pane = await open()
    const load = () => pane.getByRole("img", { name: "X1 load" }).element() as HTMLImageElement
    const started = () =>
      pane.getByRole("img", { name: "X1 started" }).element() as HTMLImageElement
    await expect.poll(() => load().naturalWidth).toBeGreaterThan(0)
    const before = { load: load().src, started: started() }
    buildStudioShows(sheetAgain("resaved-1", "#f1d3a1"))
    await expect.poll(() => load().src, { timeout: 5000 }).not.toBe(before.load)
    expect(started()).toBe(before.started)
  })

  it("shows the picture's text once switched to the source", async () => {
    const pane = await open()
    await expect.element(pane.getByRole("img", { name: "X1 load" })).toBeVisible()
    await pane.getByRole("button", { name: "Show source" }).click()
    await expect
      .poll(() => pane.element().querySelector(".code-viewer")?.textContent)
      .toContain("![X1 load](X1/load.svg)")
  })
})
