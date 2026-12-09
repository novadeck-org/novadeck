import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import {
  type CargoMetadata,
  type Crate,
  libraryNoticesFile,
  linkedCrates,
  readCrate,
  toolchainPackages,
  uniqueCrates,
} from "./cargo-notices.ts"

const crate = (name: string, kind = "lib", manifest = `/r/${name}/Cargo.toml`): Crate => ({
  id: name,
  name,
  version: "1.0.0",
  license: "MIT",
  manifest_path: manifest,
  targets: [{ kind: [kind] }],
})

const normal = [{ kind: null }]
const build = [{ kind: "build" }]
const dev = [{ kind: "dev" }]

describe("the crates a binary links", () => {
  const metadata: CargoMetadata = {
    packages: [
      crate("relay", "bin"),
      crate("tokio"),
      crate("mio"),
      crate("serde_derive", "proc-macro"),
      crate("syn"),
      crate("cc"),
      crate("tempfile"),
    ],
    resolve: {
      root: "relay",
      nodes: [
        {
          id: "relay",
          deps: [
            { pkg: "tokio", dep_kinds: normal },
            { pkg: "serde_derive", dep_kinds: normal },
            { pkg: "cc", dep_kinds: build },
            { pkg: "tempfile", dep_kinds: dev },
          ],
        },
        { id: "tokio", deps: [{ pkg: "mio", dep_kinds: [...build, ...normal] }] },
        { id: "mio", deps: [] },
        { id: "serde_derive", deps: [{ pkg: "syn", dep_kinds: normal }] },
        { id: "syn", deps: [] },
        { id: "cc", deps: [] },
        { id: "tempfile", deps: [] },
      ],
    },
  }

  it("are those its normal dependencies reach, without the root", () => {
    expect(linkedCrates(metadata).map(({ name }) => name)).toEqual(["tokio", "mio"])
  })

  it("leave out a procedural macro and what only it uses, and build and dev dependencies", () => {
    const names = linkedCrates(metadata).map(({ name }) => name)
    expect(names).not.toContain("serde_derive")
    expect(names).not.toContain("syn")
    expect(names).not.toContain("cc")
    expect(names).not.toContain("tempfile")
  })

  it("need a root", () => {
    expect(() =>
      linkedCrates({ ...metadata, resolve: { ...metadata.resolve, root: null } }),
    ).toThrow(/no root/)
  })

  it("are listed once each, by name and version, from several platforms", () => {
    const windows = { ...crate("windows-sys"), version: "0.61.0" }
    expect(
      uniqueCrates([crate("tokio"), windows, crate("mio"), crate("tokio")]).map(({ name }) => name),
    ).toEqual(["mio", "tokio", "windows-sys"])
  })
})

describe("a crate's licence", () => {
  const made: string[] = []
  afterEach(() => made.splice(0).forEach((folder) => rmSync(folder, { recursive: true })))
  const folderWith = (files: Record<string, string>): string => {
    const folder = mkdtempSync(join(tmpdir(), "crate-"))
    made.push(folder)
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(join(folder, file, ".."), { recursive: true })
      writeFileSync(join(folder, file), text)
    }
    return folder
  }

  it("is its licence files' texts, and the one its manifest names", () => {
    const folder = folderWith({
      "Cargo.toml": "",
      "LICENSE-MIT": "MIT text\n",
      "license-apache-2.0": "Apache text",
      "docs/TERMS": "terms",
      "src/license.rs": "code",
    })
    const read = readCrate({
      ...crate("windows-sys", "lib", join(folder, "Cargo.toml")),
      license: "MIT OR Apache-2.0",
      license_file: "docs/TERMS",
    })
    expect(read).toEqual({
      name: "windows-sys",
      version: "1.0.0",
      license: "MIT OR Apache-2.0",
      texts: [
        { file: "LICENSE-MIT", text: "MIT text" },
        { file: "license-apache-2.0", text: "Apache text" },
        { file: "docs/TERMS", text: "terms" },
      ],
    })
  })
})

describe("what the toolchain links", () => {
  it("is the standard library, pointed to its own notices file", () => {
    const [library, ...rest] = toolchainPackages("1.99.0", ["x86_64-pc-windows-msvc"])
    expect(library).toMatchObject({ name: "Rust standard library", version: "1.99.0" })
    expect(library!.texts[0]!.text).toContain(libraryNoticesFile)
    expect(rest).toEqual([])
  })

  it("says where to find the standard library's notices when the toolchain had none", () => {
    const [library] = toolchainPackages("1.99.0", ["x86_64-unknown-linux-gnu"], false)
    expect(library!.texts[0]!.text).not.toContain(libraryNoticesFile)
    expect(library!.texts[0]!.text).toContain("https://github.com/rust-lang/rust")
  })

  it("adds musl, with its text, where a target links it statically", () => {
    const musl = toolchainPackages("1.99.0", ["x86_64-unknown-linux-musl"])[1]
    expect(musl?.name).toBe("musl libc")
    expect(musl?.texts[0]?.text).toMatch(
      /^musl as a whole is licensed under the following standard MIT license/,
    )
  })
})
