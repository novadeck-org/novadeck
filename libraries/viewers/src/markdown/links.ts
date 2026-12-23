import { Facet, type EditorState, type Text } from "@codemirror/state"
import type { EditorView } from "@codemirror/view"
import type { SyntaxNode } from "@lezer/common"

import { safeHref } from "../markdown-blocks.js"
import { grammar } from "./grammar.js"
import { addressOf, pictureOf, unescaped, type Picture } from "./pictures.js"

// The links a Markdown document writes (`[words](address)`, `[words][label]`, `<address>` and a
// bare address), where each goes, and going there. A heading of the document (`#some-section`)
// is brought into view here; a web page opens in the browser; a file is the app's to open.

/** A link's words, as a range of the text, and where it goes. */
export type Link = {
  readonly from: number
  readonly to: number
  readonly address: string
  readonly title: string | undefined
}

// Whether a node is part of a link or a picture, whose address is its own.
const isPart = (node: SyntaxNode): boolean => {
  for (let up = node.parent; up; up = up.parent)
    if (/^(?:Link|LinkReference|Image|Autolink)$/.test(up.name)) return true
  return false
}

/**
 * The link a `Link`, `Autolink` or bare `URL` node writes, with the labels' addresses: undefined
 * for one with no words, a label nothing stands for (`[ ]`, `[^1]`), or an address that is part
 * of something else.
 */
export const linkOf = (
  node: SyntaxNode,
  doc: Text,
  references: () => ReadonlyMap<string, Picture>,
): Link | undefined => {
  if (node.name === "Link") {
    const [open, close] = node.getChildren("LinkMark")
    if (!open || !close || open.to >= close.from) return undefined
    // Written as a picture is, but for the `!`.
    const found = pictureOf(node, doc, references())
    if (!found) return undefined
    return { from: open.to, to: close.from, address: found.address, title: found.title }
  }
  const url = node.name === "Autolink" ? node.getChild("URL") : node
  if (!url || isPart(node)) return undefined
  const written = doc.sliceString(url.from, url.to)
  return {
    from: url.from,
    to: url.to,
    address: /^www\./i.test(written)
      ? `http://${written}`
      : // An address with no scheme and an `@` is someone's mail.
        /^[^/:]+@/.test(written)
        ? `mailto:${written}`
        : written,
    title: undefined,
  }
}

/** Where an address goes: undefined where Novadeck opens nothing (`mailto:`, another host's file). */
export type Destination =
  | { readonly kind: "heading"; readonly fragment: string }
  | { readonly kind: "web"; readonly href: string }
  | { readonly kind: "file"; readonly name: string }

export const destinationOf = (address: string): Destination | undefined => {
  if (address.startsWith("#")) return { kind: "heading", fragment: address.slice(1) }
  const href = safeHref(address)
  if (href) return { kind: "web", href }
  const file = addressOf(address)
  return file.kind === "file" ? { kind: "file", name: file.name } : undefined
}

// A heading's words, without the marks that format them, a link's address or a picture.
const wordsOf = (node: SyntaxNode, text: string): string => {
  if (/Mark$|^(?:Image|HTMLTag|Comment|LinkTitle|LinkLabel)$/.test(node.name)) return ""
  if (node.name === "URL" && node.parent?.name === "Link") return ""
  if (node.name === "Escape" || node.name === "Entity")
    return unescaped(text.slice(node.from, node.to))
  let words = ""
  let at = node.from
  for (let child = node.firstChild; child; child = child.nextSibling) {
    words += text.slice(at, child.from) + wordsOf(child, text)
    at = child.to
  }
  return words + text.slice(at, node.to)
}

// What GitHub names a heading in an address: lowercase, its punctuation gone, its spaces hyphens.
const slugOf = (words: string): string =>
  words
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\p{Pc}\- ]/gu, "")
    .replaceAll(" ", "-")

/**
 * Where the heading `fragment` names starts in the text, as GitHub names them: a heading written
 * again is `name-1`, then `name-2`. `#` and `#top` are the document's start.
 */
export const headingAt = (text: string, fragment: string): number | undefined => {
  let wanted = fragment
  try {
    wanted = decodeURIComponent(fragment)
  } catch {
    // Written with a bare `%`.
  }
  wanted = wanted.toLowerCase()
  const taken = new Map<string, number>()
  let found: number | undefined
  grammar.parse(text).iterate({
    enter: (node) => {
      if (found !== undefined) return false
      if (!/^(?:ATX|Setext)Heading\d$/.test(node.name)) return undefined
      const base = slugOf(wordsOf(node.node, text))
      let slug = base
      while (taken.has(slug)) {
        const count = taken.get(base)! + 1
        taken.set(base, count)
        slug = `${base}-${count}`
      }
      taken.set(slug, 0)
      if (slug === wanted) found = node.from
      return false
    },
  })
  return found ?? (wanted === "" || wanted === "top" ? 0 : undefined)
}

/**
 * Whether the app opens the files links name. Apart from how it does (`openLinksWith`), as a
 * saved state holds this, and none of a viewer's closures.
 */
export const opensFiles = Facet.define<boolean, boolean>({
  combine: (values) => values.some(Boolean),
})

/** What a view does for a link it can't follow alone. */
export type LinkOpener = {
  readonly jumpTo: (at: number) => void
  readonly openFile: ((name: string) => void) | undefined
}

const openers = new WeakMap<EditorView, LinkOpener>()

/** Says how the view's links open, until it closes. */
export const openLinksWith = (view: EditorView, opener: LinkOpener): void => {
  openers.set(view, opener)
}

/** Goes where a link to `address` goes; whether it went anywhere. */
export const followLink = (view: EditorView, address: string): boolean => {
  const to = destinationOf(address)
  const opener = openers.get(view)
  if (!to || !opener) return false
  if (to.kind === "heading") {
    const at = headingAt(view.state.doc.toString(), to.fragment)
    if (at === undefined) return false
    opener.jumpTo(at)
  } else if (to.kind === "web")
    view.dom.ownerDocument.defaultView?.open(to.href, "_blank", "noopener,noreferrer")
  else if (opener.openFile) opener.openFile(to.name)
  else return false
  return true
}

/**
 * What a followable link's element carries: its class, and its address, which a press reads and
 * hovering shows, as what it says may be anything. One nothing opens reads as its words, with
 * its address on hover.
 */
export const linkAttributes = (
  state: EditorState,
  { address, title }: Pick<Link, "address" | "title">,
): { readonly [name: string]: string } => {
  const shown = title ? `${title}\n${address}` : address
  const to = destinationOf(address)
  return to && (to.kind !== "file" || state.facet(opensFiles))
    ? { class: "cm-md-link", role: "link", "data-address": address, title: shown }
    : { title: shown }
}

/**
 * Whether a press or click opens a link, rather than selects or asks for a menu. A double-click
 * opens it once.
 */
export const plainPress = (event: MouseEvent): boolean =>
  event.button === 0 && !event.shiftKey && !event.altKey && event.detail < 2

/** The address of the followable link an event is on. */
export const addressAt = (target: EventTarget | null): string | undefined =>
  target instanceof Element
    ? target.closest<HTMLElement>(".cm-md-link[data-address]")?.dataset.address
    : undefined
