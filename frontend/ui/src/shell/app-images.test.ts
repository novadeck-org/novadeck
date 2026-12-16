import { vi } from "vitest"

import { context, describe, expect, it } from "../test"
import { takeAppImages } from "./app-images"

// A page in the Android app, whose channel the test speaks through.
const appPage = () => {
  const channel = Object.assign(new EventTarget(), { postMessage: vi.fn<(text: string) => void>() })
  const view = { document, novadeck: channel } as unknown as Window
  const say = (data: unknown): void => {
    channel.dispatchEvent(new MessageEvent("message", { data }))
  }
  return { channel, view, say }
}

describe("images from the Android app's keyboard", () => {
  it("are asked for once, and each is pasted as a file of its type", async () => {
    const { channel, view, say } = appPage()
    const into = vi.fn<(page: Document, image: File) => void>()
    const undo = takeAppImages(view, into)
    expect(channel.postMessage.mock.calls).toEqual([["1 images"]])
    say("1 ok")
    say("1 image image/png")
    say(new Uint8Array([1, 2, 3]).buffer)
    const [, image] = into.mock.calls[0]!
    expect([image.type, image.size]).toEqual(["image/png", 3])
    undo()
    say("1 image image/png")
    say(new Uint8Array([1]).buffer)
    expect(into).toHaveBeenCalledOnce()
  })

  it("are taken only after their type, so no other message makes one", () => {
    const { view, say } = appPage()
    const into = vi.fn<(page: Document, image: File) => void>()
    const undo = takeAppImages(view, into)
    say(new Uint8Array([1]).buffer)
    say("1 image text/html")
    say(new Uint8Array([1]).buffer)
    expect(into).not.toHaveBeenCalled()
    undo()
  })

  context("in the desktop app, whose bridge has the channel's name but is none", () => {
    it("never come, and the page still starts", () => {
      const view = { document, novadeck: { requestRunner: vi.fn<() => void>() } }
      expect(() => takeAppImages(view as unknown as Window)()).not.toThrow()
    })
  })

  context("in a browser, with no app around the page", () => {
    it("never come", () => {
      expect(() => takeAppImages({ document } as Window)()).not.toThrow()
    })
  })
})
