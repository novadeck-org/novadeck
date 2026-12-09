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

  it("reads a package's licence and its licence files, not other files", () => {
    const folder = folderWith({
      "package.json": JSON.stringify({ name: "ws", version: "8.22.2", license: "MIT" }),
      LICENSE: "Copyright (c) Einar\n",
      "NOTICE.md": "notice\n",
      "README.md": "readme",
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

  it("reads the older licence forms", () => {
    const one = folderWith({
      "package.json": JSON.stringify({ name: "a", version: "1", license: { type: "BSD" } }),
    })
    const two = folderWith({
      "package.json": JSON.stringify({ name: "b", version: "1", licenses: [{ type: "MIT" }] }),
    })
    expect(readPackage(one).license).toBe("BSD")
    expect(readPackage(two).license).toBe("MIT")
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

  it("finds a package that names no licence", () => {
    const none = { name: "none", version: "1", license: "", texts: [] }
    const fileOnly = {
      name: "file",
      version: "1",
      license: "",
      texts: [{ file: "LICENSE", text: "x" }],
    }
    expect(unlicensed([none, fileOnly])).toEqual([none])
  })

  it("writes each package with its licence's texts", () => {
    const text = noticesText([
      { name: "ws", version: "8", license: "MIT", texts: [{ file: "LICENSE", text: "ws text" }] },
      { name: "tiny", version: "1", license: "ISC", texts: [] },
    ])
    expect(text).toContain("ws 8\nLicense: MIT\n\nLICENSE:\n\nws text")
    expect(text).toContain("tiny 1\nLicense: ISC\n(The package ships no licence file")
    expect(text).toMatch(/^Third-party software/)
  })
})
