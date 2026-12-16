import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, isAbsolute, join, relative, resolve } from "node:path"

import type { Plugin } from "vite"

// The licences of the packages a bundle carries, in a file beside it. A bundle keeps only the
// comments a package marks as legal (`/*!`, `@license`), and most packages mark none: ws, zod
// and the like carry their licence as a file beside their code, which bundling leaves behind.
// Their licences (MIT, ISC, BSD, Apache) ask that it ships with every copy, so each build lists
// every package it took code from, with its licence's text, as `THIRD_PARTY_NOTICES.txt`.
// That text is the package's licence files: at its root, and in the folders of the files the
// bundle took (pdfjs-dist keeps its fonts' and decoders' beside them). A package that ships
// none has its text held here (`../licences`, `held`), and one with neither fails the build.

/** The notices' file, beside the bundle's code. */
export const noticesFile = "THIRD_PARTY_NOTICES.txt"

/** A package a bundle took code from, and its licence as it ships it. */
export type BundledPackage = {
  readonly name: string
  readonly version: string
  readonly license: string
  /** Its licence files' texts (LICENSE, LICENCE, COPYING, NOTICE), by path in the package. */
  readonly texts: readonly { readonly file: string; readonly text: string }[]
}

// A module's file as a path with forward slashes, without a bundler's virtual prefix or query.
// A relative path may start at a `node_modules` (as esbuild's metafile names hoisted ones).
const fileOf = (id: string): string =>
  id
    .replace(/^\0+/, "")
    .split("?")[0]!
    .split("\\")
    .join("/")
    .replace(/^(?=node_modules\/)/, "./")

/**
 * The folder of the package a module's file belongs to: the one after its last `node_modules`,
 * with its scope; none for the workspace's own code, which isn't in a `node_modules`.
 */
export const packageFolderOf = (id: string): string | undefined => {
  const file = fileOf(id)
  const at = file.lastIndexOf("/node_modules/")
  if (at < 0) return undefined
  const [first, second] = file.slice(at + "/node_modules/".length).split("/")
  if (!first || first.startsWith(".")) return undefined
  const name = first.startsWith("@") ? (second ? `${first}/${second}` : undefined) : first
  return name === undefined ? undefined : `${file.slice(0, at)}/node_modules/${name}`
}

// A licence's file: LICENSE, LICENCE, COPYING or NOTICE, alone or with a suffix (LICENSE-MIT,
// LICENSE_FOXIT, NOTICE.md); never a source file such as license.js.
const licenceFile = /^(?:licen[cs]e|copying|notice)(?:[._-][^/]*)?$/i
const sourceFile = /\.(?:[cm]?[jt]sx?|json|d\.ts|map)$/i

/** The licence files in `folder`, by name, in order; none where it isn't there. */
export const licenceFiles = (folder: string): string[] =>
  (existsSync(folder) ? readdirSync(folder) : [])
    .filter((file) => licenceFile.test(file) && !sourceFile.test(file))
    .filter((file) => statSync(join(folder, file)).isFile())
    .toSorted()

/**
 * Licence texts this repository holds for packages that ship none of their own, by package
 * name: the file in `../licences` with the text their source repository ships.
 */
export const held: Readonly<Record<string, string>> = {
  // The macOS bindings share the MIT option in madsmtm/objc2's LICENSE.md.
  block2: "objc2.txt",
  dispatch2: "objc2.txt",
  objc2: "objc2.txt",
  "objc2-core-audio": "objc2.txt",
  "objc2-core-audio-types": "objc2.txt",
  "objc2-core-foundation": "objc2.txt",
  "objc2-core-graphics": "objc2.txt",
  "objc2-core-media": "objc2.txt",
  "objc2-core-video": "objc2.txt",
  "objc2-encode": "objc2.txt",
  "objc2-foundation": "objc2.txt",
  "objc2-io-surface": "objc2.txt",
  "objc2-screen-capture-kit": "objc2.txt",
  "objc2-security": "objc2.txt",
  // Published from the xterm.js repository without its LICENSE, which @xterm/xterm ships.
  "@xterm/headless": "xterm.js.txt",
  "@xterm/addon-serialize": "xterm.js.txt",
}
const licences = join(import.meta.dirname, "..", "licences")

/** A licence text this repository holds (`../licences`), by its file there. */
export const heldText = (file: string): string => readFileSync(join(licences, file), "utf8").trim()

/** A `license` field in any of its forms: a string, an array, or `{ type }` objects. */
const licenseOf = (field: unknown): string => {
  if (typeof field === "string") return field
  if (Array.isArray(field)) return field.map(licenseOf).filter(Boolean).join(" OR ")
  if (field && typeof field === "object" && "type" in field && typeof field.type === "string")
    return field.type
  return ""
}

/**
 * The package in `folder`, as its manifest and licence files say: those at its root, and those
 * in each folder between it and the `files` of it the bundle took.
 */
export const readPackage = (folder: string, files: readonly string[] = []): BundledPackage => {
  const manifest = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as {
    name?: string
    version?: string
    license?: unknown
    licenses?: unknown
  }
  const name = manifest.name ?? folder.split("/").at(-1)!
  const folders = new Set([folder])
  for (const file of files)
    for (
      let at = dirname(file);
      at.length > folder.length && at.startsWith(`${folder}/`);
      at = dirname(at)
    )
      folders.add(at)
  const texts = [...folders].toSorted().flatMap((at) =>
    licenceFiles(at).map((file) => ({
      file: relative(folder, join(at, file)).split("\\").join("/"),
      text: readFileSync(join(at, file), "utf8").trim(),
    })),
  )
  const own = held[name]
  return {
    name,
    version: manifest.version ?? "",
    license: licenseOf(manifest.license) || licenseOf(manifest.licenses),
    texts:
      texts.length === 0 && own !== undefined
        ? [
            {
              file: `${own} (held by Novadeck)`,
              text: heldText(own),
            },
          ]
        : texts,
  }
}

/** The packages the modules `ids` come from, once each, by name and version. */
export const bundledPackages = (
  ids: Iterable<string>,
  read: (folder: string, files: readonly string[]) => BundledPackage = readPackage,
): BundledPackage[] => {
  const folders = new Map<string, Set<string>>()
  for (const id of ids) {
    const folder = packageFolderOf(id)
    if (folder === undefined) continue
    const files = folders.get(folder) ?? new Set<string>()
    files.add(fileOf(id))
    folders.set(folder, files)
  }
  const found = new Map<string, BundledPackage>()
  for (const [folder, files] of folders) {
    const bundled = read(folder, [...files])
    found.set(`${bundled.name}@${bundled.version}`, bundled)
  }
  return [...found.values()].toSorted((a, b) =>
    a.name === b.name ? a.version.localeCompare(b.version) : a.name.localeCompare(b.name),
  )
}

/**
 * A package without its licence's text: no licence file, and none held here. Most licences ask
 * for their text, the copyright among it, with every copy: the name alone isn't enough.
 */
export const unlicensed = (packages: readonly BundledPackage[]): BundledPackage[] =>
  packages.filter((bundled) => bundled.texts.length === 0)

const rule = "-".repeat(80)

/** The notices' text: a header, then each package with its licence's name and texts. */
export const noticesText = (packages: readonly BundledPackage[]): string =>
  [
    "Third-party software in this part of Novadeck, and the licences it is used under.",
    "Novadeck itself is under the GNU General Public License, version 3 or later:",
    "https://github.com/novadeck-org/novadeck/blob/main/LICENSE",
    "",
    ...packages.flatMap((bundled) => [
      rule,
      `${bundled.name} ${bundled.version}`.trim(),
      `License: ${bundled.license || "see below"}`,
      ...bundled.texts.flatMap(({ file, text }) => ["", `${file}:`, "", text]),
      "",
    ]),
  ].join("\n")

/** The part of a built bundle this reads: a chunk's modules. */
type BuiltChunk = {
  readonly type: string
  readonly modules?: Readonly<Record<string, unknown>>
}

/**
 * Writes `THIRD_PARTY_NOTICES.txt` beside the bundle: every package its chunks took code from,
 * and every file the build watched in a package (such as a viewer's frame bundle, which
 * `frameBundles` builds apart and watches by file). A package without its licence's text
 * (`unlicensed`) fails the build, as it can't be shipped without it.
 */
export const thirdPartyNotices = (): Plugin => {
  // Where a relative id is from: Vite names some files (a stylesheet's fonts) from its root.
  let root = process.cwd()
  const absolute = (id: string): string => {
    const file = id.replace(/^\0+/, "")
    return isAbsolute(file) || !file.includes("node_modules") ? id : resolve(root, file)
  }
  return {
    name: "novadeck:third-party-notices",
    apply: "build",
    configResolved(config) {
      root = config.root
    },
    generateBundle(_, bundle) {
      const chunks = Object.values(bundle as Readonly<Record<string, BuiltChunk>>)
      const ids = [
        ...chunks.flatMap((chunk) =>
          chunk.type === "chunk" ? Object.keys(chunk.modules ?? {}) : [],
        ),
        ...this.getWatchFiles(),
      ]
      const packages = bundledPackages(ids.map(absolute))
      const missing = unlicensed(packages)
      if (missing.length > 0)
        this.error(
          `These bundled packages ship no licence text, so the build can't ship them: ${missing.map((one) => `${one.name}@${one.version}`).join(", ")}. Hold each one's text in tools/build-kit/licences (\`held\`).`,
        )
      this.emitFile({ type: "asset", fileName: noticesFile, source: noticesText(packages) })
    },
  }
}
