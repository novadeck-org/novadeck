import { afterEach, describe as context, describe, expect, it } from "vitest"

import { frameInput } from "./frame-input.js"

// A frame marked `data-frame`, holding a slot that holds `container`, in the page.
const frameAround = (container?: HTMLElement): { frame: HTMLElement; slot: HTMLElement } => {
  const frame = document.createElement("div")
  frame.dataset.frame = ""
  const slot = frame.appendChild(document.createElement("div"))
  if (container) slot.append(container)
  document.body.append(frame)
  return { frame, slot }
}
afterEach(() => document.body.replaceChildren())

// What takes input, in order, and what was let go of.
const recorder = () => {
  const taken: HTMLElement[] = []
  const released: HTMLElement[] = []
  return {
    taken,
    released,
    take: (frame: HTMLElement) => {
      taken.push(frame)
      return () => void released.push(frame)
    },
  }
}

describe("the frame that takes a screen's drags and wheel turns", () => {
  it("is the frame around the container, padding and all", () => {
    const container = document.createElement("div")
    const { frame } = frameAround(container)
    const input = recorder()
    frameInput(container, "[data-frame]", input.take)
    expect(input.taken.at(-1)).toBe(frame)
  })

  context("once the owner moves the container into another frame without placing it", () => {
    it("moves to the new frame as a press reaches the container, before the frame hears it", () => {
      const container = document.createElement("div")
      const first = frameAround(container)
      const input = recorder()
      frameInput(container, "[data-frame]", input.take)
      const second = frameAround()
      second.slot.append(container)
      let heard: HTMLElement | undefined
      second.frame.addEventListener("pointerdown", () => {
        heard = input.taken.at(-1)
      })
      container.dispatchEvent(new Event("pointerdown", { bubbles: true }))
      expect(heard).toBe(second.frame)
      expect(input.released).toContain(first.frame)
    })

    it("moves to it when asked again, as the screen is placed or resized", () => {
      const container = document.createElement("div")
      frameAround(container)
      const input = recorder()
      const framed = frameInput(container, "[data-frame]", input.take)
      const second = frameAround()
      second.slot.append(container)
      framed.reframe()
      expect(input.taken.at(-1)).toBe(second.frame)
    })
  })

  it("is the container itself where no frame holds it, or the owner names none", () => {
    const container = document.createElement("div")
    document.body.append(container)
    const input = recorder()
    frameInput(container, "[data-frame]", input.take)
    expect(input.taken.at(-1)).toBe(container)
    const framed = document.createElement("div")
    frameAround(framed)
    const plain = recorder()
    frameInput(framed, undefined, plain.take)
    expect(plain.taken.at(-1)).toBe(framed)
  })

  it("lets go of the frame and stops following once disposed", () => {
    const container = document.createElement("div")
    const { frame } = frameAround(container)
    const input = recorder()
    const framed = frameInput(container, "[data-frame]", input.take)
    framed.dispose()
    expect(input.released).toContain(frame)
    const before = input.taken.length
    frameAround().slot.append(container)
    container.dispatchEvent(new Event("pointerdown", { bubbles: true }))
    expect(input.taken).toHaveLength(before)
  })
})
