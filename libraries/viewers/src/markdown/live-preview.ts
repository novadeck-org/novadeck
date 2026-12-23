import { syntaxTree } from "@codemirror/language"
import { Prec, StateEffect, type EditorState, type Range } from "@codemirror/state"
import {
  Decoration,
  EditorView,
  keymap,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view"
import type { SyntaxNode } from "@lezer/common"

import { codeClass } from "./inline.js"
import {
  addressAt,
  followLink,
  linkAttributes,
  linkOf,
  opensFiles,
  plainPress,
  type Link,
} from "./links.js"
import { PictureUrls, pictureOf, referencesIn, type Pictures } from "./pictures.js"
import { rangedLines } from "./ranges.js"
import { tables } from "./table-widget.js"

// Markdown shown as a document and edited in place. Formatting marks show, dimmed, only on
// the lines being edited, where the text reads exactly as the file has it and typing
// Markdown is how the text gets formatted. Nothing here changes the text on its own.

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super()
  }
  override eq(other: CheckboxWidget): boolean {
    return other.checked === this.checked
  }
  override toDOM(): HTMLElement {
    const box = document.createElement("span")
    box.className = "cm-md-checkbox"
    box.dataset.checked = String(this.checked)
    box.setAttribute("aria-hidden", "true")
    if (this.checked) {
      // A real tick, drawn as an icon.
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg")
      for (const [name, value] of Object.entries({
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": "3.5",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
      }))
        svg.setAttribute(name, value)
      const tick = document.createElementNS("http://www.w3.org/2000/svg", "path")
      tick.setAttribute("d", "M20 6 9 17l-5-5")
      svg.append(tick)
      box.append(svg)
    }
    return box
  }
  // Clicks reach the plugin, which flips the marker in the text.
  override ignoreEvent(): boolean {
    return false
  }
}

// Each view's pictures, as the app last gave them, and the URLs they draw from.
const picturesOf = new WeakMap<EditorView, PictureUrls>()

// Says a view's pictures changed, so they're drawn again.
const picturesChanged = StateEffect.define<null>()

/**
 * Gives the view the pictures its document shows, as the app read them; `undefined` leaves
 * them as the text writes them, as where the app reads none. Only what changed draws again.
 */
export const showPictures = (view: EditorView, pictures: Pictures | undefined): void => {
  const urls = picturesOf.get(view) ?? new PictureUrls()
  picturesOf.set(view, urls)
  if (urls.set(pictures)) view.dispatch({ effects: picturesChanged.of(null) })
}

/** Lets the view's pictures go, as it closes. */
export const dropPictures = (view: EditorView): void => {
  picturesOf.get(view)?.drop()
  picturesOf.delete(view)
}

// A picture the document shows, in its place in the text, as wide as it is up to the text's
// width; its words where it can't be had, and faintly while it's read.
class PictureWidget extends WidgetType {
  constructor(
    readonly alt: string,
    readonly title: string | undefined,
    readonly address: string,
    readonly at: ReturnType<PictureUrls["at"]>,
    // What makes it a link, where it's one's words, as a badge is.
    readonly link: ReturnType<typeof linkAttributes> | undefined,
  ) {
    super()
  }
  override eq(other: PictureWidget): boolean {
    return (
      other.alt === this.alt &&
      other.title === this.title &&
      other.address === this.address &&
      JSON.stringify(other.link) === JSON.stringify(this.link) &&
      ("url" in other.at ? other.at.url : other.at.state) ===
        ("url" in this.at ? this.at.url : this.at.state)
    )
  }
  override toDOM(view: EditorView): HTMLElement {
    const holder = document.createElement("span")
    for (const [name, value] of Object.entries(this.link ?? {})) holder.setAttribute(name, value)
    holder.classList.add("cm-md-picture")
    // Its presses are its own: the editor hears none from a picture.
    holder.addEventListener("mousedown", (event) => {
      if (addressAt(holder) !== undefined && !view.state.readOnly) event.preventDefault()
    })
    holder.addEventListener("click", (event) => {
      const address = addressAt(holder)
      if (address !== undefined && plainPress(event)) followLink(view, address)
    })
    const words = (state: string): void => {
      holder.replaceChildren(this.alt || this.address.split(/[\\/]/).pop() || this.address)
      holder.dataset.state = state
      if (!this.link) holder.title = this.title ?? this.address
    }
    if (!("url" in this.at)) {
      words(this.at.state)
      return holder
    }
    const picture = document.createElement("img")
    picture.src = this.at.url
    picture.alt = this.alt
    picture.draggable = false
    if (this.title) picture.title = this.title
    // Its height is known once it's drawn: the editor measures its lines again.
    picture.addEventListener("load", () => view.requestMeasure(), { once: true })
    // Bytes that draw no picture read as its words.
    picture.addEventListener(
      "error",
      () => {
        words("missing")
        view.requestMeasure()
      },
      { once: true },
    )
    holder.append(picture)
    return holder
  }
}

const hide = Decoration.replace({})
const line = (className: string) => Decoration.line({ class: className })
const mark = (className: string) => Decoration.mark({ class: className })

// The lines the cursor or selection is on, where syntax shows as written.
const activeLines = (view: EditorView): Set<number> => {
  const lines = new Set<number>()
  for (const range of view.state.selection.ranges) {
    const first = view.state.doc.lineAt(range.from).number
    const last = view.state.doc.lineAt(range.to).number
    for (let number = first; number <= last; number++) lines.add(number)
  }
  return lines
}

// Draws a link as its words, to press, hiding its address and marks. On a line being edited
// they show, dimmed, as other marks do; a document that takes no edits keeps it a link where
// it's clicked. One whose marks wrap onto another line stays as written.
const drawLink = (
  state: EditorState,
  written: { readonly from: number; readonly to: number },
  link: Link,
  editing: boolean,
  into: { readonly ranges: Range<Decoration>[]; readonly atomic: Range<Decoration>[] },
): void => {
  const marks = [
    { from: written.from, to: link.from },
    { from: link.to, to: written.to },
  ].filter((each) => each.from < each.to)
  const { doc } = state
  if (marks.some((each) => doc.lineAt(each.from).number !== doc.lineAt(each.to).number)) return
  const raw = editing && !state.readOnly
  const words = raw
    ? mark("cm-md-link")
    : Decoration.mark({ attributes: linkAttributes(state, link) })
  into.ranges.push(words.range(link.from, link.to))
  for (const each of marks) {
    into.ranges.push((raw ? mark("cm-md-syntax") : hide).range(each.from, each.to))
    if (!raw) into.atomic.push(hide.range(each.from, each.to))
  }
}

type Rendered = { decorations: DecorationSet; atomic: DecorationSet }

const decorate = (view: EditorView): Rendered => {
  const { doc } = view.state
  const active = activeLines(view)
  const editing = (from: number): boolean => view.hasFocus && active.has(doc.lineAt(from).number)
  const ranges: Range<Decoration>[] = []
  // Ranges the cursor steps over whole, and Backspace removes whole.
  const atomic: Range<Decoration>[] = []
  const eachLine = (from: number, to: number, decoration: Decoration): void => {
    for (let at = doc.lineAt(from); ; at = doc.line(at.number + 1)) {
      ranges.push(decoration.range(at.from))
      if (at.to >= to || at.number === doc.lines) break
    }
  }
  const pictures = picturesOf.get(view)
  // The addresses the document's labels stand for, read only once a picture or a link asks.
  let labels: ReturnType<typeof referencesIn> | undefined
  const references = () => (labels ??= referencesIn(syntaxTree(view.state), doc))
  for (const { from, to } of view.visibleRanges) {
    syntaxTree(view.state).iterate({
      from,
      to,
      enter: (node) => {
        const { name } = node
        const nested = (kind: string): boolean => {
          for (let up = node.node.parent; up; up = up.parent) if (up.name === kind) return true
          return false
        }
        const heading = /^ATXHeading(\d)$/.exec(name)
        if (heading) ranges.push(line(`cm-md-h${heading[1]}`).range(doc.lineAt(node.from).from))
        else if (name === "HeaderMark") {
          // Shown only on the line being edited, where changing them changes the heading.
          // They hang left of the heading, so its text stays put. Elsewhere they're hidden
          // with the space after them, and the cursor steps over them whole.
          const end = Math.min(node.to + 1, doc.lineAt(node.from).to)
          if (editing(node.from))
            ranges.push(mark("cm-md-syntax cm-md-hashes").range(node.from, end))
          else {
            ranges.push(hide.range(node.from, end))
            atomic.push(hide.range(node.from, end))
          }
        } else if (name === "Blockquote") {
          // In a list, the quote's rows start after its bar, so the indent that nests it
          // is hidden, except on the line being edited.
          const listed = nested("ListItem")
          eachLine(
            node.from,
            node.to,
            line(listed ? "cm-md-quote cm-md-quote-listed" : "cm-md-quote"),
          )
          if (listed && !nested("Blockquote"))
            for (let at = doc.lineAt(node.from); ; at = doc.line(at.number + 1)) {
              const indent = /^\s*/.exec(at.text)![0].length
              if (indent > 0 && !editing(at.from))
                ranges.push(hide.range(at.from, at.from + indent))
              if (at.to >= node.to || at.number === doc.lines) break
            }
        } else if (name === "FencedCode") {
          // In a list, the block starts at the item's hang, so the indent that nests it is
          // hidden, except on the line being edited; the code's own indent stays.
          const listed = nested("ListItem") && !nested("Blockquote")
          eachLine(
            node.from,
            node.to,
            line(listed ? "cm-md-codeblock cm-md-codeblock-listed" : "cm-md-codeblock"),
          )
          if (listed) {
            const nesting = node.from - doc.lineAt(node.from).from
            for (let at = doc.lineAt(node.from); ; at = doc.line(at.number + 1)) {
              const indent = Math.min(/^\s*/.exec(at.text)![0].length, nesting)
              if (indent > 0 && !editing(at.from))
                ranges.push(hide.range(at.from, at.from + indent))
              if (at.to >= node.to || at.number === doc.lines) break
            }
          }
          if (!editing(node.from))
            ranges.push(line("cm-md-fence").range(doc.lineAt(node.from).from))
          if (!editing(node.to)) ranges.push(line("cm-md-fence").range(doc.lineAt(node.to).from))
          return false
        } else if (
          name === "Image" &&
          pictures?.shown &&
          (view.state.readOnly || !editing(node.from))
        ) {
          // Drawn in place of its text, except on the line being edited, where it reads as
          // written: a document that takes no edits keeps it drawn where it's clicked. A
          // picture past a line's end, as one whose text wraps, stays text.
          if (doc.lineAt(node.from).number !== doc.lineAt(node.to).number) return false
          const picture = pictureOf(node.node, doc, references())
          if (!picture) return false
          const { parent } = node.node
          const link = parent?.name === "Link" ? linkOf(parent, doc, references) : undefined
          ranges.push(
            Decoration.replace({
              widget: new PictureWidget(
                picture.alt,
                picture.title,
                picture.address,
                pictures.at(picture.address),
                link && linkAttributes(view.state, link),
              ),
            }).range(node.from, node.to),
          )
          atomic.push(hide.range(node.from, node.to))
          return false
        } else if (name === "Table") return false
        else if (name === "Link" || name === "Autolink" || name === "URL") {
          const link = linkOf(node.node, doc, references)
          if (link)
            drawLink(view.state, node, link, editing(node.from) || editing(node.to), {
              ranges,
              atomic,
            })
        } else if (name === "StrongEmphasis")
          ranges.push(mark("cm-md-strong").range(node.from, node.to))
        else if (name === "Emphasis") ranges.push(mark("cm-md-em").range(node.from, node.to))
        else if (name === "InlineCode") {
          ranges.push(
            mark(codeClass(doc.sliceString(node.from, node.to))).range(node.from, node.to),
          )
        } else if (name === "ListItem") {
          // Wrapped item text hangs under the item's text, not its marker.
          const task = /^\s*(?:\d+[.)]|[-*+])\s+\[[ xX]\]/.test(doc.lineAt(node.from).text)
          eachLine(node.from, node.to, line(task ? "cm-md-item cm-md-item-task" : "cm-md-item"))
        } else if (name === "ListMark")
          ranges.push(mark("cm-md-listmark").range(node.from, node.to))
        else if (name === "TaskMarker") {
          const done = /x/i.test(doc.sliceString(node.from, node.to))
          // A done task recedes, so what's left stands out.
          if (done) eachLine(node.from, node.node.parent?.to ?? node.to, line("cm-md-task-done"))
          ranges.push(
            editing(node.from)
              ? mark("cm-md-syntax").range(node.from, node.to)
              : Decoration.replace({
                  widget: new CheckboxWidget(done),
                }).range(node.from, node.to),
          )
        } else if (
          (name === "QuoteMark" || name === "EmphasisMark" || name === "CodeMark") &&
          node.node.parent?.name !== "FencedCode"
        ) {
          // Formatting marks: dimmed on the line being edited, where typing them formats
          // the text, and hidden elsewhere, taking a quote mark's space with it.
          const end =
            name === "QuoteMark" ? Math.min(node.to + 1, doc.lineAt(node.from).to) : node.to
          ranges.push(
            editing(node.from)
              ? mark("cm-md-syntax").range(node.from, node.to)
              : hide.range(node.from, end),
          )
        }
        return undefined
      },
    })
  }
  return { decorations: Decoration.set(ranges, true), atomic: Decoration.set(atomic, true) }
}

const preview = ViewPlugin.fromClass(
  class {
    rendered: Rendered
    constructor(view: EditorView) {
      this.rendered = decorate(view)
    }
    update(update: ViewUpdate): void {
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.selectionSet ||
        update.focusChanged ||
        update.startState.readOnly !== update.state.readOnly ||
        update.startState.facet(opensFiles) !== update.state.facet(opensFiles) ||
        update.transactions.some((transaction) =>
          transaction.effects.some((effect) => effect.is(picturesChanged)),
        ) ||
        // The parse goes on in the background where its first slice ran out of time, as on a
        // busy machine: what it reaches later is drawn as it arrives, not at the next keypress.
        syntaxTree(update.startState) !== syntaxTree(update.state)
      )
        this.rendered = decorate(update.view)
    }
  },
  {
    decorations: (plugin) => plugin.rendered.decorations,
    eventHandlers: {
      // A checkbox flips its marker in the text, as typing would. A press on a link in a text
      // being edited stays the link's: the cursor put there would show how it's written instead.
      mousedown: (event, view) => {
        const target = event.target as HTMLElement
        if (addressAt(target) !== undefined && event.button === 0 && !view.state.readOnly) {
          event.preventDefault()
          return true
        }
        if (!target.classList.contains("cm-md-checkbox")) return false
        const at = view.posAtDOM(target)
        const marker = view.state.doc.sliceString(at, at + 3)
        if (!/^\[[ xX]\]$/.test(marker)) return false
        view.dispatch({
          changes: { from: at + 1, to: at + 2, insert: marker[1] === " " ? "x" : " " },
        })
        return true
      },
      // A link opens on a click, not as text is selected over it.
      click: (event, view) => {
        const address = addressAt(event.target)
        if (address === undefined || !plainPress(event)) return false
        if (view.state.readOnly && !view.state.selection.main.empty) return false
        return followLink(view, address)
      },
    },
  },
)

// Opens the link the cursor is in, by key.
const followAtCursor = (view: EditorView): boolean => {
  const { doc, selection } = view.state
  const { head } = selection.main
  for (const side of [-1, 1] as const)
    for (
      let node: SyntaxNode | null = syntaxTree(view.state).resolveInner(head, side);
      node;
      node = node.parent
    ) {
      // At its end, the key is the editor's, which adds a line there.
      if (node.from >= head || node.to <= head) continue
      if (node.name !== "Link" && node.name !== "Autolink" && node.name !== "URL") continue
      const link = linkOf(node, doc, () => referencesIn(syntaxTree(view.state), doc))
      if (link) return followLink(view, link.address)
    }
  return false
}

export const livePreview = [
  // Before the editor's own keys, whose Mod-Enter adds a line.
  Prec.high(keymap.of([{ key: "Mod-Enter", run: followAtCursor }])),
  preview,
  tables,
  rangedLines,
  EditorView.atomicRanges.of((view) => view.plugin(preview)?.rendered.atomic ?? Decoration.none),
]
