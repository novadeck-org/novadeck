import { render } from "@novadeck/test-kit/render"
import { act, createElement, StrictMode } from "react"
import { afterEach, vi } from "vitest"

import { describe, expect, it } from "../test"
import { FrameMissing } from "./FrameMissing"

// A pane over the tunnel whose relay has no frame for its viewer: its files to download.

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

const button = (container: HTMLElement, name: string): HTMLButtonElement =>
  [...container.querySelectorAll("button")].find((each) => each.textContent === name)!

// What each press saved: the name, the bytes, and whether its address was still live then.
const saves = () => {
  const saved: { name: string; bytes: Blob; live: boolean }[] = []
  const blobs = new Map<string, Blob>()
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    const url = `blob:${blobs.size + 1}`
    blobs.set(url, blob as Blob)
    return url
  })
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => void blobs.delete(url))
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    const url = this.getAttribute("href")!
    saved.push({ name: this.download, bytes: blobs.get(url)!, live: blobs.has(url) })
  })
  return { saved, blobs }
}

describe("a pane whose relay has no frame for it", () => {
  it("saves its file by its name, at an address live when pressed, in StrictMode too", () => {
    vi.useFakeTimers()
    const { saved, blobs } = saves()
    const bytes = new Blob(["%PDF-1.4"])
    const { container } = render(
      createElement(
        StrictMode,
        null,
        createElement(FrameMissing, { name: "report.pdf", files: [{ name: "report.pdf", bytes }] }),
      ),
    )
    act(() => button(container, "Download").click())
    expect(saved).toEqual([{ name: "report.pdf", bytes, live: true }])
    // Let go of once the download has started.
    vi.advanceTimersByTime(60_000)
    expect(blobs.size).toBe(0)
  })

  it("offers each of a model's files, by its own name", () => {
    const { saved } = saves()
    const texture = new Blob(["png"])
    const { container } = render(
      createElement(FrameMissing, {
        name: "ship.gltf",
        files: [
          { name: "ship.gltf", bytes: new Blob(["{}"]) },
          { name: "textures/hull.png", bytes: texture },
        ],
      }),
    )
    act(() => button(container, "textures/hull.png").click())
    expect(saved).toEqual([{ name: "hull.png", bytes: texture, live: true }])
  })
})
