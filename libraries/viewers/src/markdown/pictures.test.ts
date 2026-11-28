import { describe, expect, it } from "vitest"

import {
  addressOf,
  loadPictures,
  pictureLimits,
  picturesIn,
  pictureType,
  samePictures,
  type Pictures,
} from "./pictures.js"

const bytes = (text: string): Uint8Array<ArrayBuffer> =>
  new TextEncoder().encode(text) as Uint8Array<ArrayBuffer>

describe("the pictures a document shows", () => {
  it("are each image's words, address and title, in order, each address once", () => {
    const text = [
      '![X1 load](X1/load.png "Loaded") ![X1 *started*](<X1/started shot.png>)',
      "",
      "- ![in a list](list.png)",
      "",
      "![again](X1/load.png) ![by label][shot] ![shot]",
      "",
      "[shot]: shots/a.png 'A shot'",
    ].join("\n")
    expect(picturesIn(text)).toEqual([
      { alt: "X1 load", address: "X1/load.png", title: "Loaded" },
      { alt: "X1 started", address: "X1/started shot.png", title: undefined },
      { alt: "in a list", address: "list.png", title: undefined },
      { alt: "by label", address: "shots/a.png", title: "A shot" },
    ])
  })

  it("leave out a link, and a label nothing stands for", () => {
    expect(picturesIn("[a link](a.png) ![nothing][none]")).toEqual([])
  })
})

describe("an address", () => {
  it("is a name to read by: a path from the document's folder or absolute, decoded", () => {
    expect(addressOf("X1/a%20b.png")).toEqual({ kind: "file", name: "X1/a b.png" })
    expect(addressOf("../up.png?v=2#top")).toEqual({ kind: "file", name: "../up.png" })
    expect(addressOf("/home/me/shot.png")).toEqual({ kind: "file", name: "/home/me/shot.png" })
    expect(addressOf("C:\\shots\\a.png")).toEqual({ kind: "file", name: "C:\\shots\\a.png" })
    expect(addressOf("file:///home/me/a%20b.png")).toEqual({
      kind: "file",
      name: "/home/me/a b.png",
    })
    expect(addressOf("file:///C:/shots/a.png")).toEqual({ kind: "file", name: "C:/shots/a.png" })
    // A bare `%`, as a file's name may have, is kept as written.
    expect(addressOf("100%.png")).toEqual({ kind: "file", name: "100%.png" })
  })

  it("on the web, or of another scheme, is never read; one written in is drawn as it is", () => {
    for (const address of [
      "https://x.test/a.png",
      "http://x.test/a.png",
      "//x.test/a.png",
      "\\\\x.test\\share\\a.png",
      "/\\x.test\\a.png",
      "file:////x.test/share/a.png",
      "file://x.test/share/a.png",
    ])
      expect(addressOf(address), address).toEqual({ kind: "external" })
    expect(addressOf("javascript:alert(1)")).toEqual({ kind: "external" })
    expect(addressOf("data:image/png;base64,AAAA")).toEqual({ kind: "inline" })
    expect(addressOf("data:text/html,<b>")).toEqual({ kind: "external" })
  })

  it("names its picture's type by its extension", () => {
    expect(pictureType("a.svg")).toBe("image/svg+xml")
    expect(pictureType("X1/A.PNG")).toBe("image/png")
    expect(pictureType("a.svg?x=1")).toBe("image/svg+xml")
    expect(pictureType("a")).toBe("")
  })
})

describe("loading a document's pictures", () => {
  const signal = new AbortController().signal

  it("reads those named by a path, by their name, and has none for one it can't read", async () => {
    const asked: string[] = []
    const read = async (name: string) => {
      asked.push(name)
      return name === "a b.png" ? bytes("png") : undefined
    }
    const pictures = await loadPictures({
      text: "![a](a%20b.png) ![gone](gone.png) ![web](https://x.test/c.png)",
      read,
      signal,
    })
    expect(asked).toEqual(["a b.png", "gone.png"])
    expect(pictures).toEqual(
      new Map([
        ["a%20b.png", bytes("png")],
        ["gone.png", null],
      ]),
    )
  })

  it("has none for a read that fails, or past the limits", async () => {
    const many = Array.from({ length: pictureLimits.pictures + 2 }, (_, at) => `![](p${at}.png)`)
    const pictures = await loadPictures({
      text: `![](fails.png) ${many.join(" ")}`,
      read: async (name) => {
        if (name === "fails.png") throw new Error("The link dropped")
        return bytes(name)
      },
      signal,
    })
    expect(pictures!.get("fails.png")).toBeNull()
    expect(pictures!.get("p0.png")).toEqual(bytes("p0.png"))
    expect(pictures!.get(`p${pictureLimits.pictures}.png`)).toBeNull()
  })

  it("stops once told to", async () => {
    const stop = new AbortController()
    const loading = loadPictures({
      text: "![](a.png)",
      read: async () => {
        stop.abort()
        return bytes("png")
      },
      signal: stop.signal,
    })
    await expect(loading).resolves.toBeUndefined()
  })

  it("is the same as the one before while each picture's bytes are", () => {
    const one: Pictures = new Map([
      ["a.png", bytes("a")],
      ["b.png", null],
    ])
    expect(
      samePictures(
        one,
        new Map([
          ["a.png", bytes("a")],
          ["b.png", null],
        ]),
      ),
    ).toBe(true)
    expect(
      samePictures(
        one,
        new Map([
          ["a.png", bytes("A")],
          ["b.png", null],
        ]),
      ),
    ).toBe(false)
    expect(samePictures(one, new Map([["a.png", bytes("a")]]))).toBe(false)
    expect(samePictures(undefined, one)).toBe(false)
  })
})
