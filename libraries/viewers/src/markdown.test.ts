import "./markdown.css"
import { undo } from "@codemirror/commands"
import { EditorView } from "@codemirror/view"
import { afterEach, describe, expect, it, vi } from "vitest"
import { userEvent } from "vitest/browser"

import type { Viewer, ViewerState } from "./index.js"
import { mountMarkdown, type ClassedRange, type MarkdownContent } from "./markdown.js"
import planV1 from "./markdown/fixtures/plan-v1.md?raw"
import planV2 from "./markdown/fixtures/plan-v2.md?raw"

const panes: HTMLElement[] = []
const viewers: Viewer<MarkdownContent>[] = []
afterEach(() => {
  for (const viewer of viewers.splice(0)) viewer.destroy()
  for (const pane of panes.splice(0)) pane.remove()
})

// A scroller to mount into, as an app's pane is: it scrolls, the viewer doesn't.
const paneIn = (height = 300): HTMLElement => {
  const pane = document.createElement("div")
  pane.style.cssText = `height: ${height}px; width: 600px; overflow: auto`
  document.body.append(pane)
  panes.push(pane)
  return pane
}

type Edit = { text: string; ranges: readonly ClassedRange[] }

const mount = (
  content: MarkdownContent,
  {
    pane = paneIn(),
    editable = true,
    saved,
    onOpenFile,
  }: {
    pane?: HTMLElement
    editable?: boolean
    saved?: ViewerState
    onOpenFile?: (name: string) => void
  } = {},
) => {
  const edits: Edit[] = []
  const viewer = mountMarkdown(pane, {
    content,
    label: "Notes",
    editable,
    ...(saved === undefined ? {} : { saved }),
    ...(onOpenFile && { onOpenFile }),
    onEdit: (text, ranges) => edits.push({ text, ranges }),
  })
  viewers.push(viewer)
  const view = EditorView.findFromDOM(pane.querySelector<HTMLElement>(".cm-editor")!)!
  return { viewer, pane, view, edits }
}

const type = (view: EditorView, insert: string, at = 0): void =>
  view.dispatch({ changes: { from: at, insert }, userEvent: "input.type" })

describe("the markdown viewer", () => {
  it("shows the text as a document, under its name", () => {
    const { pane } = mount({ text: "# Title\n\nSome **bold** text\n" })
    expect(pane.querySelector(".cm-content")!.getAttribute("aria-label")).toBe("Notes")
    expect(pane.querySelector(".cm-md-h1")).not.toBeNull()
    expect(pane.querySelector(".cm-md-strong")!.textContent).toBe("bold")
  })

  it("keeps the person's place and history when the text changes outside", () => {
    const { viewer, view, edits } = mount({ text: planV1 })
    type(view, "Mine. ")
    view.dispatch({ selection: { anchor: 8 } })
    viewer.update({ text: "Mine. " + planV2 })
    expect(view.state.doc.toString()).toBe("Mine. " + planV2)
    expect(view.state.selection.main.head).toBe(8)
    // The outside change isn't theirs to undo; their own typing still is.
    undo(view)
    expect(view.state.doc.toString()).toBe(planV2)
    expect(edits.map((edit) => edit.text).at(-1)).toBe(planV2)
  })

  it("reports only the person's edits, never update()'s", () => {
    const { viewer, view, edits } = mount({ text: "one\n" })
    viewer.update({ text: "one\ntwo\n" })
    expect(edits).toEqual([])
    type(view, "zero\n")
    expect(edits.map((edit) => edit.text)).toEqual(["zero\none\ntwo\n"])
  })

  it("moves ranges along with the person's edits and reports them", () => {
    const text = "one\ntwo\nthree\n"
    const { pane, view, edits } = mount({
      text,
      ranges: [{ from: 4, to: 7, className: "marked" }],
    })
    expect([...pane.querySelectorAll(".marked")].map((line) => line.textContent)).toEqual(["two"])
    type(view, "zero\n")
    expect(edits[0]!.ranges).toEqual([{ from: 9, to: 12, className: "marked" }])
  })

  it("is read-only until switched, without a remount", () => {
    const { viewer, pane, view, edits } = mount({ text: "one\n" }, { editable: false })
    const editor = pane.querySelector(".cm-editor")
    type(view, "x")
    expect(view.state.doc.toString()).toBe("one\n")
    expect(edits).toEqual([])
    // The outside's changes still land.
    viewer.update({ text: "two\n" })
    expect(view.state.doc.toString()).toBe("two\n")

    viewer.editable(true)
    type(view, "x")
    expect(view.state.doc.toString()).toBe("xtwo\n")
    viewer.editable(false)
    type(view, "y")
    expect(view.state.doc.toString()).toBe("xtwo\n")
    expect(pane.querySelector(".cm-editor")).toBe(editor)
  })

  it("draws a table's fields to follow whether it takes edits", () => {
    const { viewer, pane } = mount(
      { text: "| a | b |\n| - | - |\n| c | d |\n" },
      { editable: false },
    )
    const readOnly = (): boolean => pane.querySelector<HTMLTextAreaElement>(".cm-md-cell")!.readOnly
    expect(readOnly()).toBe(true)
    viewer.editable(true)
    expect(readOnly()).toBe(false)
  })

  it("opens a saved state with its undo history, taking the new viewer's behaviour", () => {
    const first = mount({ text: "one\n" })
    type(first.view, "typed ")
    const saved = first.viewer.state()
    first.viewer.destroy()
    viewers.splice(viewers.indexOf(first.viewer), 1)

    const second = mount({ text: "typed one\n" }, { saved, editable: false })
    expect(second.view.state.doc.toString()).toBe("typed one\n")
    undo(second.view)
    // Read-only now: the history is there, but the filter holds.
    expect(second.view.state.doc.toString()).toBe("typed one\n")
    second.viewer.editable(true)
    undo(second.view)
    expect(second.view.state.doc.toString()).toBe("one\n")
    // The saved viewer's edits don't reach the old callback, but the new one.
    type(second.view, "again ")
    expect(second.edits.at(-1)!.text).toBe("again one\n")
    expect(first.edits.map((edit) => edit.text)).toEqual(["typed one\n"])
  })

  it("restores a state on a live viewer, keeping the content it has", () => {
    const first = mount({ text: "one\n" })
    type(first.view, "typed ")
    first.view.dispatch({ selection: { anchor: 3 } })
    const saved = first.viewer.state()

    // Meanwhile the app's text moved on: the saved edit is still in it, with more.
    const live = mount({ text: "typed one\nmore\n" })
    live.viewer.restore(saved)
    expect(live.view.state.doc.toString()).toBe("typed one\nmore\n")
    expect(live.view.state.selection.main.head).toBe(3)
    // Nothing was the person's edit.
    expect(live.edits).toEqual([])
    undo(live.view)
    expect(live.view.state.doc.toString()).toBe("one\nmore\n")
  })

  it("restores a state whose edits the content no longer has, as an outside change", () => {
    const first = mount({ text: "one\n" })
    type(first.view, "typed ")
    const saved = first.viewer.state()

    const live = mount({ text: "other\n" })
    live.viewer.restore(saved)
    expect(live.view.state.doc.toString()).toBe("other\n")
    expect(live.edits).toEqual([])
    // Its history held an edit the text doesn't have; undoing must not damage what does.
    undo(live.view)
    expect(live.view.state.doc.toString()).toBe("other\n")
  })

  it("applies what changed outside while it was away, outside the history", () => {
    const first = mount({ text: "one\n" })
    const saved = first.viewer.state()
    first.viewer.destroy()
    viewers.splice(viewers.indexOf(first.viewer), 1)
    const second = mount({ text: "one\ntwo\n" }, { saved })
    expect(second.view.state.doc.toString()).toBe("one\ntwo\n")
    expect(second.edits).toEqual([])
  })

  it("restores its scroll with its state", async () => {
    const text = Array.from({ length: 200 }, (_, at) => `Line ${at + 1}`).join("\n\n")
    const first = mount({ text })
    await expect.poll(() => first.pane.scrollHeight).toBeGreaterThan(first.pane.clientHeight + 500)
    first.pane.dispatchEvent(new WheelEvent("wheel"))
    first.pane.scrollTop = 1200
    await expect.poll(() => first.pane.scrollTop).toBe(1200)
    // Taken at once, before the scroll's event: the state notes where the scroller is.
    const saved = first.viewer.state()
    first.viewer.destroy()
    viewers.splice(viewers.indexOf(first.viewer), 1)
    first.pane.remove()

    const second = mount({ text }, { saved })
    await expect.poll(() => Math.abs(second.pane.scrollTop - 1200)).toBeLessThan(30)
  })

  it("jumps to an offset or a line", async () => {
    const text = Array.from({ length: 120 }, (_, at) => `Line ${at + 1}`).join("\n\n")
    const { viewer, pane } = mount({ text })
    await expect.poll(() => pane.scrollHeight).toBeGreaterThan(pane.clientHeight + 500)
    viewer.jumpTo({ offset: text.indexOf("Line 100") })
    await expect.poll(() => pane.scrollTop, { timeout: 4000 }).toBeGreaterThan(1000)
    const there = pane.scrollTop
    viewer.jumpTo({ line: 1 })
    await expect.poll(() => pane.scrollTop, { timeout: 4000 }).toBeLessThan(there / 2)
  })

  it("goes nowhere, without throwing, to a line or offset that is no number", async () => {
    const text = Array.from({ length: 120 }, (_, at) => `Line ${at + 1}`).join("\n\n")
    const { viewer, pane } = mount({ text })
    await expect.poll(() => pane.scrollHeight).toBeGreaterThan(pane.clientHeight + 500)
    for (const target of [{ line: Number.NaN }, { offset: Number.NaN }])
      expect(() => viewer.jumpTo(target)).not.toThrow()
    expect(pane.scrollTop).toBe(0)
    // Past the end, it goes to the end.
    viewer.jumpTo({ line: Infinity })
    await expect.poll(() => pane.scrollTop, { timeout: 4000 }).toBeGreaterThan(1000)
  })

  it("jumps smoothly where motion isn't reduced, landing on its line", async () => {
    // The tests run with reduced motion, which jumps at once; a person who hasn't asked for
    // it gets the smooth scroll and its correction once it ends.
    const real = window.matchMedia.bind(window)
    vi.stubGlobal("matchMedia", (query: string) =>
      query.includes("prefers-reduced-motion") ? { matches: false, media: query } : real(query),
    )
    try {
      const text = Array.from({ length: 120 }, (_, at) => `Line ${at + 1}`).join("\n\n")
      const { viewer, pane } = mount({ text })
      await expect.poll(() => pane.scrollHeight).toBeGreaterThan(pane.clientHeight + 500)
      viewer.jumpTo({ offset: text.indexOf("Line 100") })
      await expect.poll(() => pane.scrollTop).toBeGreaterThan(1000)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("draws what the parse reaches after its first slice ran out of time, without a keypress", async () => {
    // A busy machine: every look at the clock finds it a few milliseconds on, so the parse's
    // first slice stops partway and the rest of the text is parsed in the background.
    const now = Date.now.bind(Date)
    let skew = 0
    const slow = vi.spyOn(Date, "now").mockImplementation(() => now() + (skew += 3))
    const text = Array.from(
      { length: 12 },
      (_, at) => `> Quote ${at + 1}, ${"on and on ".repeat(4)}`,
    )
    let pane: HTMLElement
    try {
      ;({ pane } = mount({ text: text.join("\n\n") }, { pane: paneIn(3000) }))
    } finally {
      slow.mockRestore()
    }
    expect(pane.querySelectorAll(".cm-md-quote").length).toBeLessThan(12)
    await expect.poll(() => pane.querySelectorAll(".cm-md-quote").length).toBe(12)
  })

  it("draws a quote's bar clear of its text, in a list too, its wrapped rows included", async () => {
    const long = "words that run on ".repeat(6)
    const { pane } = mount({
      text: [
        `> On top, ${long}`,
        "",
        "- [ ] A task",
        "  - Its prompt:",
        "",
        `    > Under both, ${long}`,
        `    > and ${long}`,
        "    lazily too.",
        "",
        "- a",
        "  - b",
        "    - c",
        "",
        `      > Deep, ${long}`,
        "",
        `- > On the item's own line, ${long}`,
        "",
        "> A list in a quote:",
        `> - an item, ${long}`,
        "",
      ].join("\n"),
    })
    // Each quote drawn, the parse's later slices too on a busy page.
    await expect.poll(() => pane.querySelectorAll(".cm-md-quote").length).toBe(8)
    const quotes = [...pane.querySelectorAll<HTMLElement>(".cm-md-quote")]
    // Where the bar is drawn: the line's border, or its own mark beside the text.
    const barEnd = (line: HTMLElement): number => {
      const left = line.getBoundingClientRect().left
      const bar = getComputedStyle(line, "::before")
      if (bar.content !== "none") return left + parseFloat(bar.left) + parseFloat(bar.width)
      return left + parseFloat(getComputedStyle(line).borderLeftWidth)
    }
    for (const quote of quotes) {
      const text = document.createRange()
      text.selectNodeContents(quote)
      const rows = [...text.getClientRects()].filter((row) => row.width > 0)
      expect(rows.length).toBeGreaterThan(0)
      for (const row of rows) expect(row.left).toBeGreaterThanOrEqual(barEnd(quote) + 8)
    }
    // A quote that wraps does so under its text.
    const wrapped = quotes[1]!
    expect(wrapped.getBoundingClientRect().height).toBeGreaterThan(40)
    // A list in a quote keeps the quote's bar where its other lines have it.
    const [intro, item] = quotes.slice(-2).map(barEnd)
    expect(item).toBe(intro)
  })

  it("draws a code block in a list at the item's hang, its rows and wrapped rows inside it", async () => {
    const long = "words that run on ".repeat(8)
    // A pane tall enough for the whole text: the editor draws only the lines in view, and where a
    // platform's fonts make the wrapped rows taller, the last blocks fell below them.
    const { pane } = mount(
      {
        text: [
          "- [ ] A task, its prompt:",
          "",
          "  ```",
          `  ${long}`,
          `    ${long}`,
          "  ```",
          "",
          "- An item:",
          "",
          "  ```",
          `  ${long}`,
          "  ```",
          "",
          "```",
          `${long}`,
          "```",
          "",
        ].join("\n"),
      },
      { pane: paneIn(3000) },
    )
    const code = ".cm-md-codeblock:not(.cm-md-fence)"
    await expect.poll(() => pane.querySelectorAll(code).length).toBe(4)
    const lines = [...pane.querySelectorAll<HTMLElement>(code)]
    const rowsOf = (line: HTMLElement): DOMRect[] => {
      const text = document.createRange()
      text.selectNodeContents(line)
      return [...text.getClientRects()].filter((row) => row.width > 0)
    }
    // Where the box is drawn: past the hang in a list, the whole line elsewhere.
    const boxStart = (line: HTMLElement): number =>
      line.getBoundingClientRect().left +
      (line.classList.contains("cm-md-codeblock-listed")
        ? parseFloat(getComputedStyle(line).getPropertyValue("--_hang"))
        : 0)
    const [task, indented, item, top] = lines.map((line) => ({
      box: boxStart(line),
      rows: rowsOf(line).map((row) => row.left),
    }))
    for (const { box, rows } of [task!, indented!, item!, top!]) {
      // Each one wraps, every row inside the box and under the first.
      expect(rows.length).toBeGreaterThan(1)
      for (const row of rows) expect(row).toBeGreaterThanOrEqual(box + 8)
      expect(new Set(rows.map(Math.round)).size).toBe(1)
    }
    // The nesting indent is hidden; the code's own indent stays.
    expect(item!.rows[0]).toBe(top!.rows[0]! + 22)
    expect(task!.rows[0]).toBe(top!.rows[0]! + 44)
    expect(lines.map((line) => /^ */.exec(line.textContent!)![0].length)).toEqual([0, 2, 0, 0])
  })

  it("takes everything it added out of its element", () => {
    const { viewer, pane } = mount({ text: "one\n" })
    viewer.destroy()
    viewers.pop()
    expect(pane.children).toHaveLength(0)
  })
})

describe("the pictures a markdown document shows", () => {
  const svg = (fill: string): Uint8Array<ArrayBuffer> =>
    new TextEncoder().encode(
      `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="${fill}"/></svg>`,
    ) as Uint8Array<ArrayBuffer>
  const text =
    "# Shots\n\n![X1 load](X1/load.svg) ![X1 gone](X1/gone.svg) ![web](https://x.test/a.png)\n"
  const pictures = new Map([
    ["X1/load.svg", svg("#c4704f")],
    ["X1/gone.svg", null],
  ])
  const words = (pane: HTMLElement) =>
    [...pane.querySelectorAll<HTMLElement>(".cm-md-picture[data-state]")].map((holder) => [
      holder.textContent,
      holder.dataset.state,
    ])

  it("draws each in its place, and the words of one it can't have", async () => {
    const { pane } = mount({ text, pictures }, { editable: false })
    const drawn = pane.querySelector<HTMLImageElement>(".cm-md-picture img")!
    expect(drawn.alt).toBe("X1 load")
    await expect.poll(() => drawn.naturalWidth).toBe(40)
    expect(words(pane)).toEqual([
      ["X1 gone", "missing"],
      ["web", "external"],
    ])
    // The text it replaces is gone from the line.
    expect(pane.querySelector(".cm-content")!.textContent).not.toContain("X1/load.svg")
  })

  it("shows each faintly while it's read, then drawn", async () => {
    const { pane, viewer } = mount({ text, pictures: new Map() }, { editable: false })
    expect(words(pane)).toEqual([
      ["X1 load", "reading"],
      ["X1 gone", "reading"],
      ["web", "external"],
    ])
    viewer.update({ text, pictures })
    await expect.poll(() => pane.querySelector(".cm-md-picture img")).not.toBeNull()
  })

  it("keeps a picture whose bytes stay, and draws one saved again anew", () => {
    const { pane, viewer } = mount({ text, pictures }, { editable: false })
    const first = pane.querySelector<HTMLImageElement>(".cm-md-picture img")!
    viewer.update({ text, pictures: new Map(pictures) })
    expect(pane.querySelector(".cm-md-picture img")).toBe(first)
    viewer.update({ text, pictures: new Map([...pictures, ["X1/load.svg", svg("#2d2a24")]]) })
    const second = pane.querySelector<HTMLImageElement>(".cm-md-picture img")!
    expect(second).not.toBe(first)
    expect(second.src).not.toBe(first.src)
  })

  it("stays drawn where it's clicked in a document that takes no edits", () => {
    const { pane, view } = mount({ text, pictures }, { editable: false })
    view.focus()
    view.dispatch({ selection: { anchor: text.indexOf("X1/load") } })
    expect(pane.querySelector(".cm-md-picture img")).not.toBeNull()
  })

  it("reads as written where it's given none, and on the line being edited", () => {
    const plain = mount({ text })
    expect(plain.pane.querySelector(".cm-md-picture")).toBeNull()
    const { pane, view } = mount({ text, pictures })
    expect(pane.querySelector(".cm-md-picture img")).not.toBeNull()
    view.focus()
    view.dispatch({ selection: { anchor: text.indexOf("X1/load") } })
    expect(pane.querySelector(".cm-md-picture")).toBeNull()
    expect(pane.querySelector(".cm-content")!.textContent).toContain("![X1 load](X1/load.svg)")
  })
})

describe("the links a markdown document shows", () => {
  const steps = Array.from({ length: 60 }, (_, step) => `Step ${step}.`).join("\n\n")
  const text = [
    "| Section | About |",
    "| --- | --- |",
    "| [Some section](#some-section) | **Bold**, `code` and [the brief][b] |",
    "| plain | words |",
    "",
    'Go to [the *section*](#some-section "There"), [a file](docs/a.md) or [mail](mailto:a@b.test).',
    "",
    steps,
    "",
    "## Some section",
    "",
    "[b]: ../brief.md",
  ].join("\n")
  const link = (pane: HTMLElement, words: string) =>
    [...pane.querySelectorAll<HTMLElement>(".cm-md-link")].find((at) => at.textContent === words)
  // ⌘↵ on a Mac, Ctrl+Enter elsewhere, as the editor reads its keys.
  const mod = navigator.platform.includes("Mac") ? "Meta" : "Control"
  const modEnter = `{${mod}>}{Enter}{/${mod}}`
  const lineOf = (pane: HTMLElement) =>
    [...pane.querySelectorAll(".cm-line")].find((line) => line.textContent.startsWith("Go to"))!

  it("reads each as its words", () => {
    const { pane } = mount({ text }, { editable: false, onOpenFile: () => {} })
    expect(lineOf(pane).textContent).toBe("Go to the section, a file or mail.")
    // It's marked as a link by what it opens; a mail address opens nothing here.
    expect(link(pane, "a file")).toBeDefined()
    expect(link(pane, "mail")).toBeUndefined()
    // Hovering shows where it goes.
    expect(pane.querySelector<HTMLElement>('.cm-line [title^="There"]')!.title).toBe(
      "There\n#some-section",
    )
  })

  it("reads a table's cells formatted, with their links", () => {
    const { pane } = mount({ text }, { editable: false, onOpenFile: () => {} })
    const cells = [...pane.querySelectorAll(".cm-md-cell-reading")]
    expect(cells.map((cell) => cell.textContent)).toEqual([
      "Some section",
      "Bold, code and the brief",
    ])
    expect(cells[1]!.querySelector(".cm-md-strong")!.textContent).toBe("Bold")
    expect(cells[1]!.querySelector(".cm-md-code")!.textContent).toBe("code")
    expect(link(pane, "the brief")!.dataset.address).toBe("../brief.md")
  })

  it("scrolls to the heading one names, from the text and from a table", async () => {
    for (const words of ["Some section", "the section"]) {
      const { pane } = mount({ text }, { editable: false })
      expect(pane.scrollTop).toBe(0)
      // eslint-disable-next-line no-await-in-loop -- One document after the other.
      await userEvent.click(link(pane, words)!)
      // eslint-disable-next-line no-await-in-loop -- The same.
      await expect.poll(() => pane.scrollTop).toBeGreaterThan(400)
    }
  })

  it("gives a file to the app to open, and reads as words where it opens none", async () => {
    const opened: string[] = []
    const { pane } = mount({ text }, { editable: false, onOpenFile: (name) => opened.push(name) })
    await userEvent.click(link(pane, "a file")!)
    await userEvent.click(link(pane, "the brief")!)
    expect(opened).toEqual(["docs/a.md", "../brief.md"])
    const none = mount({ text }, { editable: false })
    expect(link(none.pane, "a file")).toBeUndefined()
    expect(lineOf(none.pane).textContent).toContain("a file")
  })

  it("opens one while editing too, and shows how it's written on the cursor's line", async () => {
    const opened: string[] = []
    const { pane, view } = mount({ text }, { onOpenFile: (name) => opened.push(name) })
    await userEvent.click(link(pane, "a file")!)
    expect(opened).toEqual(["docs/a.md"])
    view.focus()
    view.dispatch({ selection: { anchor: text.indexOf("a file") + 2 } })
    expect(lineOf(pane).textContent).toContain("[a file](docs/a.md)")
  })

  it("follows the link at the cursor by key", async () => {
    const opened: string[] = []
    const { view } = mount({ text }, { onOpenFile: (name) => opened.push(name) })
    view.focus()
    view.dispatch({ selection: { anchor: text.indexOf("a file") + 2 } })
    await userEvent.keyboard(modEnter)
    expect(opened).toEqual(["docs/a.md"])
    expect(view.state.doc.toString()).toBe(text)
  })

  it("edits a formatted cell as it's written", async () => {
    const { pane, view } = mount({ text })
    const reading = pane.querySelectorAll<HTMLElement>(".cm-md-cell-reading")[1]!
    const field = reading.parentElement!.querySelector("textarea")!
    await userEvent.click(reading)
    expect(document.activeElement).toBe(field)
    expect(getComputedStyle(reading).display).toBe("none")
    expect(field.value).toBe("**Bold**, `code` and [the brief][b]")
    field.value = "*Lean*"
    field.dispatchEvent(new Event("input", { bubbles: true }))
    field.blur()
    expect(view.state.doc.toString()).toContain("| *Lean* |")
    expect(pane.querySelector(".cm-md-cell-reading .cm-md-em")!.textContent).toBe("Lean")
  })

  it("keeps what's typed in a cell as the address of a link beside it changes outside", async () => {
    const before = "| one | [x][b] |\n| --- | --- |\n\n[b]: a.md\n"
    const { pane, view, viewer } = mount({ text: before }, { onOpenFile: () => {} })
    const field = pane.querySelector("textarea")!
    await userEvent.click(field)
    await userEvent.keyboard("DRAFT")
    viewer.update({ text: before.replace("a.md", "c.md") + "[c]: z.md\n" })
    expect(document.activeElement).toBe(field)
    expect(link(pane, "x")!.dataset.address).toBe("c.md")
    field.blur()
    expect(view.state.doc.toString()).toContain("| oneDRAFT |")
  })

  it("opens a link in a table while another cell is edited, once, and keeps the draft", async () => {
    const opened: string[] = []
    const { pane, view } = mount(
      { text: "| one | [x](a.md) |\n| --- | --- |\n" },
      { onOpenFile: (name) => opened.push(name) },
    )
    await userEvent.click(pane.querySelector("textarea")!)
    await userEvent.keyboard("DRAFT")
    await userEvent.dblClick(link(pane, "x")!)
    expect(opened).toEqual(["a.md"])
    pane.querySelector("textarea")!.blur()
    expect(view.state.doc.toString()).toContain("| oneDRAFT |")
  })

  it("has a table's tools act on the row of the link with focus", async () => {
    const { pane, view } = mount({
      text: "| h |\n| --- |\n| one |\n| [three](#h) |\n",
    })
    await userEvent.click(pane.querySelectorAll("textarea")[1]!)
    link(pane, "three")!.focus()
    const remove = [...pane.querySelectorAll("button")].find(
      (button) => button.textContent === "Delete row",
    )!
    await userEvent.click(remove)
    expect(view.state.doc.toString()).toBe("| h |\n| --- |\n| one |\n")
  })

  it("goes from cell to link by Tab in a table that takes no edits", async () => {
    const { pane } = mount(
      { text: "| x | [y](#a) | z |\n| --- | --- | --- |\n" },
      { editable: false },
    )
    const [x, , z] = pane.querySelectorAll("textarea")
    x!.focus()
    await userEvent.keyboard("{Tab}")
    expect(document.activeElement).toBe(link(pane, "y"))
    await userEvent.keyboard("{Tab}")
    expect(document.activeElement).toBe(z)
  })

  it("keeps a table's words selected in one that takes no edits", async () => {
    const { pane } = mount({ text: "| **words** |\n| --- |\n" }, { editable: false })
    await userEvent.dblClick(pane.querySelector(".cm-md-strong")!)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(document.getSelection()!.toString()).toBe("words")
  })

  it("opens a linked picture, as a badge is", async () => {
    const opened: string[] = []
    const { pane } = mount(
      { text: "[![Build](https://x.test/b.svg)](ci.md)\n", pictures: new Map() },
      { editable: false, onOpenFile: (name) => opened.push(name) },
    )
    const badge = pane.querySelector<HTMLElement>(".cm-md-picture")!
    expect(badge.textContent).toBe("Build")
    await userEvent.click(badge)
    expect(opened).toEqual(["ci.md"])
  })

  it("adds a line by key at a link's end", async () => {
    const opened: string[] = []
    const { view } = mount({ text: "see [x](y.md)" }, { onOpenFile: (name) => opened.push(name) })
    view.focus()
    view.dispatch({ selection: { anchor: 13 } })
    await userEvent.keyboard(modEnter)
    expect(opened).toEqual([])
    expect(view.state.doc.lines).toBe(2)
  })
})
