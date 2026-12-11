import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { pagePolicy } from "../page.js"
import { describe, expect, it as base } from "../test.js"
import {
  buildFiles,
  readBuild,
  readManifest,
  readStatement,
  signedIndex,
  statementOf,
  writeBuild,
} from "./build.js"
import { TunnelPage } from "./page.js"

const it = base.extend<{ build: () => { readonly root: string; readonly web: string } }>({
  build: async ({ resources }, use) => {
    await use(() => {
      const root = mkdtempSync(join(tmpdir(), "novadeck-web-build-"))
      resources.defer(() => rmSync(root, { recursive: true, force: true }))
      const web = join(root, "web")
      mkdirSync(join(web, "assets"), { recursive: true })
      writeFileSync(join(web, "index.html"), index)
      writeFileSync(join(web, "viewer-frame.html"), frame)
      writeFileSync(join(web, "assets", "app-1a2b.js"), "console.log(1)")
      mkdirSync(join(web, ".vite"))
      writeFileSync(join(web, ".vite", "manifest.json"), "{}")
      return { root, web }
    })
  },
})

const policy =
  "default-src 'self'; script-src 'self'; connect-src 'self' wss:; frame-src 'self'; img-src 'self' data:"
const signedPolicy =
  "default-src 'self'; script-src 'self'; frame-src 'self'; img-src 'self' data:; connect-src 'self' wss:; form-action 'none'"
const index = `<!doctype html><html><head>
  <meta http-equiv="Content-Security-Policy" content="${policy}" />
  <title>Novadeck</title></head><body></body></html>`
const frame = `<!doctype html><html><head>
  <meta http-equiv="Content-Security-Policy" content="script-src 'sha256-x' blob:" /></head></html>`
const source = { version: "1.2.3", commit: "c0ffee".padEnd(40, "0") }
const sha256 = (bytes: string | Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex")

describe("a web build's files", () => {
  it("writes the index's tunnel form, the same for every slot", ({ build }) => {
    const html = signedIndex(index, "ab".repeat(32))!
    expect(pagePolicy(html)).toBe(signedPolicy)
    expect(html).toContain('<meta name="novadeck-transport" content="tunnel" />')
    expect(html).toContain(`content="/loader/viewer-frame/${"ab".repeat(32)}.html"`)
    expect(signedIndex("<html><head></head></html>", undefined)).toBeUndefined()
    build()
  })

  it("lists each path with the file that answers it, sorted, and no hidden file", async ({
    build,
  }) => {
    const { root, web } = build()
    const written = await writeBuild(web, source)
    const tunnel = readFileSync(join(web, "index.tunnel.html"))
    expect(written.files).toEqual([
      {
        path: "assets/app-1a2b.js",
        file: "assets/app-1a2b.js",
        size: 14,
        sha256: sha256("console.log(1)"),
        headers: {
          "Cache-Control": "public, max-age=31536000, immutable",
          "Content-Type": "text/javascript; charset=utf-8",
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
        },
      },
      {
        path: "index.html",
        file: "index.tunnel.html",
        size: tunnel.byteLength,
        sha256: sha256(tunnel),
        headers: {
          "Cache-Control": "no-store",
          "Content-Security-Policy": `${signedPolicy}; frame-ancestors 'none'`,
          "Content-Type": "text/html; charset=utf-8",
          "Cross-Origin-Opener-Policy": "same-origin",
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
        },
      },
      {
        path: "viewer-frame.html",
        file: "viewer-frame.html",
        size: Buffer.byteLength(frame),
        sha256: sha256(frame),
        headers: {
          "Cache-Control": "no-store",
          "Content-Security-Policy": "script-src 'sha256-x' blob:",
          "Content-Type": "text/html; charset=utf-8",
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
          "X-Frame-Options": "SAMEORIGIN",
        },
      },
    ])
    expect(written.viewerFrame).toBe(sha256(frame))
    expect(pagePolicy(tunnel.toString("utf8"))).toBe(signedPolicy)
    // The page's own index stays as it was built, for the runner's own address.
    expect(readFileSync(join(web, "index.html"), "utf8")).toBe(index)
    // The manifest is one line of JSON, and the statement names it by its hash.
    const manifest = readFileSync(join(root, "build.manifest"))
    expect(manifest.toString("utf8")).toBe(
      `${JSON.stringify({ files: written.files, viewerFrame: sha256(frame) })}\n`,
    )
    const statement = readFileSync(join(root, "build.statement"), "utf8")
    expect(statement).toBe(
      `novadeck-web-build/1\n{"version":"1.2.3","commit":"${source.commit}","manifest":"${sha256(manifest)}"}\n`,
    )
    expect(written.id).toBe(sha256(statement))
  })

  it("writes the same bytes for the same folder, and another id for another commit", async ({
    build,
  }) => {
    const { root, web } = build()
    const first = await writeBuild(web, source)
    const manifest = readFileSync(join(root, "build.manifest"))
    // Written again over its own output: the tunnel index is made from the page's, not listed.
    const second = await writeBuild(web, source)
    expect(second.id).toBe(first.id)
    expect(readFileSync(join(root, "build.manifest")).equals(manifest)).toBe(true)
    expect(second.files.map((file) => file.path)).not.toContain("index.tunnel.html")
    const other = await writeBuild(web, { ...source, commit: "d".repeat(40) })
    expect(other.id).not.toBe(first.id)
    expect(Buffer.from(other.manifest).equals(manifest)).toBe(true)
  })

  it("reads back what it wrote, and holds the folder to it", async ({ build }) => {
    const { root, web } = build()
    const written = await writeBuild(web, source)
    const read = await readBuild(web)
    if ("refused" in read) throw new Error(read.refused)
    expect(read).toEqual(written)
    expect(read.signature).toBeUndefined()
    const files = await buildFiles(web, read)
    if ("refused" in files) throw new Error(files.refused)
    expect([...files.keys()]).toEqual(["assets/app-1a2b.js", "index.html", "viewer-frame.html"])
    for (const file of read.files) {
      expect(sha256(files.get(file.path)!)).toBe(file.sha256)
      expect(files.get(file.path)!.byteLength).toBe(file.size)
    }
    expect(Buffer.from(files.get("index.html")!).toString("utf8")).toContain("novadeck-transport")
    // A release's signature is read as its 64 bytes; a file of another length is none.
    writeFileSync(join(root, "build.sig"), Buffer.alloc(64, 7))
    expect(await readBuild(web)).toMatchObject({ signature: new Uint8Array(64).fill(7) })
    writeFileSync(join(root, "build.sig"), Buffer.alloc(71, 7))
    expect(await readBuild(web)).toEqual({
      refused: "build.sig isn't a signature: it holds 71 bytes.",
    })
    // Written again from source, the folder has no signature: it was another statement's.
    await writeBuild(web, source)
    expect(await readBuild(web)).not.toHaveProperty("signature")
  })

  it("writes beside the folder as it is named, when that is a link to it", async ({ build }) => {
    const { root, web } = build()
    const linked = join(root, "linked")
    mkdirSync(linked)
    symlinkSync(web, join(linked, "web"))
    const written = await writeBuild(join(linked, "web"), source)
    const read = await readBuild(join(linked, "web"))
    if ("refused" in read) throw new Error(read.refused)
    expect(read).toEqual(written)
    expect(readFileSync(join(linked, "build.statement"))).toEqual(Buffer.from(written.statement))
    expect(await buildFiles(join(linked, "web"), read)).not.toHaveProperty("refused")
    expect(await readBuild(web)).toEqual({ refused: `There's no build.statement beside ${web}.` })
  })

  it("says which file of a damaged folder isn't the build's", async ({ build }) => {
    const { root, web } = build()
    const written = await writeBuild(web, source)
    writeFileSync(join(web, "assets", "app-1a2b.js"), "console.log(2)")
    expect(await buildFiles(web, written)).toEqual({
      refused: "assets/app-1a2b.js isn't the file this build was made with.",
    })
    writeFileSync(join(web, "assets", "app-1a2b.js"), "console.log(1) // longer")
    expect(await buildFiles(web, written)).toEqual({
      refused: "assets/app-1a2b.js isn't the file this build was made with.",
    })
    rmSync(join(web, "assets", "app-1a2b.js"))
    expect(await buildFiles(web, written)).toEqual({
      refused: "The web build has no assets/app-1a2b.js.",
    })
    // A file that leads outside the folder is no file of the build.
    const outsider = join(root, "outside.js")
    writeFileSync(outsider, "console.log(1)")
    symlinkSync(outsider, join(web, "assets", "app-1a2b.js"))
    expect(await buildFiles(web, written)).toEqual({
      refused: "The web build has no assets/app-1a2b.js.",
    })
    expect(await buildFiles(join(root, "gone"), written)).toEqual({
      refused: `The web build's folder isn't there: ${join(root, "gone")}`,
    })
  })

  it("refuses files beside the folder that state no build", async ({ build }) => {
    const { root, web } = build()
    expect(await readBuild(web)).toEqual({ refused: `There's no build.statement beside ${web}.` })
    await writeBuild(web, source)
    const manifest = readFileSync(join(root, "build.manifest"))
    // One byte of the manifest changed: the statement names the one it was written for.
    writeFileSync(join(root, "build.manifest"), `${manifest.toString("utf8")} `)
    expect(await readBuild(web)).toEqual({
      refused: "build.statement names another build.manifest than the one beside it.",
    })
    writeFileSync(join(root, "build.manifest"), manifest)
    writeFileSync(join(root, "build.statement"), "novadeck-web-build/2\n{}\n")
    expect(await readBuild(web)).toEqual({ refused: "build.statement isn't a build's statement." })
    rmSync(join(root, "build.manifest"))
    expect(await readBuild(web)).toEqual({ refused: `There's no build.manifest beside ${web}.` })
  })

  it("reads a statement only in its one form", () => {
    const manifest = Buffer.from('{"files":[]}\n')
    const statement = statementOf(source, manifest)
    expect(readStatement(statement)).toEqual({ ...source, manifest: sha256(manifest) })
    const text = Buffer.from(statement).toString("utf8")
    for (const other of [
      text.slice(0, -1),
      text.replace("novadeck-web-build/1\n", "novadeck-web-build/1 "),
      text.replace(sha256(manifest), sha256(manifest).toUpperCase()),
      text.replace('"version":"1.2.3"', '"version":1'),
      "novadeck-web-build/1\n[]\n",
      "novadeck-web-build/1\n{\n",
    ])
      expect(readStatement(Buffer.from(other))).toBeUndefined()
  })

  it("reads a manifest only with paths a phone takes, each once, and an index", () => {
    const file = {
      path: "index.html",
      file: "index.tunnel.html",
      size: 1,
      sha256: "a".repeat(64),
      headers: { "Content-Type": "text/html; charset=utf-8" },
    }
    const read = (manifest: unknown) => readManifest(Buffer.from(JSON.stringify(manifest)))
    expect(read({ files: [file] })).toEqual({ files: [file] })
    expect(read({ files: [file], viewerFrame: "b".repeat(64) })).toEqual({
      files: [file],
      viewerFrame: "b".repeat(64),
    })
    for (const manifest of [
      { files: [] },
      { files: [file, file] },
      { files: [{ ...file, path: "app.js" }] },
      { files: [{ ...file, file: "../index.html" }] },
      { files: [{ ...file, file: ".hidden/index.html" }] },
      { files: [{ ...file, size: -1 }] },
      { files: [{ ...file, size: 1.5 }] },
      { files: [{ ...file, size: 40 * 1024 * 1024 }] },
      { files: [{ ...file, sha256: "A".repeat(64) }] },
      { files: [{ ...file, headers: { "Content-Type": 1 } }] },
      { files: [{ ...file, headers: [] }] },
      { files: [file], viewerFrame: "nope" },
      { files: "index.html" },
      [],
    ])
      expect(read(manifest)).toBeUndefined()
    expect(readManifest(Buffer.from("{"))).toBeUndefined()
  })

  it("fails the build for a page a phone couldn't load", async ({ build }) => {
    const { root, web } = build()
    writeFileSync(join(web, "index.html"), "<html><head></head></html>")
    await expect(writeBuild(web, source)).rejects.toThrow("index.html sets no policy of its own.")
    writeFileSync(join(web, "index.html"), index)
    const outsider = join(root, "outside.js")
    writeFileSync(outsider, "1")
    symlinkSync(outsider, join(web, "linked.js"))
    await expect(writeBuild(web, source)).rejects.toThrow("linked.js is a link, not a file.")
    rmSync(join(web, "linked.js"))
    writeFileSync(join(web, "worker.js"), Buffer.alloc(40 * 1024 * 1024))
    await expect(writeBuild(web, source)).rejects.toThrow(
      "worker.js is over the 40 MiB a phone takes in one file.",
    )
    rmSync(join(web, "worker.js"))
    rmSync(join(web, "index.html"))
    await expect(writeBuild(web, source)).rejects.toThrow("No index.html in")
  })

  it("leaves the tunnel index out of the form made for each slot", async ({ build }) => {
    const { web } = build()
    await writeBuild(web, source)
    const origin = "https://cc5gqlek2e2rhfy6rnliqgvlrp.novadeck.link"
    const manifest = (await new TunnelPage(web).manifest(origin))!
    expect(manifest.files.map((file) => file.path)).toEqual([
      "assets/app-1a2b.js",
      "index.html",
      "viewer-frame.html",
    ])
  })
})
