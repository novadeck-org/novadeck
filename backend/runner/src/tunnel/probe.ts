// One web folder, served two ways at once (architecture/signed-builds-rfc.md, Probe S): as this
// network's page (`servePage`) and as the tunnel's build (`SignedPage`). Each fetch must be its
// own: the network's the file on disk under the page's own headers, the tunnel's the file the
// manifest names for the path, at the manifest's hash. Run on a package as it was extracted
// (./build-cli.ts `probe`), it shows the page a release ships is served whole both ways.
import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join, resolve } from "node:path"

import { Hono } from "hono"

import { pageHeaders, pagePolicy, servePage, tunnelIndexFile } from "../page.js"
import { signedSources } from "./build.js"
import { SignedPage } from "./signed.js"

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex")

const rounds = 8
// How many fetches are under way at once: enough to cross each other, few enough for any
// system's open files and a build of any size.
const together = 32

const same = (a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean =>
  Object.keys(a).length === Object.keys(b).length &&
  Object.entries(a).every(([name, value]) => b[name] === value)

/**
 * Fetches every file of the build in `web` both ways, `rounds` times over, the two ways
 * crossing each other. It throws, in words, for the first fetch that isn't its own; else how
 * much it fetched. It drives the runner's page server and its tunnel reader, not a channel
 * through a relay.
 */
export const probe = async (web: string): Promise<{ files: number; rounds: number }> => {
  const folder = resolve(web)
  const page = new SignedPage(folder)
  const held = await page.check()
  if ("refused" in held) throw new Error(held.refused)
  const { build } = held
  const app = new Hono()
  servePage(app, { folder, enabled: () => true })
  const tunnelIndex = Buffer.from(page.file(build.id, "index.html") ?? []).toString("utf8")

  // This network's: the folder's own file at the path, under the headers the page sets for it.
  const lan = async (path: string): Promise<void> => {
    const disk = await readFile(join(folder, ...path.split("/")))
    const answer = await app.request(`/${path === "index.html" ? "" : path}`)
    const body = new Uint8Array(await answer.arrayBuffer())
    const headers = pageHeaders(folder, join(folder, ...path.split("/")), disk)
    // A page that sets no policy of its own is served by neither.
    if (headers === undefined) throw new Error(`${path} is a page with no policy of its own.`)
    if (answer.status !== 200 || sha256(body) !== sha256(disk))
      throw new Error(`This network's page didn't answer /${path} with the folder's file.`)
    for (const [name, value] of Object.entries(headers))
      if (answer.headers.get(name) !== value)
        throw new Error(`This network's page answered /${path} with another ${name}.`)
  }
  // The tunnel's: the file the manifest names for the path, at its hash, under the manifest's
  // headers. Those are the page's own for the file, but for the index, whose policy is the
  // tunnel's: it connects to its slot alone, and only a header can say who may frame it.
  const tunnel = async (path: string): Promise<void> => {
    const entry = build.files.find((file) => file.path === path)!
    const body = page.file(build.id, path)
    if (body === undefined || body.byteLength !== entry.size || sha256(body) !== entry.sha256)
      throw new Error(`The tunnel's build didn't answer ${path} with the manifest's file.`)
    const own = pageHeaders(folder, join(folder, ...entry.file.split("/")), body)
    if (own === undefined) throw new Error(`${entry.file} is a page with no policy of its own.`)
    const expected: Record<string, string> = { ...own }
    if (path === "index.html") {
      const policy = pagePolicy(tunnelIndex)
      if (policy === undefined || !policy.includes(`connect-src ${signedSources}`))
        throw new Error("The tunnel's index doesn't keep its connections to its slot.")
      expected["Content-Security-Policy"] = `${policy}; frame-ancestors 'none'`
      expected["Cross-Origin-Opener-Policy"] = "same-origin"
      delete expected["X-Frame-Options"]
    }
    if (!same(entry.headers, expected))
      throw new Error(`The manifest's headers for ${path} aren't the tunnel's for that file.`)
  }
  const fetches = Array.from({ length: rounds }, () =>
    build.files.flatMap((file) => [() => lan(file.path), () => tunnel(file.path)]),
  ).flat()
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(together, fetches.length) }, async () => {
      while (next < fetches.length) {
        const fetch = fetches[next]!
        next += 1
        // eslint-disable-next-line no-await-in-loop -- Each of the `together` takes one at a time.
        await fetch()
      }
    }),
  )
  // The tunnel's index is the tunnel's alone, and not this network's under another name.
  if ((await app.request(`/${tunnelIndexFile}`)).status !== 404)
    throw new Error(`This network's page serves ${tunnelIndexFile}.`)
  const index = build.files.find((file) => file.path === "index.html")!
  if (sha256(await readFile(join(folder, "index.html"))) === index.sha256)
    throw new Error("The tunnel's index is this network's: it must be its own form.")
  return { files: build.files.length, rounds }
}
