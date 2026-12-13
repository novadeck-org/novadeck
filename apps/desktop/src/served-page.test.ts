import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { servedSources } from "@novadeck/build-kit/connect-sources"
import { afterAll, beforeAll } from "vitest"

import { difference } from "../../../scripts/build-server/check"
import { buildServedPage, takeBuild } from "../../../scripts/build-server/web"
import { describe, expect, it } from "./test"

// `pnpm build:server`'s page, served by a runner started from its own command (the runner
// package's dist, which this package's build builds first), as a server nobody signed in to.
const cli = fileURLToPath(new URL("../../../backend/runner/dist/cli.js", import.meta.url))
const token = "novadeck-served-page-tests-only-not-a-production-credential"

let root: string
let web: string
let runner: ChildProcess | undefined
let origin: string
let port: string

// What the runner's command is started with: a scratch home and data, never the person's.
const environment = (): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH,
  SystemRoot: process.env.SystemRoot,
  HOME: join(root, "home"),
  USERPROFILE: join(root, "home"),
  XDG_CONFIG_HOME: join(root, "home", ".config"),
  XDG_DATA_HOME: join(root, "home", ".local", "share"),
  XDG_STATE_HOME: join(root, "home", ".local", "state"),
  HOST: "127.0.0.1",
  NOVADECK_TOKEN: token,
  NOVADECK_DATABASE: join(root, "data", "workspace.sqlite"),
  NOVADECK_WEB: web,
  PORT: port,
  // Where its sign-in links point: the page itself.
  NOVADECK_PUBLIC_URL: `http://127.0.0.1:${port}`,
  ...(process.platform === "win32" ? { COMSPEC: "cmd.exe" } : { SHELL: "/bin/sh" }),
})

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "novadeck-served-")))
  web = join(root, "web")
  await mkdir(join(root, "home"))
  await mkdir(join(root, "data"))
  // No env file of its own: the runner reads one from where it starts.
  await writeFile(join(root, ".env"), "")
  buildServedPage(web, { quiet: true })
  // A free port, as the link the runner makes names it.
  port = await new Promise<string>((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port: free } = probe.address() as { port: number }
      probe.close(() => resolve(String(free)))
    })
  })
  const started = spawn(process.execPath, [cli], {
    cwd: root,
    env: environment(),
    stdio: ["ignore", "pipe", "pipe"],
  })
  runner = started
  origin = await new Promise<string>((resolve, reject) => {
    let said = ""
    started.stdout.setEncoding("utf8")
    started.stdout.on("data", (chunk: string) => {
      said += chunk
      const listening = /listening at (http:\/\/\S+)/.exec(said)
      if (listening) resolve(listening[1]!)
    })
    started.on("exit", (code) => reject(new Error(`The runner exited (${code}): ${said}`)))
  })
}, 180_000)

afterAll(async () => {
  if (runner?.exitCode === null) {
    const exited = new Promise((resolve) => runner?.once("exit", resolve))
    runner.kill()
    await exited
  }
  await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
})

describe("the page a runner serves", () => {
  it("is built to reach only its runner and other machines over wss:", async () => {
    const html = await readFile(join(web, "index.html"), "utf8")
    expect(html).toMatch(new RegExp(`connect-src ${servedSources.join(" ")};`))
    expect(html).not.toContain("127.0.0.1")
  })

  // The build's files, as the page's build writes them beside its folder (the runner's
  // tunnel/build.ts): what a phone loads over the tunnel, which a release signs.
  it("is built with a manifest of what a phone loads, the index in its tunnel form", async () => {
    type Manifest = {
      files: {
        path: string
        file: string
        size: number
        sha256: string
        headers: Record<string, string>
      }[]
      viewerFrame?: string
    }
    const bytes = await readFile(join(root, "build.manifest"))
    const manifest = JSON.parse(bytes.toString("utf8")) as Manifest
    const paths = manifest.files.map((file) => file.path)
    expect(paths).toEqual(paths.toSorted())
    expect(paths).toContain("index.html")
    expect(paths).not.toContain("index.tunnel.html")
    expect(paths.every((path) => !path.split("/").some((part) => part.startsWith(".")))).toBe(true)
    // Each listed file is the bytes its entry names.
    for (const file of manifest.files) {
      // eslint-disable-next-line no-await-in-loop -- Each checked in turn.
      const body = await readFile(join(web, file.file))
      expect(body.byteLength, file.path).toBe(file.size)
      expect(createHash("sha256").update(body).digest("hex"), file.path).toBe(file.sha256)
    }
    // A phone's index is the tunnel's: the same page under a policy that posts no form, told
    // which transport it runs over and where the relay serves its viewers' frame.
    const index = manifest.files.find((file) => file.path === "index.html")!
    expect(index.file).toBe("index.tunnel.html")
    const policy = index.headers["Content-Security-Policy"]!
    expect(policy).toContain(`connect-src ${servedSources.join(" ")}; form-action 'none'`)
    expect(policy.endsWith("; frame-ancestors 'none'")).toBe(true)
    expect(index.headers["Cross-Origin-Opener-Policy"]).toBe("same-origin")
    expect(index.headers["X-Frame-Options"]).toBeUndefined()
    const html = await readFile(join(web, "index.tunnel.html"), "utf8")
    expect(html).toContain('<meta name="novadeck-transport" content="tunnel" />')
    expect(manifest.viewerFrame).toMatch(/^[0-9a-f]{64}$/)
    expect(html).toContain(`content="/loader/viewer-frame/${manifest.viewerFrame}.html"`)
    expect(await readFile(join(web, "index.html"), "utf8")).not.toContain("novadeck-transport")
    // The statement names that manifest, and a build made here has no signature.
    const statement = await readFile(join(root, "build.statement"), "utf8")
    const [format, stated] = statement.split("\n")
    expect(format).toBe("novadeck-web-build/1")
    expect(JSON.parse(stated!)).toEqual({
      version: "0.0.0",
      commit: expect.stringMatching(/^[0-9a-f]{40}$/),
      manifest: createHash("sha256").update(bytes).digest("hex"),
    })
    expect(existsSync(join(root, "build.sig"))).toBe(false)
  })

  // A release builds the page once, and each package takes that build rather than make its own.
  it("is taken from a build made already as it is, its signature with it", async () => {
    const build = join(root, "build")
    await cp(web, join(build, "web"), { recursive: true })
    await Promise.all(
      ["build.manifest", "build.statement"].map((name) => cp(join(root, name), join(build, name))),
    )
    await writeFile(join(build, "build.sig"), Buffer.alloc(64, 1))
    const taken = join(root, "taken", "web")
    const statement = await readFile(join(root, "build.statement"))
    expect(takeBuild(build, taken, { quiet: true })).toBe(
      createHash("sha256").update(statement).digest("hex"),
    )
    expect(difference(taken, build)).toBeUndefined()
    // Taken again without its signature, the last one's is gone.
    await rm(join(build, "build.sig"))
    takeBuild(build, taken, { quiet: true })
    expect(difference(taken, build)).toBeUndefined()
    // A build with a file changed since its manifest was written isn't taken.
    await writeFile(join(build, "web", "theme-boot.js"), "void 1")
    let refused: unknown
    try {
      takeBuild(build, taken, { quiet: true })
    } catch (error) {
      refused = error
    }
    expect(refused).toMatchObject({
      cause: { message: "theme-boot.js isn't the file this build was made with." },
    })
    // What was taken before stays as it was.
    expect(await readFile(join(taken, "theme-boot.js"), "utf8")).not.toBe("void 1")
  }, 60_000)

  it("is 404 until Machines is on, which the runner's sign-in command turns on", async () => {
    expect((await fetch(`${origin}/`)).status).toBe(404)
    const signIn = spawnSync(process.execPath, [cli, "sign-in"], {
      cwd: root,
      env: environment(),
      encoding: "utf8",
      timeout: 30_000,
    })
    expect(signIn.status, signIn.stdout + signIn.stderr).toBe(0)
    expect(signIn.stdout).toContain("Machines is on now")
    expect(signIn.stdout).toMatch(
      new RegExp(`^http://127\\.0\\.0\\.1:${port}/#sign-in=[0-9A-Z-]{19}$`, "m"),
    )

    const page = await fetch(`${origin}/`)
    expect(page.status).toBe(200)
    const html = await page.text()
    // The header is the page's own policy, as the build wrote it.
    const policy = page.headers.get("content-security-policy")
    expect(policy).toContain(`connect-src ${servedSources.join(" ")};`)
    expect(html.replace(/\s+/g, " ")).toContain(`content="${policy}"`)
    expect(page.headers.get("cache-control")).toBe("no-store")

    const script = /<script type="module" crossorigin src="\.\/(assets\/[^"]+\.js)"/.exec(html)
    expect(script).not.toBeNull()
    const asset = await fetch(`${origin}/${script![1]}`)
    expect(asset.status).toBe(200)
    expect(asset.headers.get("content-type")).toBe("text/javascript; charset=utf-8")
    expect(asset.headers.get("cache-control")).toContain("immutable")
    expect((await fetch(`${origin}/api/status`)).status).toBe(200)
    // The tunnel's index is a phone's over the tunnel alone.
    expect((await fetch(`${origin}/index.tunnel.html`)).status).toBe(404)
  }, 60_000)
})
