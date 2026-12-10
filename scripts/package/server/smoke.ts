import { execFileSync, spawn } from "node:child_process"
import { randomBytes } from "node:crypto"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"

// `node scripts/package/server/smoke.ts <tarball>`: unpacks a server tarball into a scratch
// HOME and runs it as a person would, with nothing of this repository on its PATH: the page is
// 404 until `sign-in` turns Machines on, then served with its policy; the link's code signs a
// browser in for an HttpOnly cookie; the tunnel finds its channel library, bundled in; and a
// shell answers through the runner, so node-pty's prebuild loads. Exits 1 with a reason on the
// first thing that fails.

const [tarball] = process.argv.slice(2)
if (!tarball) throw new Error("Give the server tarball to smoke test.")

// Thrown, so the server is stopped and the scratch folder removed on the way out.
const fail = (message: string): never => {
  throw new Error(message)
}

// What of the runner's client this uses: the scripts don't depend on the app's packages, so
// it is loaded from the runner's own dependencies, built, as the desktop app's smoke test does.
type Terminal = AsyncIterable<{ readonly type: string; readonly data: string }> & {
  write(data: string): Promise<void>
}
type Client = {
  projects: { create(input: { id: string; name: string; cwd: string }): Promise<{ id: string }> }
  sessions: {
    create(input: { id: string; projectId: string; name: string }): Promise<{ id: string }>
  }
  terminals: {
    create(input: { id: string; sessionId: string; cols: number; rows: number }): Promise<{
      id: string
    }>
    attach(id: string): Promise<Terminal>
  }
  tunnel: { status(): Promise<{ readonly library?: "present" | "missing" }> }
  close(): Promise<void>
}
const runner = createRequire(resolve(import.meta.dirname, "../../../backend/runner/package.json"))
const load = async <T>(name: string): Promise<T> =>
  (await import(pathToFileURL(runner.resolve(name)).href)) as T
const { connectRunner } = await load<{ connectRunner(transport: unknown): Promise<Client> }>(
  "@novadeck/runner-client",
)
const { websocket } = await load<{ websocket(url: string, options: { token: string }): unknown }>(
  "@novadeck/wire/client",
)

const freePort = () =>
  new Promise<number>((settle, reject) => {
    const server = createServer()
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      const address = server.address()
      server.close(() => settle(typeof address === "object" && address ? address.port : 0))
    })
  })

const scratch = mkdtempSync(join(tmpdir(), "novadeck-server-smoke-"))
const home = join(scratch, "home")
mkdirSync(home)
execFileSync("tar", ["-xzf", resolve(tarball), "-C", scratch])
const folder = join(
  scratch,
  readdirSync(scratch).find((name) => name.startsWith("novadeck-server-")) ?? "missing",
)
const command = join(folder, "bin/novadeck-server")

const port = await freePort()
const origin = `http://127.0.0.1:${port}`
const environment = {
  HOME: home,
  PATH: "/usr/bin:/bin",
  NOVADECK_TOKEN: randomBytes(32).toString("hex"),
  NOVADECK_PUBLIC_URL: origin,
  PORT: String(port),
}

const server = spawn(command, ["start"], {
  env: environment,
  stdio: ["ignore", "pipe", "pipe"],
  detached: true,
})
const output: string[] = []
server.stdout.on("data", (chunk) => output.push(String(chunk)))
server.stderr.on("data", (chunk) => output.push(String(chunk)))
// A tarball without the command fails to start it, which reads as no answer below.
const exited = new Promise<void>((settle) => {
  server.once("exit", () => settle())
  server.once("error", (error) => {
    output.push(String(error))
    settle()
  })
})
// The server's process group: the server, and anything it started there.
const signal = (name: NodeJS.Signals) => {
  try {
    process.kill(-server.pid!, name)
  } catch {}
}
// Stopped as a system stop does: the runner saves its terminals and ends their shells, and
// anything left in its group after 10 s is killed.
const stop = async () => {
  signal("SIGTERM")
  const late = setTimeout(() => signal("SIGKILL"), 10_000)
  await exited
  clearTimeout(late)
}

try {
  // The relay agents' hooks run, built for this architecture.
  execFileSync(join(folder, "relay/novadeck-relay"), ["--version"], { stdio: "pipe" })
  let ready = false
  for (let tries = 0; tries < 60 && !ready; tries += 1) {
    // eslint-disable-next-line no-await-in-loop -- Polled until it answers.
    ready = await fetch(`${origin}/api/status`).then(
      (response) => response.ok,
      () => false,
    )
    // eslint-disable-next-line no-await-in-loop -- Polled until it answers.
    if (!ready) await new Promise((settle) => setTimeout(settle, 500))
  }
  if (!ready) fail(`The server never answered at ${origin}. Its output:\n${output.join("")}`)
  console.log(`The server answers at ${origin}.`)

  const before = await fetch(`${origin}/`)
  if (before.status !== 404) fail(`The page answered ${before.status} with Machines off, not 404.`)

  const signIn = execFileSync(command, ["sign-in"], { env: environment, encoding: "utf8" })
  const link = /#sign-in=([0-9A-Z-]+)/.exec(signIn)
  if (!link) fail(`sign-in printed no link:\n${signIn}`)
  console.log("sign-in printed a link and turned Machines on.")

  const page = await fetch(`${origin}/`)
  const policy = page.headers.get("content-security-policy") ?? ""
  if (page.status !== 200) fail(`The page answered ${page.status} with Machines on.`)
  if (!policy.includes("connect-src 'self' wss:"))
    fail(`The page's policy isn't the served one: ${policy}`)
  console.log("The page is served, with its policy.")

  const trade = await fetch(`${origin}/sign-in`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ code: link![1], name: "Smoke" }),
  })
  const cookie = trade.headers.get("set-cookie") ?? ""
  if (trade.status !== 200 || !/HttpOnly/i.test(cookie))
    fail(`The link's code didn't sign in: ${trade.status} ${await trade.text()}`)
  console.log("The link's code signs a browser in, with an HttpOnly cookie.")

  const client = await connectRunner(
    websocket(`ws://127.0.0.1:${port}/api/rpc`, { token: environment.NOVADECK_TOKEN }),
  )
  try {
    // The runner loads the library as it starts, and says so once it's loaded.
    const read = async (tries: number): Promise<string | undefined> => {
      const status = await client.tunnel.status()
      if (status.library !== undefined || tries === 0) return status.library
      await new Promise((settle) => setTimeout(settle, 100))
      return read(tries - 1)
    }
    const library = await read(50)
    if (library !== "present") fail(`The tunnel's channel library is ${library ?? "not known"}.`)
    console.log("The tunnel finds its channel library.")

    // The runner's bundle and the page ship the licences of the packages they carry
    // (THIRD_PARTY_NOTICES.txt, each beside its code), naming packages each must carry.
    for (const [label, file, carried] of [
      [
        "runner",
        "lib/THIRD_PARTY_NOTICES.txt",
        ["ws", "zod", "@noble/hashes", "@novadeck/link-client"],
      ],
      ["page", "web/THIRD_PARTY_NOTICES.txt", ["react", "@xterm/xterm"]],
      [
        "relay",
        "relay/THIRD_PARTY_NOTICES.txt",
        ["serde_json", "tokio", "Rust standard library", "musl libc"],
      ],
    ] as const) {
      const path = join(folder, file)
      const text = existsSync(path) ? readFileSync(path, "utf8") : ""
      if (!text.startsWith("Third-party software"))
        fail(`The ${label}'s licence notices are missing.`)
      // A package's heading line: its name, then its version (none for musl, built into Rust's).
      const lines = text.split("\n")
      const missing = carried.filter(
        (name) =>
          !lines.some(
            (line) =>
              line === name ||
              (line.startsWith(`${name} `) && /^\d\S*$/.test(line.slice(name.length + 1))),
          ),
      )
      if (missing.length > 0)
        fail(`The ${label}'s licence notices leave out ${missing.join(", ")}.`)
      console.log(`The ${label} carries its licence notices.`)
    }
    if (!existsSync(join(folder, "relay/RUST_LIBRARY_NOTICES.html")))
      fail("The Rust standard library's notices are missing beside the relay.")

    const work = join(scratch, "work")
    mkdirSync(work)
    const project = await client.projects.create({
      id: crypto.randomUUID(),
      name: "Smoke",
      cwd: work,
    })
    const session = await client.sessions.create({
      id: crypto.randomUUID(),
      projectId: project.id,
      name: "Smoke",
    })
    const created = await client.terminals.create({
      id: crypto.randomUUID(),
      sessionId: session.id,
      cols: 80,
      rows: 24,
    })
    const terminal = await client.terminals.attach(created.id)
    let text = ""
    const reading = (async () => {
      for await (const event of terminal) {
        if (event.type === "snapshot") text = event.data
        if (event.type === "output") text += event.data
        if (text.includes("NOVADECK_42")) return true
      }
      return false
    })()
    // The typed echo differs from the output, so only the shell's answer matches.
    await terminal.write('echo NOVADECK_4""2\r')
    const answered = await Promise.race([
      reading,
      new Promise<false>((settle) => setTimeout(() => settle(false), 20_000)),
    ])
    if (!answered) fail(`The shell didn't answer: ${JSON.stringify(text.slice(-400))}`)
    console.log("A shell answers through the server's runner.")
  } finally {
    await client.close()
  }
} catch (error) {
  console.error(`::error::${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
} finally {
  await stop()
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
}
