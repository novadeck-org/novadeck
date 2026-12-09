import { readdirSync, readFileSync } from "node:fs"
import { isAbsolute, join, resolve } from "node:path"

import type { Plugin } from "vite"

// The licences of the packages a bundle carries, in a file beside it. A bundle keeps only the
// comments a package marks as legal (`/*!`, `@license`), and most packages mark none: ws, zod
// and the like carry their licence as a file beside their code, which bundling leaves behind.
// Their licences (MIT, ISC, BSD, Apache) ask that it ships with every copy, so each build lists
// every package it took code from, with its licence's text, as `THIRD_PARTY_NOTICES.txt`.

/** The notices' file, beside the bundle's code. */
export const noticesFile = "THIRD_PARTY_NOTICES.txt"

/** A package a bundle took code from, and its licence as it ships it. */
export type BundledPackage = {
  readonly name: string
  readonly version: string
  readonly license: string
  /** Its licence files' texts (LICENSE, LICENCE, COPYING, NOTICE), by file name. */
  readonly texts: readonly { readonly file: string; readonly text: string }[]
}

// A module's file as a path with forward slashes, without a bundler's virtual prefix or query.
const fileOf = (id: string): string => id.replace(/^\0+/, "").split("?")[0]!.split("\\").join("/")

/**
 * The folder of the package a module's file belongs to: the one after its last `node_modules`,
 * with its scope; none for the workspace's own code, which isn't in a `node_modules`.
 */
export const packageFolderOf = (id: string): string | undefined => {
  // A relative path may start at a `node_modules` (as esbuild's metafile names hoisted ones).
  const file = fileOf(id).replace(/^(?=node_modules\/)/, "./")
  const at = file.lastIndexOf("/node_modules/")
  if (at < 0) return undefined
  const [first, second] = file.slice(at + "/node_modules/".length).split("/")
  if (!first || first.startsWith(".")) return undefined
  const name = first.startsWith("@") ? (second ? `${first}/${second}` : undefined) : first
  return name === undefined ? undefined : `${file.slice(0, at)}/node_modules/${name}`
}

const licenceFile = /^(?:licen[cs]e|copying|notice)(?:[.-][^/]*)?$/i

/** The package in `folder`, as its manifest and licence files say. */
export const readPackage = (folder: string): BundledPackage => {
  const manifest = JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as {
    name?: string
    version?: string
    license?: string | { type?: string }
    licenses?: readonly { type?: string }[]
  }
  const license =
    typeof manifest.license === "string"
      ? manifest.license
      : (manifest.license?.type ??
        manifest.licenses
          ?.map((one) => one.type)
          .filter(Boolean)
          .join(" OR ") ??
        "")
  const texts = readdirSync(folder)
    .filter((file) => licenceFile.test(file))
    .toSorted()
    .map((file) => ({ file, text: readFileSync(join(folder, file), "utf8").trim() }))
  return {
    name: manifest.name ?? folder.split("/").at(-1)!,
    version: manifest.version ?? "",
    license,
    texts,
  }
}

/** The packages the modules `ids` come from, once each, by name and version. */
export const bundledPackages = (
  ids: Iterable<string>,
  read: (folder: string) => BundledPackage = readPackage,
): BundledPackage[] => {
  const folders = new Set<string>()
  for (const id of ids) {
    const folder = packageFolderOf(id)
    if (folder !== undefined) folders.add(folder)
  }
  const found = new Map<string, BundledPackage>()
  for (const folder of folders) {
    const bundled = read(folder)
    found.set(`${bundled.name}@${bundled.version}`, bundled)
  }
  return [...found.values()].toSorted((a, b) =>
    a.name === b.name ? a.version.localeCompare(b.version) : a.name.localeCompare(b.name),
  )
}

/** A package that says nothing of its licence: no `license` field and no licence file. */
export const unlicensed = (packages: readonly BundledPackage[]): BundledPackage[] =>
  packages.filter((bundled) => bundled.license === "" && bundled.texts.length === 0)

const rule = "-".repeat(80)

/** The notices' text: a header, then each package with its licence's name and texts. */
export const noticesText = (packages: readonly BundledPackage[]): string =>
  [
    "Third-party software in this part of Novadeck, and the licences it is used under.",
    "Novadeck itself is under the GNU General Public License, version 3 or later (LICENSE).",
    "",
    ...packages.flatMap((bundled) => [
      rule,
      `${bundled.name} ${bundled.version}`.trim(),
      `License: ${bundled.license || "see below"}`,
      ...(bundled.texts.length === 0
        ? ["(The package ships no licence file; its manifest names the licence above.)"]
        : bundled.texts.flatMap(({ file, text }) => ["", `${file}:`, "", text])),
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
 * `frameBundles` builds apart and watches by file). A package that names no licence at all
 * fails the build, as it can't be shipped without one.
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
          `These bundled packages name no licence, so the build can't ship them: ${missing.map((one) => `${one.name}@${one.version}`).join(", ")}`,
        )
      this.emitFile({ type: "asset", fileName: noticesFile, source: noticesText(packages) })
    },
  }
}
