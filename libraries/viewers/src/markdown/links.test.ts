import { Text } from "@codemirror/state"
import { describe, expect, it } from "vitest"

import { grammar } from "./grammar.js"
import { destinationOf, headingAt, linkOf } from "./links.js"
import { referencesIn } from "./pictures.js"

// Each link the text writes: its words, where they go, and its title.
const linksIn = (text: string) => {
  const doc = Text.of(text.split("\n"))
  const tree = grammar.parse(text)
  const found: (readonly [string, string, string | undefined])[] = []
  tree.iterate({
    enter: (node) => {
      if (!["Link", "Autolink", "URL"].includes(node.name)) return undefined
      const link = linkOf(node.node, doc, () => referencesIn(tree, doc))
      if (link) found.push([text.slice(link.from, link.to), link.address, link.title])
      return undefined
    },
  })
  return found
}

describe("the links a document writes", () => {
  it("are each link's words, address and title", () => {
    expect(linksIn('[Some *section*](#some-section) and [a file](<my file.md> "Mine")')).toEqual([
      ["Some *section*", "#some-section", undefined],
      ["a file", "my file.md", "Mine"],
    ])
  })

  it("include one by a label, and by its own words", () => {
    const text = "[the brief][b] [b][] [B]\n\n[b]: ../brief.md 'The brief'"
    expect(linksIn(text)).toEqual([
      ["the brief", "../brief.md", "The brief"],
      ["b", "../brief.md", "The brief"],
      ["B", "../brief.md", "The brief"],
    ])
  })

  it("include an address written bare", () => {
    expect(linksIn("<https://a.test/x> https://b.test. www.c.test")).toEqual([
      ["https://a.test/x", "https://a.test/x", undefined],
      ["https://b.test", "https://b.test", undefined],
      ["www.c.test", "http://www.c.test", undefined],
    ])
  })

  it("go to their address where their words are one too", () => {
    const text = [
      "[https://a.test](https://a.test#c1) [www.a.test](docs/a.md) [**https://a.test**](https://b.test)",
      "",
      "[https://a.test][b]",
      "",
      "[b]: ../brief.md",
    ].join("\n")
    expect(linksIn(text).map(([, address]) => address)).toEqual([
      "https://a.test#c1",
      "docs/a.md",
      "https://b.test",
      "../brief.md",
    ])
  })

  it("have a mail address's scheme, so none is taken for a file", () => {
    const addresses = linksIn("me@a.test <me@a.test> [me@a.test](mailto:me@a.test)").map(
      ([, address]) => address,
    )
    expect(addresses).toEqual(Array(3).fill("mailto:me@a.test"))
    expect(destinationOf("mailto:me@a.test")).toBeUndefined()
  })

  it("have their escapes and entities undone, but for a Windows path's backslashes", () => {
    expect(
      linksIn("[a](my\\_file.md) [b](https://a.test/?a=1&amp;b=2) [c](C:\\_x\\a.md)").map(
        ([, address]) => address,
      ),
    ).toEqual(["my_file.md", "https://a.test/?a=1&b=2", "C:\\_x\\a.md"])
  })

  it("leave out brackets that link nowhere, and a picture's address", () => {
    expect(linksIn("[ ] [note] [^1] [](#a) ![shot](https://a.test/a.png)")).toEqual([])
  })
})

describe("where an address goes", () => {
  it("is a heading, a web page or a file", () => {
    expect(destinationOf("#some-section")).toEqual({ kind: "heading", fragment: "some-section" })
    expect(destinationOf("https://a.test/x#y")).toEqual({
      kind: "web",
      href: "https://a.test/x#y",
    })
    expect(destinationOf("../docs/set%20up.md#install")).toEqual({
      kind: "file",
      name: "../docs/set up.md",
    })
  })

  it("is nowhere for another scheme", () => {
    for (const address of [
      "mailto:a@b.test",
      "javascript:alert(1)",
      "data:text/html,x",
      "vscode:x",
    ])
      expect(destinationOf(address), address).toBeUndefined()
  })
})

describe("the heading an address names", () => {
  const at = (text: string, fragment: string) => {
    const from = headingAt(text, fragment)
    return from === undefined ? undefined : text.slice(from).split("\n")[0]
  }

  it("is found by its words, as GitHub names them", () => {
    const text = [
      "# Shots & takes",
      "",
      "## `pnpm dev`: *how* it [runs](https://a.test)!",
      "",
      "#### Zażółć_gęślą",
      "",
      "Set up",
      "======",
    ].join("\n")
    expect(at(text, "shots--takes")).toBe("# Shots & takes")
    expect(at(text, "pnpm-dev-how-it-runs")).toContain("pnpm dev")
    expect(at(text, "za%C5%BC%C3%B3%C5%82%C4%87_g%C4%99%C5%9Bl%C4%85")).toContain("Zażółć")
    expect(at(text, "Set-Up")).toBe("Set up")
    expect(at("## Q&amp;A\n", "qa")).toBe("## Q&amp;A")
  })

  it("is the one numbered for a heading written again", () => {
    const text = "# Use\n\n## Linux\n\n# Use\n\n## Use 1\n\n# Use\n"
    expect(headingAt(text, "use")).toBe(0)
    expect(headingAt(text, "use-1")).toBe(text.indexOf("# Use", 1))
    expect(headingAt(text, "use-1-1")).toBe(text.indexOf("## Use 1"))
    expect(headingAt(text, "use-2")).toBe(text.lastIndexOf("# Use"))
  })

  it("isn't one in code, or one the document doesn't have", () => {
    expect(headingAt("```\n# Not one\n```\n", "not-one")).toBeUndefined()
    expect(headingAt("# One\n", "two")).toBeUndefined()
    expect(headingAt("# One\n", "100%")).toBeUndefined()
  })

  it("is the start for the top", () => {
    expect(headingAt("Words\n\n# One\n", "")).toBe(0)
    expect(headingAt("Words\n\n# One\n", "top")).toBe(0)
  })
})
