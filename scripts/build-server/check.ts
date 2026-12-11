import { existsSync, readdirSync, readFileSync } from "node:fs"
import { dirname, join, relative, resolve, sep } from "node:path"
import { parseArgs } from "node:util"

import { buildFiles, checked, served, signatureFile } from "./web.ts"

// The build-once check (architecture/signed-builds-rfc.md, "Probe S"): a package, extracted,
// holds the page's build byte for byte as it was built, on every system it is packaged on.
//
//   node scripts/build-server/check.ts <web> [--same-as <build>]
//
// `web` is the page's folder in the extracted package. It is held to the manifest beside it
// (the runner's own check, tunnel/build.ts), and, with `--same-as`, to the build it was taken
// from: the same statement, manifest and signature, and the same files, none more or fewer.
// Then it is served from there both ways at once, as this network's page and as the tunnel's
// build (the runner's tunnel/probe.ts): every fetch its own bytes, under its own headers.

// Every file under `folder`, hidden ones too, by its path from there with `/` between parts.
const files = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .toSorted()

/**
 * How the build at `web` (its folder, and the files beside it) differs from the one in `from`
 * (its `web/`, and the files beside that): the first difference in words, or none.
 */
export const difference = (web: string, from: string): string | undefined => {
  for (const name of [...buildFiles, signatureFile]) {
    const [ours, theirs] = [join(dirname(resolve(web)), name), join(from, name)]
    if (existsSync(ours) !== existsSync(theirs))
      return `${name} is in ${existsSync(ours) ? "the package" : "the build"} alone.`
    if (existsSync(ours) && !readFileSync(ours).equals(readFileSync(theirs)))
      return `${name} isn't the build's.`
  }
  const [ours, theirs] = [files(web), files(join(from, "web"))]
  const extra = ours.find((path) => !theirs.includes(path))
  if (extra !== undefined) return `web/${extra} is in the package alone.`
  for (const path of theirs) {
    if (!ours.includes(path)) return `web/${path} is in the build alone.`
    if (!readFileSync(join(web, path)).equals(readFileSync(join(from, "web", path))))
      return `web/${path} isn't the build's.`
  }
  return undefined
}

if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { "same-as": { type: "string" } },
  })
  const web = positionals[0]
  if (web === undefined) throw new Error("Usage: check.ts <web> [--same-as <build>]")
  let id: string
  try {
    id = checked(web)
    served(web)
  } catch (error) {
    const why = error instanceof Error && error.cause instanceof Error ? error.cause.message : error
    console.error(`::error::The page in ${web} isn't its build: ${String(why)}`)
    process.exit(1)
  }
  const differs = values["same-as"] === undefined ? undefined : difference(web, values["same-as"])
  if (differs !== undefined) {
    console.error(`::error::The page in ${web} isn't the build it was taken from: ${differs}`)
    process.exit(1)
  }
  console.log(`The page in ${web} is build ${id}, byte for byte.`)
}
