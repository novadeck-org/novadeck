import { readFileSync } from "node:fs"
import { dirname, join, relative } from "node:path"

import { type BundledPackage, held, heldText, licenceFiles } from "./third-party-notices.ts"

// The licences of what a Rust binary links: its crates, from `cargo metadata`, and what the
// toolchain links into every binary (the standard library, and musl where it is linked
// statically), in the shape `noticesText` writes, as a bundle's packages are.

/** The part of `cargo metadata --format-version 1` this reads. */
export type CargoMetadata = {
  readonly packages: readonly {
    readonly id: string
    readonly name: string
    readonly version: string
    readonly license?: string | null
    readonly license_file?: string | null
    readonly manifest_path: string
    readonly targets: readonly { readonly kind: readonly string[] }[]
  }[]
  readonly resolve: {
    readonly root: string | null
    readonly nodes: readonly {
      readonly id: string
      readonly deps: readonly {
        readonly pkg: string
        readonly dep_kinds: readonly { readonly kind: string | null }[]
      }[]
    }[]
  }
}

export type Crate = CargoMetadata["packages"][number]

/**
 * The crates the root links, for the platform the metadata was filtered for: those it reaches by
 * normal dependencies. A build dependency or a procedural macro runs while it compiles, and
 * none of its code is in the binary, so it isn't followed. The root itself isn't among them.
 */
export const linkedCrates = (metadata: CargoMetadata): Crate[] => {
  const { root } = metadata.resolve
  if (root === null) throw new Error("cargo metadata names no root package")
  const packages = new Map(metadata.packages.map((crate) => [crate.id, crate]))
  const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]))
  const macro = (id: string) =>
    packages.get(id)?.targets.some((target) => target.kind.includes("proc-macro")) === true
  const seen = new Set<string>()
  const visit = (id: string): void => {
    if (seen.has(id)) return
    seen.add(id)
    for (const dep of nodes.get(id)?.deps ?? [])
      if (dep.dep_kinds.some(({ kind }) => kind === null) && !macro(dep.pkg)) visit(dep.pkg)
  }
  visit(root)
  seen.delete(root)
  return [...seen].map((id) => packages.get(id)!)
}

/** A crate as the notices list it: its licence, and its licence files' texts. */
export const readCrate = (crate: Crate): BundledPackage => {
  const folder = dirname(crate.manifest_path)
  const files = licenceFiles(folder).map((file) => join(folder, file))
  // A crate may name its licence's file (`license-file`) anywhere in it.
  const named = crate.license_file ? join(folder, crate.license_file) : undefined
  if (named !== undefined && !files.includes(named)) files.push(named)
  const texts = files.map((file) => ({
    file: relative(folder, file).split("\\").join("/"),
    text: readFileSync(file, "utf8").trim(),
  }))
  // One that ships none has its text held here, as a package does (`held`).
  const own = held[crate.name]
  return {
    name: crate.name,
    version: crate.version,
    license: crate.license ?? "",
    texts:
      texts.length === 0 && own !== undefined
        ? [{ file: `${own} (held by Novadeck)`, text: heldText(own) }]
        : texts,
  }
}

/** The standard library's notices file, the Rust project's own, in a toolchain's sysroot. */
export const libraryNotices = (sysroot: string): string =>
  join(sysroot, "share", "doc", "rust", "COPYRIGHT-library.html")

/** The file the standard library's notices ship as, beside the binary. */
export const libraryNoticesFile = "RUST_LIBRARY_NOTICES.html"

/**
 * What the toolchain links into a binary for `triples`: the standard library, whose notices
 * ship whole beside it (`libraryNoticesFile`, where `withLibraryNotices`: a distribution's own
 * Rust may lack them), and musl where a triple links it statically. Two need none: LLVM's
 * libunwind, linked with musl, whose licence's exception waives the notice for compiled code,
 * and the MSVC C runtime Windows links statically (`+crt-static`), which Microsoft's terms for
 * its redistributable code let ship without one.
 */
export const toolchainPackages = (
  rust: string,
  triples: readonly string[],
  withLibraryNotices = true,
): BundledPackage[] => [
  {
    name: "Rust standard library",
    version: rust,
    license: "Apache-2.0 OR MIT",
    texts: [
      {
        file: libraryNoticesFile,
        text: withLibraryNotices
          ? `Its notices, the Rust project's own (COPYRIGHT-library), are in ${libraryNoticesFile} beside this file.`
          : "Its notices, the Rust project's own (COPYRIGHT-library), weren't in the toolchain this was built with: see https://github.com/rust-lang/rust.",
      },
    ],
  },
  ...(triples.some((triple) => triple.endsWith("-musl"))
    ? [
        {
          name: "musl libc",
          version: "",
          license: "MIT",
          texts: [{ file: "COPYRIGHT", text: heldText("musl.txt") }],
        },
      ]
    : []),
]

/** Each crate once, by name and version, in order, from the crates of several platforms. */
export const uniqueCrates = (crates: readonly Crate[]): Crate[] =>
  [...new Map(crates.map((crate) => [`${crate.name}@${crate.version}`, crate])).values()].toSorted(
    (a, b) =>
      a.name === b.name ? a.version.localeCompare(b.version) : a.name.localeCompare(b.name),
  )
