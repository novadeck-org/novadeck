import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import {
  type BundledPackage,
  bundledPackages,
  noticesText,
  packageFolderOf,
  readPackage,
  thirdPartyNotices,
  unlicensed,
} from "./third-party-notices.ts"

describe("a bundled module's package", () => {
  it("is the folder after its last node_modules, with its scope", () => {
    expect(packageFolderOf("/r/node_modules/.pnpm/ws@8.22.2/node_modules/ws/lib/sender.js")).toBe(
      "/r/node_modules/.pnpm/ws@8.22.2/node_modules/ws",
    )
    expect(
      packageFolderOf("/r/node_modules/.pnpm/@noble+hashes@1/node_modules/@noble/hashes/sha2.js"),
    ).toBe("/r/node_modules/.pnpm/@noble+hashes@1/node_modules/@noble/hashes")
  })

  it("reads a bundler's virtual ids, Windows paths and relative ones", () => {
    expect(packageFolderOf("\0/r/node_modules/zod/index.js?commonjs-module")).toBe(
      "/r/node_modules/zod",
    )
    expect(packageFolderOf("C:\\r\\node_modules\\react\\index.js")).toBe("C:/r/node_modules/react")
    expect(packageFolderOf("node_modules/ws/index.js")).toBe("./node_modules/ws")
  })

  it("is none for the workspace's own code and a bundler's helpers", () => {
    expect(packageFolderOf("/r/frontend/ui/src/App.tsx")).toBeUndefined()
    expect(packageFolderOf("\0commonjsHelpers.js")).toBeUndefined()
    expect(packageFolderOf("/r/node_modules/.pnpm/lock.yaml")).toBeUndefined()
    expect(packageFolderOf("/r/node_modules/@scope")).toBeUndefined()
  })
})

describe("the bundle's packages", () => {
  const made: string[] = []
  afterEach(() => made.splice(0).forEach((folder) => rmSync(folder, { recursive: true })))
  const folderWith = (files: Record<string, string>): string => {
    const folder = mkdtempSync(join(tmpdir(), "notices-"))
    made.push(folder)
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(join(folder, file, ".."), { recursive: true })
      writeFileSync(join(folder, file), text)
    }
    return folder
  }

  it("reads a package's licence and its licence files, not other files or folders", () => {
    const folder = folderWith({
      "package.json": JSON.stringify({ name: "ws", version: "8.22.2", license: "MIT" }),
      LICENSE: "Copyright (c) Einar\n",
      "NOTICE.md": "notice\n",
      "README.md": "readme",
      "license.js": "code",
      // A folder named as a licence file is (apart from LICENSE above: macOS and Windows tell
      // names apart only by more than case).
      "notice/index.js": "code",
      "lib/license.js": "code",
    })
    expect(readPackage(folder)).toEqual({
      name: "ws",
      version: "8.22.2",
      license: "MIT",
      texts: [
        { file: "LICENSE", text: "Copyright (c) Einar" },
        { file: "NOTICE.md", text: "notice" },
      ],
    })
  })

  it("reads the licence files in the folders of the files the bundle took", () => {
    const folder = folderWith({
      "package.json": JSON.stringify({ name: "pdfjs-dist", version: "6", license: "Apache-2.0" }),
      LICENSE: "Apache",
      "standard_fonts/LICENSE_FOXIT": "Foxit",
      "standard_fonts/FoxitFixed.pfb": "font",
      "wasm/LICENSE_OPENJPEG": "OpenJPEG",
      "wasm/openjpeg.wasm": "code",
      "cmaps/LICENSE": "Adobe",
    })
    const files = [`${folder}/standard_fonts/FoxitFixed.pfb`, `${folder}/wasm/openjpeg.wasm`]
    expect(readPackage(folder, files).texts.map(({ file }) => file)).toEqual([
      "LICENSE",
      "standard_fonts/LICENSE_FOXIT",
      "wasm/LICENSE_OPENJPEG",
    ])
  })

  it("takes the text held here for a package that ships none", () => {
    const folder = folderWith({
      "package.json": JSON.stringify({ name: "@xterm/headless", version: "6", license: "MIT" }),
    })
    const [text] = readPackage(folder).texts
    expect(text?.file).toBe("xterm.js.txt (held by Novadeck)")
    expect(text?.text).toMatch(/^Copyright \(c\) .*The xterm\.js authors/)
  })

  it("reads the older licence forms", () => {
    const one = folderWith({
      "package.json": JSON.stringify({ name: "a", version: "1", license: { type: "BSD" } }),
    })
    const two = folderWith({
      "package.json": JSON.stringify({ name: "b", version: "1", licenses: [{ type: "MIT" }] }),
    })
    const three = folderWith({
      "package.json": JSON.stringify({ name: "c", version: "1", license: ["MIT", "Apache-2.0"] }),
    })
    expect(readPackage(one).license).toBe("BSD")
    expect(readPackage(two).license).toBe("MIT")
    expect(readPackage(three).license).toBe("MIT OR Apache-2.0")
  })

  const fake =
    (packages: Record<string, BundledPackage>) =>
    (folder: string): BundledPackage =>
      packages[folder]!

  it("lists each package once, by name and version, in order", () => {
    const ws = { name: "ws", version: "8", license: "MIT", texts: [] }
    const zodOld = { name: "zod", version: "3", license: "MIT", texts: [] }
    const zod = { name: "zod", version: "4", license: "MIT", texts: [] }
    const found = bundledPackages(
      [
        "/r/node_modules/zod/index.js",
        "/r/node_modules/zod/v4.js",
        "/r/a/node_modules/zod/index.js",
        "/r/node_modules/ws/index.js",
        "/r/src/own.ts",
      ],
      fake({
        "/r/node_modules/zod": zod,
        "/r/a/node_modules/zod": zodOld,
        "/r/node_modules/ws": ws,
      }),
    )
    expect(found).toEqual([ws, zodOld, zod])
  })

  it("finds a package without its licence's text, named or not", () => {
    const none = { name: "none", version: "1", license: "", texts: [] }
    const named = { name: "named", version: "1", license: "MIT", texts: [] }
    const fileOnly = {
      name: "file",
      version: "1",
      license: "",
      texts: [{ file: "LICENSE", text: "x" }],
    }
    expect(unlicensed([none, named, fileOnly])).toEqual([none, named])
  })

  it("writes each package with its licence's texts", () => {
    const text = noticesText([
      { name: "ws", version: "8", license: "MIT", texts: [{ file: "LICENSE", text: "ws text" }] },
      { name: "tiny", version: "1", license: "", texts: [{ file: "COPYING", text: "c" }] },
    ])
    expect(text).toContain("ws 8\nLicense: MIT\n\nLICENSE:\n\nws text")
    expect(text).toContain("tiny 1\nLicense: see below\n\nCOPYING:\n\nc")
    expect(text).toMatch(/^Third-party software/)
  })
})

describe("the plugin", () => {
  const made: string[] = []
  afterEach(() => made.splice(0).forEach((folder) => rmSync(folder, { recursive: true })))
  // A store with one package that ships its licence and one that doesn't.
  const store = (): string => {
    const root = mkdtempSync(join(tmpdir(), "notices-plugin-"))
    made.push(root)
    const write = (file: string, text: string) => {
      mkdirSync(join(root, file, ".."), { recursive: true })
      writeFileSync(join(root, file), text)
    }
    write(
      "node_modules/ws/package.json",
      JSON.stringify({ name: "ws", version: "8", license: "MIT" }),
    )
    write("node_modules/ws/LICENSE", "ws licence")
    write(
      "node_modules/three/package.json",
      JSON.stringify({ name: "three", version: "1", license: "MIT" }),
    )
    write("node_modules/three/LICENSE", "three licence")
    write(
      "node_modules/bare/package.json",
      JSON.stringify({ name: "bare", version: "1", license: "MIT" }),
    )
    return root
  }
  type Emitted = { fileName: string; source: string }
  const run = (root: string, modules: string[], watched: string[]) => {
    const plugin = thirdPartyNotices()
    const emitted: Emitted[] = []
    const errors: string[] = []
    ;(plugin.configResolved as (config: { root: string }) => void)({ root: join(root, "app") })
    ;(plugin.generateBundle as (this: unknown, options: unknown, bundle: unknown) => void).call(
      {
        getWatchFiles: () => watched,
        emitFile: (file: Emitted) => emitted.push(file),
        error: (message: string) => {
          errors.push(message)
          throw new Error(message)
        },
      },
      {},
      {
        "index.js": { type: "chunk", modules: Object.fromEntries(modules.map((id) => [id, {}])) },
        "style.css": { type: "asset" },
      },
    )
    return { emitted, errors }
  }

  it("lists the chunks' packages and the watched files', from the root a relative id is named from", () => {
    const root = store()
    const { emitted } = run(
      root,
      [
        join(root, "node_modules/ws/index.js"),
        "\0vite/preload-helper.js",
        join(root, "src/own.ts"),
      ],
      // A frame bundle's file, as Vite names some from its root.
      ["../node_modules/three/build/three.module.js"],
    )
    expect(emitted).toHaveLength(1)
    expect(emitted[0]!.fileName).toBe("THIRD_PARTY_NOTICES.txt")
    expect(emitted[0]!.source).toContain("ws 8\nLicense: MIT\n\nLICENSE:\n\nws licence")
    expect(emitted[0]!.source).toContain("three 1\nLicense: MIT\n\nLICENSE:\n\nthree licence")
  })

  it("fails the build for a package without its licence's text", () => {
    const root = store()
    expect(() => run(root, [join(root, "node_modules/bare/index.js")], [])).toThrow(/bare@1/)
  })
})
