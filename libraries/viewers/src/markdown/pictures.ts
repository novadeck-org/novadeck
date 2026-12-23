import type { Text } from "@codemirror/state"
import type { Tree, SyntaxNode } from "@lezer/common"

import { grammar } from "./grammar.js"

// The pictures a Markdown document shows (`![alt](address)`, or `![alt][label]` with the label's
// address written below), which the app reads for it: those it names by a path, from the
// document's folder or absolute, read by the runner as the document's neighbours. One with an
// address of its own on the web isn't read: the app loads nothing from the web for a file, and
// its page doesn't allow it. Pure text and bytes here; the viewer draws them (live-preview.ts).

/** The bytes of each picture by its address as the document writes it: `null` where it can't be had. */
export type Pictures = ReadonlyMap<string, Uint8Array<ArrayBuffer> | null>

/** Reads a picture by its name: undefined where it can't be read. */
export type ReadPicture = (name: string) => Promise<Uint8Array<ArrayBuffer> | undefined>

/**
 * The most a document's pictures take, as the runner reads them (protocol's `markdownLimits`):
 * one, how many, and all told, in bytes. Past them, a picture shows its words.
 */
export const pictureLimits = {
  picture: 16 * 1024 * 1024,
  pictures: 64,
  bytes: 32 * 1024 * 1024,
} as const

/** One picture the document shows: its words, its address, and its title where it gives one. */
export type Picture = {
  readonly alt: string
  readonly address: string
  readonly title: string | undefined
}

/**
 * What an address is to the pane: a picture to read by its name (a path, from the document's
 * folder or absolute), one written into the document (`data:image/…`), or one on the web or of
 * another kind, never read.
 */
export type Address =
  | { readonly kind: "file"; readonly name: string }
  | { readonly kind: "inline" }
  | { readonly kind: "external" }

export const addressOf = (address: string): Address => {
  if (/^data:image\//i.test(address)) return { kind: "inline" }
  // Another host's (`//host/…`, `\\host\…`), which the runner never reads.
  if (/^[\\/]{2}/.test(address)) return { kind: "external" }
  let path = address
  if (/^file:/i.test(address)) {
    // A file on another host (`file://host/…`, `file:////host/…`) is that host's, however a
    // browser reads the address.
    if (/^file:(?:\/\/[^/]|\/{4}|[\\/]*\\)/i.test(address)) return { kind: "external" }
    try {
      path = new URL(address).pathname
    } catch {
      return { kind: "external" }
    }
    // A drive's path as a file address writes it: `/C:/…`.
    if (/^\/[a-z]:/i.test(path)) path = path.slice(1)
  } else if (/^[a-z][a-z0-9+.-]+:/i.test(address) && !/^[a-z]:[\\/]/i.test(address))
    // A scheme (`https:`), not a drive (`C:\`).
    return { kind: "external" }
  else path = path.replace(/[?#].*$/s, "")
  try {
    path = decodeURIComponent(path)
  } catch {
    // Written with a bare `%`, as a file's name may be.
  }
  // A file address on another host (`file:////host/…`) is another host's too.
  return path === "" || /^[\\/]{2}/.test(path) ? { kind: "external" } : { kind: "file", name: path }
}

const entities: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: "\u00a0",
}

/** Text as it reads: its escapes (`\\_`) and the entities Markdown is written with (`&amp;`) undone. */
export const unescaped = (written: string): string =>
  written.replace(
    /\\([!-/:-@[-`{-~])|&(?:#(\d{1,7})|#x([\da-f]{1,6})|(amp|lt|gt|quot|apos|nbsp));/gi,
    (whole, mark?: string, decimal?: string, hex?: string, name?: string) => {
      if (mark !== undefined) return mark
      if (name !== undefined) return entities[name.toLowerCase()] ?? whole
      const code = decimal === undefined ? parseInt(hex!, 16) : Number(decimal)
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
    },
  )

// An address as it's written, without the angle brackets that let it hold spaces. A Windows
// path's backslashes are its own, not escapes.
const bare = (written: string): string => {
  const address = written.replace(/^<(.*)>$/s, "$1").trim()
  return /^(?:[a-z]:)?\\/i.test(address) ? address : unescaped(address)
}

// A title without its quotes or parentheses.
const unquoted = (written: string): string => unescaped(written.slice(1, -1))

/** The addresses the document's labels stand for (`[label]: address`), by their lowercased label. */
export const referencesIn = (tree: Tree, doc: Text): ReadonlyMap<string, Picture> => {
  const found = new Map<string, Picture>()
  tree.iterate({
    enter: (node) => {
      // Labels are written at the top of the document, between its blocks.
      if (node.name !== "LinkReference") return node.name === "Document"
      const label = node.node.getChild("LinkLabel")
      const url = node.node.getChild("URL")
      if (!label || !url) return false
      const key = doc
        .sliceString(label.from + 1, label.to - 1)
        .trim()
        .toLowerCase()
      const title = node.node.getChild("LinkTitle")
      if (!found.has(key))
        found.set(key, {
          alt: "",
          address: bare(doc.sliceString(url.from, url.to)),
          title: title ? unquoted(doc.sliceString(title.from, title.to)) : undefined,
        })
      return false
    },
  })
  return found
}

/** The picture an `Image` node shows, with the labels' addresses: undefined where it names none. */
export const pictureOf = (
  node: SyntaxNode,
  doc: Text,
  references: ReadonlyMap<string, Picture>,
): Picture | undefined => {
  const marks = node.getChildren("LinkMark")
  const open = marks[0]
  const close = marks[1]
  if (!open || !close) return undefined
  const alt = doc.sliceString(open.to, close.from).replace(/[*_`]/g, "").replace(/\s+/g, " ").trim()
  // The address after the words, which may hold one of their own: `[https://a.b](https://a.b#c)`.
  const url = node.getChildren("URL").find((each) => each.from >= close.to)
  if (url) {
    const title = node.getChild("LinkTitle")
    return {
      alt,
      address: bare(doc.sliceString(url.from, url.to)),
      title: title ? unquoted(doc.sliceString(title.from, title.to)) : undefined,
    }
  }
  // `![alt][label]`, or `![alt][]` or `![alt]` alone, which is its own label.
  const label = node.getChild("LinkLabel")
  const key = (
    label && label.to - label.from > 2
      ? doc.sliceString(label.from + 1, label.to - 1)
      : doc.sliceString(open.to, close.from)
  )
    .trim()
    .toLowerCase()
  const reference = references.get(key)
  return reference ? { ...reference, alt } : undefined
}

/** Every picture a document's text shows, in order, each address once. */
export const picturesIn = (text: string): readonly Picture[] => {
  const tree = grammar.parse(text)
  // A text, as the syntax helpers read it.
  const doc = { sliceString: (from: number, to: number) => text.slice(from, to) } as Text
  const references = referencesIn(tree, doc)
  const seen = new Set<string>()
  const found: Picture[] = []
  tree.iterate({
    enter: (node) => {
      if (node.name !== "Image") return undefined
      const picture = pictureOf(node.node, doc, references)
      if (picture && !seen.has(picture.address)) {
        seen.add(picture.address)
        found.push(picture)
      }
      return false
    },
  })
  return found
}

// How many pictures are asked for at once.
const together = 6

/**
 * The pictures a document shows that are read by name, each as `read` gives it: `null` for one
 * that can't be read, or past the limits. `undefined` once `signal` says to stop.
 */
export const loadPictures = async ({
  text,
  read,
  signal,
}: {
  readonly text: string
  readonly read: ReadPicture
  readonly signal: AbortSignal
}): Promise<Pictures | undefined> => {
  const wanted: { readonly address: string; readonly name: string }[] = []
  for (const { address } of picturesIn(text)) {
    const kind = addressOf(address)
    if (kind.kind === "file") wanted.push({ address, name: kind.name })
  }
  const pictures = new Map<string, Uint8Array<ArrayBuffer> | null>()
  let total = 0
  for (const { address } of wanted.slice(pictureLimits.pictures)) pictures.set(address, null)
  const reading = wanted.slice(0, pictureLimits.pictures)
  for (let from = 0; from < reading.length; from += together) {
    // eslint-disable-next-line no-await-in-loop -- A few at a time, as the runner is asked.
    const batch = await Promise.all(
      reading.slice(from, from + together).map(async ({ address, name }) => ({
        address,
        bytes: await read(name).catch(() => undefined),
      })),
    )
    if (signal.aborted) return undefined
    for (const { address, bytes } of batch) {
      const fits =
        bytes !== undefined &&
        bytes.length <= pictureLimits.picture &&
        total + bytes.length <= pictureLimits.bytes
      if (fits) total += bytes.length
      pictures.set(address, fits ? bytes : null)
    }
  }
  return pictures
}

const sameBytes = (a: Uint8Array | null, b: Uint8Array | null | undefined): boolean => {
  if (a === b) return true
  if (!a || !b || a.length !== b.length) return false
  for (let at = 0; at < a.length; at += 1) if (a[at] !== b[at]) return false
  return true
}

/** Whether two readings hold the same pictures, byte for byte: one read again the same draws nothing new. */
export const samePictures = (a: Pictures | undefined, b: Pictures | undefined): boolean => {
  if (a === b) return true
  if (!a || !b || a.size !== b.size) return false
  for (const [address, bytes] of a) if (!sameBytes(bytes, b.get(address))) return false
  return true
}

// What a picture is, by its name's extension, as a blob says it: an SVG draws only when its type
// says so; other formats the browser tells by their bytes.
const types: { readonly [extension: string]: string } = {
  svg: "image/svg+xml",
  png: "image/png",
  apng: "image/apng",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  jfif: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  ico: "image/x-icon",
  bmp: "image/bmp",
}

/** A picture's media type, by the extension of the address it's read by. */
export const pictureType = (address: string): string =>
  types[/\.([^./\\?#]+)(?:[?#].*)?$/s.exec(address)?.[1]?.toLowerCase() ?? ""] ?? ""

/**
 * A view's pictures as addresses the page loads: each read picture a blob URL, kept while its
 * bytes stay the same and revoked once they don't, or once the view goes.
 */
export class PictureUrls {
  private urls = new Map<string, { readonly bytes: Uint8Array; readonly url: string }>()
  private read: Pictures | undefined

  /** Whether the view shows pictures at all: the app gave it some to show. */
  get shown(): boolean {
    return this.read !== undefined
  }

  /** Takes the latest reading; says whether anything it shows changed. */
  set(next: Pictures | undefined): boolean {
    if (next === this.read) return false
    const urls = new Map<string, { readonly bytes: Uint8Array; readonly url: string }>()
    for (const [address, bytes] of next ?? []) {
      if (!bytes) continue
      const kept = this.urls.get(address)
      if (kept && sameBytes(kept.bytes, bytes)) {
        urls.set(address, kept)
        this.urls.delete(address)
        continue
      }
      const type = pictureType(address)
      urls.set(address, {
        bytes,
        url: URL.createObjectURL(new Blob([bytes], type ? { type } : {})),
      })
    }
    for (const { url } of this.urls.values()) URL.revokeObjectURL(url)
    this.urls = urls
    this.read = next
    return true
  }

  /**
   * Where the picture at `address` stands: a URL to draw, `reading` while it's not read yet, or
   * `missing` where it can't be had (or isn't read, as one on the web).
   */
  at(
    address: string,
  ): { readonly url: string } | { readonly state: "reading" | "missing" | "external" } {
    const kind = addressOf(address)
    if (kind.kind === "inline") return { url: address }
    if (kind.kind === "external") return { state: "external" }
    const url = this.urls.get(address)?.url
    if (url) return { url }
    return this.read?.has(address) ? { state: "missing" } : { state: "reading" }
  }

  drop(): void {
    this.set(undefined)
  }
}
