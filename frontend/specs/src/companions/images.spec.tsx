import { userEvent } from "vitest/browser"

import { buildStudioShows } from "../support/backend"
import { companionPane, openShowcase, taskbarIcon } from "../support/companions"
import { describe, expect, it } from "../test"

describe("Images read in parts", () => {
  it("draws a JPEG XR tile, its quick look and the image in its own tab", async () => {
    await openShowcase()
    await taskbarIcon("Dev server", "render").click()
    const pane = companionPane("Dev server")
    const tile = pane.getByRole("button", { name: /landscape.jxr/ })
    await tile.click()
    await expect.poll(() => tile.element().querySelector("img")?.naturalWidth).toBe(96)
    await userEvent.keyboard(" ")
    const look = pane.getByRole("dialog", { name: "Quick look at landscape.jxr" })
    await expect.element(look.getByText(/96 × 64/)).toBeVisible()
    await userEvent.keyboard("{Enter}")
    const image = pane.getByRole("img", { name: "landscape.jxr" })
    await expect.element(image).toBeVisible()
    await expect.poll(() => (image.element() as HTMLImageElement).naturalWidth).toBe(96)
    // The sample's sun is gold. Check a pixel as well as the decoder's reported size.
    const context = new OffscreenCanvas(96, 64).getContext("2d")!
    context.drawImage(image.element() as HTMLImageElement, 0, 0)
    const sun = context.getImageData(67, 18, 1, 1).data
    expect(sun[0]).toBeGreaterThan(220)
    expect(sun[2]).toBeLessThan(140)
  })

  it("reports a broken JPEG XR without leaving a busy pane", async () => {
    await openShowcase()
    buildStudioShows({
      item: {
        id: "bad-tile",
        kind: "image",
        name: "broken.jxr",
        path: "/tmp/broken.jxr",
        detail: "JPEG XR",
        url: null,
        lines: null,
        secret: false,
      },
      content: {
        state: "ready",
        stamp: "1",
        content: { kind: "image", mime: "image/jxr", size: 4 },
      },
      file: { read: async () => new Uint8Array([0x49, 0x49, 0xbc, 0x01]) },
    })
    await expect
      .element(companionPane("Build Studio").getByRole("alert"))
      .toHaveTextContent("broken.jxr couldn't be previewed.")
  })

  it("loads a PNG over 8 MiB at its original resolution and zooms to 100%", async () => {
    // Noise keeps even a losslessly compressed PNG larger than the inline limit.
    const canvas = new OffscreenCanvas(2048, 1536)
    const context = canvas.getContext("2d")!
    const pixels = context.createImageData(canvas.width, canvas.height)
    for (let i = 0; i < pixels.data.length; i += 65536)
      crypto.getRandomValues(pixels.data.subarray(i, i + 65536))
    context.putImageData(pixels, 0, 0)
    const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer())
    expect(bytes.length).toBeGreaterThan(8 * 1024 * 1024)
    await openShowcase()
    buildStudioShows({
      item: {
        id: "large-png",
        kind: "image",
        name: "render.png",
        path: "/tmp/render.png",
        detail: "PNG",
        url: null,
        lines: null,
        secret: false,
      },
      content: {
        state: "ready",
        stamp: "1",
        content: { kind: "image", mime: "image/png", size: bytes.length },
      },
      file: { read: async () => bytes },
    })
    const pane = companionPane("Build Studio")
    const image = pane.getByRole("img", { name: "render.png" })
    await expect.element(image).toBeVisible()
    await expect.poll(() => (image.element() as HTMLImageElement).naturalWidth).toBe(2048)
    await pane.getByRole("region", { name: "render.png" }).dblClick()
    await expect
      .element(pane.getByRole("button", { name: "Zoomed to 100%. Back to fit" }))
      .toBeVisible()
  })
})
