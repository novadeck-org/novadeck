import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { difference } from "./check.ts"

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

// A build as it is uploaded, and a package's copy of it: the page's folder under another name.
const copies = (): { readonly build: string; readonly served: string; readonly web: string } => {
  const root = mkdtempSync(join(tmpdir(), "novadeck-build-check-"))
  folders.push(root)
  const [build, served] = [join(root, "build"), join(root, "served")]
  for (const [folder, web] of [
    [build, join(build, "web")],
    [served, join(served, "page")],
  ] as const) {
    mkdirSync(join(web, "assets"), { recursive: true })
    mkdirSync(join(web, ".vite"))
    writeFileSync(join(web, "index.html"), "<html></html>")
    writeFileSync(join(web, "assets", "app.js"), "1")
    writeFileSync(join(web, ".vite", "manifest.json"), "{}")
    writeFileSync(join(folder, "build.manifest"), "{}\n")
    writeFileSync(join(folder, "build.statement"), "novadeck-web-build/1\n{}\n")
  }
  return { build, served, web: join(served, "page") }
}

describe("a package's copy of the page's build", () => {
  it("is the build when every file and the files beside it are the same bytes", () => {
    const { build, web } = copies()
    expect(difference(web, build)).toBeUndefined()
  })

  it("isn't with a file changed, missing or added, hidden ones included", () => {
    const { build, web } = copies()
    // A line ending changed, as a checkout or an archive tool may.
    writeFileSync(join(web, "index.html"), "<html></html>\r\n")
    expect(difference(web, build)).toBe("web/index.html isn't the build's.")
    writeFileSync(join(web, "index.html"), "<html></html>")
    writeFileSync(join(web, ".vite", "manifest.json"), "{ }")
    expect(difference(web, build)).toBe("web/.vite/manifest.json isn't the build's.")
    rmSync(join(web, ".vite"), { recursive: true })
    expect(difference(web, build)).toBe("web/.vite/manifest.json is in the build alone.")
    rmSync(join(build, "web", ".vite"), { recursive: true })
    writeFileSync(join(web, "assets", "more.js"), "2")
    expect(difference(web, build)).toBe("web/assets/more.js is in the package alone.")
  })

  it("isn't with another statement, manifest or signature beside it", () => {
    const { build, served, web } = copies()
    writeFileSync(join(served, "build.statement"), "novadeck-web-build/1\n{ }\n")
    expect(difference(web, build)).toBe("build.statement isn't the build's.")
    writeFileSync(join(served, "build.statement"), "novadeck-web-build/1\n{}\n")
    writeFileSync(join(build, "build.sig"), Buffer.alloc(64, 1))
    expect(difference(web, build)).toBe("build.sig is in the build alone.")
    writeFileSync(join(served, "build.sig"), Buffer.alloc(64, 2))
    expect(difference(web, build)).toBe("build.sig isn't the build's.")
    writeFileSync(join(served, "build.sig"), Buffer.alloc(64, 1))
    expect(difference(web, build)).toBeUndefined()
    rmSync(join(build, "build.sig"))
    expect(difference(web, build)).toBe("build.sig is in the package alone.")
  })
})
