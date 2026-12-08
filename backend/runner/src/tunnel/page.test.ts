import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { pagePolicy } from "../page.js"
import { describe, expect, it as base } from "../test.js"
import { pathOk, TunnelPage, tunnelIndex, tunnelPolicy } from "./page.js"

const it = base.extend<{ directory: () => string }>({
  directory: async ({ resources }, use) => {
    await use(() => {
      const path = mkdtempSync(join(tmpdir(), "novadeck-tunnel-page-"))
      resources.defer(() => rmSync(path, { recursive: true, force: true }))
      return path
    })
  },
})

const origin = "https://cc5gqlek2e2rhfy6rnliqgvlrp.novadeck.link"
const policy =
  "default-src 'self'; script-src 'self'; connect-src 'self' wss:; frame-src 'self'; img-src 'self' data:"
const index = `<!doctype html><html><head>
  <meta http-equiv="Content-Security-Policy" content="${policy}" />
  <title>Novadeck</title></head><body></body></html>`
const frame = `<!doctype html><html><head>
  <meta http-equiv="Content-Security-Policy" content="script-src 'sha256-x' blob:" /></head></html>`

describe("the tunnel's page", () => {
  it("narrows connect-src to the slot, forbids forms, and keeps the build's frame-src", () => {
    expect(tunnelPolicy(policy, origin)).toBe(
      `default-src 'self'; script-src 'self'; frame-src 'self'; img-src 'self' data:; connect-src ${origin} ${origin.replace("https", "wss")}; form-action 'none'`,
    )
    const html = tunnelIndex(index, origin, "ab".repeat(32))!
    expect(pagePolicy(html)).toBe(tunnelPolicy(policy, origin))
    expect(html).toContain('<meta name="novadeck-transport" content="tunnel" />')
    expect(html).toContain(`content="/loader/viewer-frame/${"ab".repeat(32)}.html"`)
    expect(tunnelIndex("<html><head></head></html>", origin, undefined)).toBeUndefined()
  })

  it("lists every file with its hash and headers, index.html in its tunnel form", async ({
    directory,
  }) => {
    const folder = directory()
    writeFileSync(join(folder, "index.html"), index)
    writeFileSync(join(folder, "viewer-frame.html"), frame)
    mkdirSync(join(folder, "assets"))
    writeFileSync(join(folder, "assets", "app-1a2b.js"), "console.log(1)")
    mkdirSync(join(folder, ".vite"))
    writeFileSync(join(folder, ".vite", "manifest.json"), "{}")
    writeFileSync(join(folder, ".hidden"), "no")
    const outsider = join(directory(), "secret.txt")
    writeFileSync(outsider, "secret")
    symlinkSync(outsider, join(folder, "leak.txt"))
    const page = new TunnelPage(folder)
    const manifest = (await page.manifest(origin))!
    expect(manifest.files.map((file) => file.path)).toEqual([
      "assets/app-1a2b.js",
      "index.html",
      "viewer-frame.html",
    ])
    const frameHash = createHash("sha256").update(frame).digest("hex")
    expect(manifest.viewerFrame).toBe(frameHash)
    const indexFile = manifest.files.find((file) => file.path === "index.html")!
    expect(indexFile.headers).toMatchObject({
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": `${tunnelPolicy(policy, origin)}; frame-ancestors 'none'`,
      "Cross-Origin-Opener-Policy": "same-origin",
    })
    expect(indexFile.headers["X-Frame-Options"]).toBeUndefined()
    const frameFile = manifest.files.find((file) => file.path === "viewer-frame.html")!
    expect(frameFile.headers).toMatchObject({ "X-Frame-Options": "SAMEORIGIN" })
    expect(
      manifest.files.find((file) => file.path === "assets/app-1a2b.js")!.headers,
    ).toMatchObject({ "Cache-Control": "public, max-age=31536000, immutable" })
    // Each file is the bytes its hash names.
    for (const file of manifest.files) {
      // eslint-disable-next-line no-await-in-loop -- Each checked in turn.
      const bytes = (await page.file(origin, file.path))!
      expect(createHash("sha256").update(bytes).digest("hex")).toBe(file.sha256)
      expect(bytes.byteLength).toBe(file.size)
    }
    expect(await page.file(origin, ".vite/manifest.json")).toBeUndefined()
    expect(await page.file(origin, "leak.txt")).toBeUndefined()
    expect(await page.file(origin, "../secret.txt")).toBeUndefined()
  })

  it("leaves out only a bad entry, never the whole build", async ({ directory }) => {
    const folder = directory()
    writeFileSync(join(folder, "index.html"), index)
    writeFileSync(join(folder, "a%20b.js"), "1")
    symlinkSync(join(folder, "gone.js"), join(folder, "dangling.js"))
    symlinkSync(join(folder, "loop-b.js"), join(folder, "loop-a.js"))
    symlinkSync(join(folder, "loop-a.js"), join(folder, "loop-b.js"))
    // A viewers' frame that leads outside: neither listed nor named by its hash.
    const outsider = join(directory(), "frame.html")
    writeFileSync(outsider, frame)
    symlinkSync(outsider, join(folder, "viewer-frame.html"))
    const manifest = (await new TunnelPage(folder).manifest(origin))!
    expect(manifest.files.map((file) => file.path)).toEqual(["a%20b.js", "index.html"])
    expect(manifest.viewerFrame).toBeUndefined()
  })

  it("leaves out a name the loader refuses, and says why it serves no build", async ({
    directory,
  }) => {
    const folder = directory()
    writeFileSync(join(folder, "index.html"), index)
    mkdirSync(join(folder, "fonts"))
    writeFileSync(join(folder, "fonts", "Icon#1.woff"), "1")
    // Windows has no file named so: `pathOk` below checks it there.
    if (process.platform !== "win32") writeFileSync(join(folder, "what?.js"), "1")
    // A path over 512 characters, in folders as no one name may be that long.
    const deep = join(folder, "n".repeat(200), "n".repeat(200))
    mkdirSync(deep, { recursive: true })
    writeFileSync(join(deep, `${"n".repeat(200)}.js`), "1")
    const page = new TunnelPage(folder)
    expect((await page.manifest(origin))!.files.map((file) => file.path)).toEqual(["index.html"])
    expect(page.why).toBeUndefined()
    expect(pathOk("a/b.js")).toBe(true)
    for (const path of ["a//b.js", "a\\b.js", "a\0b", "what?.js", "x".repeat(513)])
      expect(pathOk(path)).toBe(false)
    const none = new TunnelPage(undefined)
    expect(await none.manifest(origin)).toBeUndefined()
    expect(none.why).toBe("This runner has no web build.")
  })

  it("refuses a build with a file over what a phone takes in one message", async ({
    directory,
  }) => {
    const folder = directory()
    writeFileSync(join(folder, "index.html"), index)
    writeFileSync(join(folder, "worker.js"), Buffer.alloc(40 * 1024 * 1024))
    const page = new TunnelPage(folder)
    expect(await page.manifest(origin)).toBeUndefined()
    expect(page.why).toBe("worker.js is over the 40 MiB a phone takes in one file.")
  })

  it("narrows the page's policy, not one in a comment before it", () => {
    const commented = index.replace(
      "<head>",
      `<head><!-- <meta http-equiv="Content-Security-Policy" content="default-src *" /> -->`,
    )
    const html = tunnelIndex(commented, origin, undefined)!
    expect(pagePolicy(html)).toBe(tunnelPolicy(policy, origin))
    expect(html).toContain('content="default-src *"')
  })

  it("reads a build rebuilt in place again", async ({ directory }) => {
    const folder = directory()
    writeFileSync(join(folder, "index.html"), index)
    const page = new TunnelPage(folder)
    const first = (await page.manifest(origin))!
    expect((await page.manifest(origin))!.build).toBe(first.build)
    writeFileSync(join(folder, "assets.js"), "2")
    writeFileSync(join(folder, "index.html"), index)
    utimesSync(join(folder, "index.html"), new Date(), new Date(Date.now() + 5_000))
    const second = (await page.manifest(origin))!
    expect(second.build).not.toBe(first.build)
    expect(second.files.map((file) => file.path)).toContain("assets.js")
  })

  it("serves nothing without a build, or with an index.html that says no policy", async ({
    directory,
  }) => {
    expect(await new TunnelPage(undefined).manifest(origin)).toBeUndefined()
    const folder = directory()
    writeFileSync(join(folder, "index.html"), "<html><head></head></html>")
    expect(await new TunnelPage(folder).manifest(origin)).toBeUndefined()
  })
  it("reads its index again for a new slot's origin, as Forget or a new relay makes one", async ({
    directory,
  }) => {
    const folder = directory()
    writeFileSync(join(folder, "index.html"), index)
    const page = new TunnelPage(folder)
    const other = "https://n4bswgzlomrqxezltmvzhezlqmr.novadeck.link"
    const [first, second] = await Promise.all([page.manifest(origin), page.manifest(other)])
    const policyOf = async (at: string) =>
      pagePolicy(Buffer.from((await page.file(at, "index.html"))!).toString("utf8"))
    expect(first!.build).not.toBe(second!.build)
    expect(await policyOf(origin)).toContain(`connect-src ${origin} `)
    expect(await policyOf(other)).toContain(`connect-src ${other} `)
  })
})
