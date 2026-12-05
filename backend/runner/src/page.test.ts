import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { createApp } from "./app.js"
import { pagePolicy } from "./page.js"
import { describe, expect, it } from "./test.js"
import type { Resources } from "./testing/resources.js"

const policy =
  "default-src 'self'; script-src 'self'; connect-src 'self' wss:; style-src 'self' 'unsafe-inline'"

// A web build as `pnpm build:server` leaves it, in a folder of its own, and a secret beside it.
const built = async (resources: Resources) => {
  const root = await mkdtemp(join(tmpdir(), "novadeck-page-"))
  resources.defer(() => rm(root, { recursive: true, force: true }))
  const folder = join(root, "web")
  await mkdir(join(folder, "assets"), { recursive: true })
  await mkdir(join(folder, ".vite"))
  await writeFile(
    join(folder, "index.html"),
    `<!doctype html><html><head>\n<meta charset="UTF-8" />\n<meta\n  http-equiv="Content-Security-Policy"\n  content="${policy}"\n/>\n</head><body></body></html>`,
  )
  await writeFile(join(folder, "bare.html"), "<!doctype html><p>No policy</p>")
  await writeFile(join(folder, "assets", "index-Ab12.js"), "console.log('page')")
  await writeFile(join(folder, "theme-boot.js"), "void 0")
  await writeFile(join(folder, ".vite", "manifest.json"), "{}")
  await writeFile(join(root, "secret.txt"), "not the page's")
  let on = true
  const app = createApp({ page: { folder, enabled: () => on } })
  return {
    folder,
    get: (path: string, method = "GET") => app.request(path, { method }),
    switched: (value: boolean) => {
      on = value
    },
  }
}

describe("the runner's own page", () => {
  it("serves the build's index at /, with the build's own policy as its header", async ({
    resources,
  }) => {
    const { get } = await built(resources)
    const page = await get("/")
    expect(page.status).toBe(200)
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8")
    expect(page.headers.get("content-security-policy")).toBe(policy)
    expect(page.headers.get("cache-control")).toBe("no-store")
    expect(page.headers.get("x-content-type-options")).toBe("nosniff")
    expect(page.headers.get("x-frame-options")).toBe("SAMEORIGIN")
    expect(await page.text()).toContain("<!doctype html>")
    expect((await get("/index.html")).headers.get("content-security-policy")).toBe(policy)
  })

  it("keeps hashed assets for good, and the rest fresh at each load", async ({ resources }) => {
    const { get } = await built(resources)
    const asset = await get("/assets/index-Ab12.js")
    expect(asset.status).toBe(200)
    expect(asset.headers.get("content-type")).toBe("text/javascript; charset=utf-8")
    expect(asset.headers.get("cache-control")).toBe("public, max-age=31536000, immutable")
    expect(asset.headers.get("content-security-policy")).toBeNull()
    expect(await asset.text()).toBe("console.log('page')")
    expect((await get("/theme-boot.js")).headers.get("cache-control")).toBe("no-store")
    const head = await get("/", "HEAD")
    expect(head.status).toBe(200)
    expect(await head.text()).toBe("")
  })

  it("is 404 while the Machines switch is off, and served again once it is on", async ({
    resources,
  }) => {
    const { get, switched } = await built(resources)
    switched(false)
    expect((await get("/")).status).toBe(404)
    expect((await get("/assets/index-Ab12.js")).status).toBe(404)
    switched(true)
    expect((await get("/")).status).toBe(200)
  })

  it("is 404 without a build, and leaves the API as it is", async ({ resources }) => {
    const none = createApp({ page: { folder: undefined, enabled: () => true } })
    expect((await none.request("/")).status).toBe(404)
    const missing = createApp({
      page: { folder: join(tmpdir(), "no-such-web"), enabled: () => true },
    })
    expect((await missing.request("/")).status).toBe(404)
    const { get } = await built(resources)
    expect(await (await get("/api/status")).json()).toEqual({ status: "ready" })
    expect((await get("/api/rpc")).status).toBe(404)
    expect((await get("/missing.js")).status).toBe(404)
    expect((await get("/assets")).status).toBe(404)
    // Only reads.
    expect((await get("/", "POST")).status).toBe(404)
  })

  it("never serves a file outside its folder, or a hidden one", async ({ resources }) => {
    const { get } = await built(resources)
    const paths = [
      "/../secret.txt",
      "/%2e%2e/secret.txt",
      "/assets/..%2f..%2fsecret.txt",
      "/assets/%2e%2e%2f%2e%2e%2fsecret.txt",
      "/..%5csecret.txt",
      "/index.html%00.js",
      "/.vite/manifest.json",
      "/%2evite/manifest.json",
      "/%E0%A4%A",
    ]
    const statuses = await Promise.all(paths.map(async (path) => (await get(path)).status))
    expect(statuses).toEqual(paths.map(() => 404))
  })

  it("serves no page that says no policy of its own", async ({ resources }) => {
    const { get } = await built(resources)
    expect((await get("/bare.html")).status).toBe(404)
  })
})

describe("a page's own policy", () => {
  it("is read from its meta tag, whichever order its attributes come in", () => {
    expect(
      pagePolicy(`<meta http-equiv="Content-Security-Policy" content="default-src 'self'">`),
    ).toBe("default-src 'self'")
    expect(
      pagePolicy(
        `<meta content='connect-src &#39;self&#39; wss:'\n HTTP-EQUIV='content-security-policy'>`,
      ),
    ).toBe("connect-src 'self' wss:")
    expect(pagePolicy(`<meta name="viewport" content="width=device-width">`)).toBeUndefined()
    expect(pagePolicy("<p>none</p>")).toBeUndefined()
  })
})
