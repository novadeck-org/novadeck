import type { EditorState, Text } from "@codemirror/state"
import type { SyntaxNode } from "@lezer/common"

import { grammar } from "./grammar.js"
import { linkAttributes, linkOf } from "./links.js"
import { pictureOf, type Picture } from "./pictures.js"

// A table cell's text as the document's own text reads: bold, italics, inline code and links,
// without the marks that write them. Drawn element by element, never as HTML.

// Cells are read after a word, so none starts a list, a heading or another block.
const before = "a "

/** The class a run of inline code takes: a path stands out from other code. */
export const codeClass = (code: string): string =>
  /[/.]\w/.test(code) ? "cm-md-code cm-md-path" : "cm-md-code"

const span = (attributes: { readonly [name: string]: string }): HTMLElement => {
  const element = document.createElement("span")
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value)
  return element
}

/** `text` drawn formatted, or undefined where it has nothing to format and reads as it's written. */
export const drawInline = (
  state: EditorState,
  text: string,
  references: ReadonlyMap<string, Picture>,
): DocumentFragment | undefined => {
  const source = before + text
  const doc = { sliceString: (from: number, to: number) => source.slice(from, to) } as Text
  let formatted = false

  // Draws what's from `from` to `to` in `node` into `parent`.
  const fill = (parent: Node, node: SyntaxNode, from: number, to: number): void => {
    let at = from
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.to <= from || child.from >= to) continue
      parent.appendChild(document.createTextNode(source.slice(at, child.from)))
      draw(parent, child)
      at = child.to
    }
    parent.appendChild(document.createTextNode(source.slice(at, to)))
  }
  const within = (
    parent: Node,
    attributes: { readonly [name: string]: string },
    node: SyntaxNode,
    from = node.from,
    to = node.to,
  ): HTMLElement => {
    formatted = true
    const element = span(attributes)
    fill(element, node, from, to)
    parent.appendChild(element)
    return element
  }
  const draw = (parent: Node, node: SyntaxNode): void => {
    const { name } = node
    if (name === "EmphasisMark" || name === "CodeMark") return
    if (name === "StrongEmphasis") within(parent, { class: "cm-md-strong" }, node)
    else if (name === "Emphasis") within(parent, { class: "cm-md-em" }, node)
    else if (name === "InlineCode")
      within(parent, { class: codeClass(source.slice(node.from, node.to)) }, node)
    else if (name === "Link" || name === "Autolink" || name === "URL") {
      const link = linkOf(node, doc, () => references)
      if (!link) fill(parent, node, node.from, node.to)
      else {
        const drawn = within(parent, linkAttributes(state, link), node, link.from, link.to)
        // Reached by Tab, as the text around it is no editor's.
        if (drawn.dataset.address !== undefined) drawn.tabIndex = 0
      }
    } else if (name === "Image" && node.parent?.name === "Link")
      // A linked picture, as a badge is, reads as its words.
      parent.appendChild(
        document.createTextNode(
          pictureOf(node, doc, references)?.alt ?? source.slice(node.from, node.to),
        ),
      )
    else fill(parent, node, node.from, node.to)
  }

  const drawn = document.createDocumentFragment()
  // The one paragraph the word makes of it, which starts at that word.
  const { topNode } = grammar.parse(source)
  fill(drawn, topNode.firstChild ?? topNode, before.length, source.length)
  drawn.normalize()
  return formatted ? drawn : undefined
}
