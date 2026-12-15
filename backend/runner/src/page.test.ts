import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { connectRunner } from "@novadeck/runner-client"
import { websocket } from "@novadeck/wire/client"
import { Hono } from "hono"
import { WebSocket } from "ws"

import { createApp } from "./app.js"
import { fileOf, pageIn, pagePolicy, servePage } from "./page.js"
import { startServer } from "./server.js"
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

  it("widens connect-src for plain HTTP LAN and injects the randomUUID polyfill", async ({
    resources,
  }) => {
    const { folder } = await built(resources)
    const app = new Hono()
    servePage(app, { folder, enabled: () => true })
    const host = "10.1.1.55:8787"
    const page = await app.request("/", { headers: { host } })
    expect(page.status).toBe(200)
    const header = page.headers.get("content-security-policy")!
    expect(header).toContain(`http://${host}`)
    expect(header).toContain(`ws://${host}`)
    const html = await page.text()
    expect(html).toContain('src="/crypto-randomuuid-polyfill.js"')
    expect(html).not.toMatch(/http-equiv=["']Content-Security-Policy/i)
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

  it("never serves the index's tunnel form, which is a phone's over the tunnel alone", async ({
    resources,
  }) => {
    const { folder, get } = await built(resources)
    await writeFile(
      join(folder, "index.tunnel.html"),
      `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${policy}" /></head></html>`,
    )
    const paths = ["/index.tunnel.html", "/INDEX.TUNNEL.HTML", "//index.tunnel.html/"]
    const statuses = await Promise.all(paths.map(async (path) => (await get(path)).status))
    expect(statuses).toEqual(paths.map(() => 404))
    expect((await get("/index.html")).status).toBe(200)
    // The names Windows opens the same file by: dots or spaces after it, or its unnamed stream.
    for (const alias of [
      "/index.tunnel.html.",
      "/index.tunnel.html%20",
      "/Index.Tunnel.html . .",
      "/index.tunnel.html::$DATA",
      "/index.tunnel.html:$DATA",
    ])
      expect(fileOf(folder, alias), alias).toBeUndefined()
    expect(fileOf(folder, "/index.tunnel.html.map")).toBe(join(folder, "index.tunnel.html.map"))
    expect(fileOf(folder, "/assets/index.tunnel.html")).toBe(
      join(folder, "assets", "index.tunnel.html"),
    )
  })

  it("follows no link out of its folder", async ({ resources }) => {
    const { folder, get } = await built(resources)
    await symlink(join(folder, "..", "secret.txt"), join(folder, "link.txt"))
    await symlink(join(folder, "theme-boot.js"), join(folder, "boot-link.js"))
    expect((await get("/link.txt")).status).toBe(404)
    expect((await get("/boot-link.js")).status).toBe(200)
  })

  it("caches only its own assets folder for good, wherever the folder is", async ({
    resources,
  }) => {
    // A build kept under a folder named `assets` of its own.
    const root = await mkdtemp(join(tmpdir(), "novadeck-page-"))
    resources.defer(() => rm(root, { recursive: true, force: true }))
    const nested = join(root, "assets", "web")
    await mkdir(join(nested, "assets"), { recursive: true })
    await writeFile(join(nested, "theme-boot.js"), "void 0")
    await writeFile(join(nested, "assets", "index-Ab12.js"), "void 0")
    const app = new Hono()
    servePage(app, { folder: nested, enabled: () => true })
    expect((await app.request("/theme-boot.js")).headers.get("cache-control")).toBe("no-store")
    expect((await app.request("/assets/index-Ab12.js")).headers.get("cache-control")).toContain(
      "immutable",
    )
  })

  it("serves no page that says no policy of its own", async ({ resources }) => {
    const { get } = await built(resources)
    expect((await get("/bare.html")).status).toBe(404)
  })
})

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })

describe("a runner serving its page", () => {
  it("signs the page in on the same listener, and says where a browser comes in", async ({
    resources,
  }) => {
    const { folder } = await built(resources)
    const database = await mkdtemp(join(tmpdir(), "novadeck-page-runner-"))
    resources.defer(() => rm(database, { recursive: true, force: true }))
    const token = "novadeck-page-tests-only-not-a-production-credential"
    const port = await freePort()
    const page = `http://127.0.0.1:${port}`
    const server = await startServer({
      port,
      token,
      database: join(database, "workspace.sqlite"),
      publicUrl: page,
      web: folder,
    })
    resources.defer(() => server.close())
    const owner = await connectRunner(websocket(`ws://127.0.0.1:${port}/api/rpc`, { token }))
    resources.defer(() => owner.close())
    // Off: the page is there to serve, but Machines isn't on.
    await expect(owner.devices.door()).resolves.toEqual({ reason: "off" })
    expect((await fetch(`${page}/`)).status).toBe(404)
    await owner.preferences.set("machines", "true", "app")
    await expect(owner.devices.door()).resolves.toEqual({ url: `${page}/` })
    expect((await fetch(`${page}/`)).status).toBe(200)
    // The page signs in where it was served from, and its cookie opens its socket there.
    const { code } = await owner.devices.invite()
    const signedIn = await fetch(`${page}/sign-in`, {
      method: "POST",
      headers: { origin: page, "content-type": "application/json" },
      body: JSON.stringify({ code, name: "Firefox on Android" }),
    })
    expect(signedIn.status).toBe(200)
    const cookie = signedIn.headers.get("set-cookie")!.split(";")[0]!
    const socket = new WebSocket(`ws://127.0.0.1:${port}/api/rpc`, {
      origin: page,
      headers: { cookie },
    })
    resources.defer(() => void socket.terminate())
    await new Promise((resolve, reject) => {
      socket.once("open", resolve)
      socket.once("error", reject)
    })
    const signedOut = await fetch(`${page}/sign-out`, {
      method: "POST",
      headers: { origin: page, cookie },
    })
    expect(signedOut.status).toBe(204)
    await expect(owner.devices.list()).resolves.toEqual([])
  })

  it("has no door without a page build", async ({ resources }) => {
    const database = await mkdtemp(join(tmpdir(), "novadeck-page-runner-"))
    resources.defer(() => rm(database, { recursive: true, force: true }))
    const token = "novadeck-page-tests-only-not-a-production-credential"
    const server = await startServer({
      port: 0,
      token,
      database: join(database, "workspace.sqlite"),
      publicUrl: "https://vps.example.com",
      web: join(database, "no-build"),
    })
    resources.defer(() => server.close())
    const port = Number(new URL(server.origin).port)
    const owner = await connectRunner(websocket(`ws://127.0.0.1:${port}/api/rpc`, { token }))
    resources.defer(() => owner.close())
    await expect(owner.devices.door()).resolves.toEqual({ reason: "no-page" })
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

  it("is the one the browser reads: in the head, outside comments, by its own attributes", () => {
    const meta = `<meta http-equiv="Content-Security-Policy" content="default-src 'self'">`
    expect(pagePolicy(`<!-- ${meta} -->`)).toBeUndefined()
    expect(pagePolicy(`<head></head><body>${meta}</body>`)).toBeUndefined()
    expect(
      pagePolicy(
        `<meta data-content="x" http-equiv="Content-Security-Policy" content="default-src 'self'">`,
      ),
    ).toBe("default-src 'self'")
    expect(
      pagePolicy(
        `<meta http-equiv="Content-Security-Policy" content="connect-src &#x27;self&#x27; wss:">`,
      ),
    ).toBe("connect-src 'self' wss:")
  })

  it("makes a folder a page only with an index.html that says one", async ({ resources }) => {
    const { folder } = await built(resources)
    expect(pageIn(folder)).toBe(true)
    expect(pageIn(undefined)).toBe(false)
    expect(pageIn(join(folder, "missing"))).toBe(false)
    expect(pageIn(join(folder, "assets"))).toBe(false)
    await writeFile(join(folder, "index.html"), "<!doctype html><p>No policy</p>")
    expect(pageIn(folder)).toBe(false)
  })
})
