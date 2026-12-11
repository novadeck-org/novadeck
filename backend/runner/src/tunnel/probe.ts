// One web folder, served two ways at once (architecture/signed-builds-rfc.md, Probe S): as this
// network's page (`servePage`) and as the tunnel's build (`SignedPage`). Each fetch must be its
// own: the network's the file on disk under the page's own headers, the tunnel's the file the
// manifest names for the path, at the manifest's hash. Run on a package as it was extracted
// (./build-cli.ts `probe`), it shows the page a release ships is served whole both ways.
import { createHash } from "node:crypto"
import { readFile } from "node:fs/promises"
import { join, resolve } from "node:path"

import { Hono } from "hono"

import { pageHeaders, servePage, tunnelIndexFile } from "../page.js"
import { SignedPage } from "./signed.js"

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex")

const rounds = 8

/**
 * Fetches every file of the build in `web` both ways, `rounds` times over, all at once. It
 * throws, in words, for the first fetch that isn't its own; else how much it fetched.
 */
export const probe = async (web: string): Promise<{ files: number; rounds: number }> => {
  const folder = resolve(web)
  const page = new SignedPage(folder)
  const held = await page.check()
  if ("refused" in held) throw new Error(held.refused)
  const { build } = held
  const app = new Hono()
  servePage(app, { folder, enabled: () => true })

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
  const tunnel = async (path: string): Promise<void> => {
    const entry = build.files.find((file) => file.path === path)!
    const body = page.file(build.id, path)
    if (body === undefined || body.byteLength !== entry.size || sha256(body) !== entry.sha256)
      throw new Error(`The tunnel's build didn't answer ${path} with the manifest's file.`)
    const disk = await readFile(join(folder, ...entry.file.split("/")))
    if (sha256(disk) !== entry.sha256)
      throw new Error(`${entry.file} isn't the file the manifest names for ${path}.`)
  }
  const fetches = Array.from({ length: rounds }, () =>
    build.files.flatMap((file) => [lan(file.path), tunnel(file.path)]),
  ).flat()
  await Promise.all(fetches)
  // The tunnel's index is the tunnel's alone.
  if ((await app.request(`/${tunnelIndexFile}`)).status !== 404)
    throw new Error(`This network's page serves ${tunnelIndexFile}.`)
  const index = build.files.find((file) => file.path === "index.html")!
  if (sha256(await readFile(join(folder, "index.html"))) === index.sha256)
    throw new Error("The tunnel's index is this network's: it must be its own form.")
  return { files: build.files.length, rounds }
}
