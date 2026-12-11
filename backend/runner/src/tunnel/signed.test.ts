import { createHash, webcrypto } from "node:crypto"
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { Hono } from "hono"

import { servePage } from "../page.js"
import { describe, expect, it as base } from "../test.js"
import { readBuild, writeBuild } from "./build.js"
import { probe } from "./probe.js"
import { SignedPage } from "./signed.js"

const it = base.extend<{ build: () => { root: string; web: string } }>({
  build: async ({ resources }, use) => {
    await use(() => {
      const root = mkdtempSync(join(tmpdir(), "novadeck-signed-"))
      resources.defer(() => rmSync(root, { recursive: true, force: true }))
      const web = join(root, "web")
      mkdirSync(join(web, "assets"), { recursive: true })
      writeFileSync(join(web, "index.html"), index)
      writeFileSync(join(web, "assets", "app-1a2b.js"), "console.log(1)")
      return { root, web }
    })
  },
})

const index = `<!doctype html><html><head>
  <meta http-equiv="Content-Security-Policy" content="default-src 'self'; connect-src 'self' ws:" />
  <title>Novadeck</title></head><body></body></html>`
const source = { version: "1.2.3", commit: "c0ffee".padEnd(40, "0") }
const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex")
const held = async (page: SignedPage) => {
  const result = await page.check()
  if ("refused" in result) throw new Error(result.refused)
  return result
}

describe("the build a phone loads, as its release made it", () => {
  it("answers each path with the file the manifest names for it, by the build's id", async ({
    build,
  }) => {
    const { root, web } = build()
    const written = await writeBuild(web, source)
    const page = new SignedPage(web)
    expect(page.stated()).toBe(true)
    const { build: read, files } = await held(page)
    // The exact bytes beside the folder, never made again from what was parsed.
    expect(Buffer.from(read.statement)).toEqual(readFileSync(join(root, "build.statement")))
    expect(Buffer.from(read.manifest)).toEqual(readFileSync(join(root, "build.manifest")))
    expect(read.id).toBe(written.id)
    expect([...files.keys()]).toEqual(["assets/app-1a2b.js", "index.html"])
    // `index.html` is answered by the tunnel's index, which no path of its own names.
    expect(Buffer.from(page.file(read.id, "index.html")!)).toEqual(
      readFileSync(join(web, "index.tunnel.html")),
    )
    expect(page.file(read.id, "index.tunnel.html")).toBeUndefined()
    expect(page.file(read.id, "../build.statement")).toBeUndefined()
    expect(page.file("f".repeat(64), "index.html")).toBeUndefined()
    for (const file of read.files) expect(sha256(page.file(read.id, file.path)!)).toBe(file.sha256)
  })

  it("keeps answering a build a phone began with, once the folder holds the next", async ({
    build,
  }) => {
    const { web } = build()
    const first = await writeBuild(web, source)
    const page = new SignedPage(web)
    await held(page)
    const before = Buffer.from(page.file(first.id, "assets/app-1a2b.js")!).toString()
    // The next build, in place: another file, another statement.
    writeFileSync(join(web, "assets", "app-1a2b.js"), "console.log(2)")
    const second = await writeBuild(web, { ...source, commit: "d".repeat(40) })
    expect((await held(page)).build.id).toBe(second.id)
    expect(Buffer.from(page.file(second.id, "assets/app-1a2b.js")!).toString()).toBe(
      "console.log(2)",
    )
    expect(Buffer.from(page.file(first.id, "assets/app-1a2b.js")!).toString()).toBe(before)
    // And the one before the last is let go.
    await writeBuild(web, { ...source, commit: "e".repeat(40) })
    await held(page)
    expect(page.file(first.id, "assets/app-1a2b.js")).toBeUndefined()
    expect(page.file(second.id, "assets/app-1a2b.js")).toBeDefined()
  })

  it("reads the folder again only once it has changed", async ({ build }) => {
    const { web } = build()
    await writeBuild(web, source)
    const page = new SignedPage(web)
    const [one, two] = await Promise.all([page.check(), page.check()])
    expect(two).toBe(one)
    expect(await page.check()).toBe(one)
    await writeBuild(web, { ...source, version: "1.2.4" })
    expect(await page.check()).not.toBe(one)
  })

  it("says, in words, which file of a changed folder isn't the build's", async ({ build }) => {
    const { root, web } = build()
    await writeBuild(web, source)
    const page = new SignedPage(web)
    const { build: read } = await held(page)
    // Told once the folder is seen to have changed: a file replaced in it, a moment later (a
    // disk's clock ticks in milliseconds).
    await new Promise((resolve) => setTimeout(resolve, 50))
    unlinkSync(join(web, "assets", "app-1a2b.js"))
    writeFileSync(join(web, "assets", "app-1a2b.js"), "console.log(3) // changed")
    expect(await page.check()).toEqual({
      refused: "assets/app-1a2b.js isn't the file this build was made with.",
    })
    // A phone that began with the build still ends with its files, as they were hashed.
    expect(Buffer.from(page.file(read.id, "assets/app-1a2b.js")!).toString()).toBe("console.log(1)")
    writeFileSync(join(root, "build.sig"), "short")
    expect(await page.check()).toEqual({
      refused: "build.sig isn't a signature: it holds 5 bytes.",
    })
  })

  it("states no build for a folder with no statement, and none without a folder", async ({
    build,
  }) => {
    const { web } = build()
    expect(new SignedPage(web).stated()).toBe(false)
    expect(await new SignedPage(web).check()).toEqual({
      refused: `There's no build.statement beside ${web}.`,
    })
    expect(new SignedPage(undefined).stated()).toBe(false)
    expect(await new SignedPage(undefined).check()).toEqual({
      refused: "This runner has no web build.",
    })
  })

  // The same folder serves this network's page and the tunnel's at once: each its own index,
  // under its own policy, and every other file the same bytes.
  it("serves the network's page and the tunnel's from one folder at once, each its own", async ({
    build,
  }) => {
    const { web } = build()
    await writeBuild(web, source)
    expect(await probe(web)).toEqual({ files: 2, rounds: 8 })
    const app = new Hono()
    servePage(app, { folder: web, enabled: () => true })
    const page = new SignedPage(web)
    const { build: read } = await held(page)
    const [lan, tunnel] = await Promise.all([
      app.request("/"),
      Promise.resolve(page.file(read.id, "index.html")!),
    ])
    const entry = read.files.find((file) => file.path === "index.html")!
    expect(sha256(new Uint8Array(await lan.arrayBuffer()))).toBe(
      sha256(readFileSync(join(web, "index.html"))),
    )
    expect(sha256(tunnel)).toBe(entry.sha256)
    expect(lan.headers.get("content-security-policy")).toContain("connect-src 'self' ws:")
    expect(entry.headers["Content-Security-Policy"]).toContain("connect-src 'self' wss:")
    expect(entry.headers["Content-Security-Policy"]).not.toBe(
      lan.headers.get("content-security-policy"),
    )
    // The network's own index is no file of the tunnel's build; the tunnel's is, and a changed
    // one fails the probe, in words.
    writeFileSync(join(web, "index.html"), `${index}<!-- changed -->`)
    expect(await probe(web)).toEqual({ files: 2, rounds: 8 })
    writeFileSync(join(web, "index.tunnel.html"), `${index}<!-- changed -->`)
    await expect(probe(web)).rejects.toThrow(
      "index.tunnel.html isn't the file this build was made with.",
    )
  })
})

// novadeck-link's shared vector, at the commit vector/source.json pins: the build its service
// worker's tests verify, read by the runner that would serve it. CI holds this copy to that
// commit byte for byte (scripts/signed-vector).
describe("the shared signed-build vector", () => {
  const vector = join(import.meta.dirname, "vector")
  const expected = JSON.parse(readFileSync(join(vector, "expected.json"), "utf8")) as {
    id: string
    manifest: string
    responses: { files: { path: string; sha256: string; status: number }[] }[]
  }

  it("is a build this runner reads, under the id the loader computes", async () => {
    const build = await readBuild(join(vector, "web"))
    if ("refused" in build) throw new Error(build.refused)
    expect(build.id).toBe(expected.id)
    expect(sha256(build.manifest)).toBe(expected.manifest)
    expect(build).toMatchObject({
      version: "1.2.3",
      commit: "0123456789abcdef".repeat(2) + "01234567",
    })
    // Its statement and manifest are written with their own whitespace, which is what is signed.
    expect(Buffer.from(build.statement).toString()).toContain('\n  "version": "1.2.3",\n')
    const { jwk } = JSON.parse(readFileSync(join(vector, "public-key.json"), "utf8")) as {
      jwk: webcrypto.JsonWebKey
    }
    const key = await webcrypto.subtle.importKey(
      "jwk",
      jwk,
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    )
    expect(build.signature?.byteLength).toBe(64)
    expect(
      await webcrypto.subtle.verify(
        { name: "ECDSA", hash: "SHA-256" },
        key,
        new Uint8Array(build.signature!),
        new Uint8Array(build.statement),
      ),
    ).toBe(true)
  })

  it("is served file for file as the loader expects it", async () => {
    const page = new SignedPage(join(vector, "web"))
    const { build } = await held(page)
    for (const response of expected.responses) {
      expect(response.files.length).toBe(build.files.length)
      for (const file of response.files) {
        expect(file.path.startsWith("/app/")).toBe(true)
        expect(sha256(page.file(build.id, file.path.slice("/app/".length))!), file.path).toBe(
          file.sha256,
        )
      }
    }
  })

  it("is refused once a file, the manifest or the statement is another", async ({ resources }) => {
    const copy = (): string => {
      const root = mkdtempSync(join(tmpdir(), "novadeck-vector-"))
      resources.defer(() => rmSync(root, { recursive: true, force: true }))
      cpSync(vector, root, { recursive: true })
      return root
    }
    const refusal = async (change: (root: string) => void) => {
      const root = copy()
      change(root)
      const result = await new SignedPage(join(root, "web")).check()
      return "refused" in result ? result.refused : undefined
    }
    expect(await refusal(() => undefined)).toBeUndefined()
    expect(
      await refusal((root) => writeFileSync(join(root, "web", "assets", "app.js"), "changed")),
    ).toBe("assets/app.js isn't the file this build was made with.")
    expect(await refusal((root) => unlinkSync(join(root, "web", "assets", "worker.js")))).toBe(
      "The web build has no assets/worker.js.",
    )
    expect(
      await refusal((root) => {
        const manifest = readFileSync(join(root, "build.manifest"), "utf8")
        writeFileSync(join(root, "build.manifest"), manifest.replace('"size": 121', '"size": 122'))
      }),
    ).toBe("build.statement names another build.manifest than the one beside it.")
    expect(
      await refusal((root) => {
        const statement = readFileSync(join(root, "build.statement"), "utf8")
        writeFileSync(join(root, "build.statement"), statement.replace("375d", "475d"))
      }),
    ).toBe("build.statement names another build.manifest than the one beside it.")
    expect(await refusal((root) => writeFileSync(join(root, "build.sig"), Buffer.alloc(63)))).toBe(
      "build.sig isn't a signature: it holds 63 bytes.",
    )
  })
})
