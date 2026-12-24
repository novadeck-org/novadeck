import { existsSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import { buildFor, pinnedPi } from "@novadeck/harness-nova/pin"

import { download, DownloadError } from "../engines/download.js"
import { cacheFolder, type Installed } from "./install.js"

// Nova (harnesses/nova.ts) is not installed from npm: the runner downloads the
// pinned release's archive and its licence as the tour starts. The e2e runs that offline, from a
// copy kept in the e2e cache, which the runner reads as it would a mirror
// (`NOVADECK_NOVA_SOURCE` and `NOVADECK_NOVA_LICENCE`): the files are fetched once per
// cache from the release the pins name, by the same checks the runner makes.

/** What a setup of Nova is "installed" as: no program of its own, the pinned version. */
export const ownInstalled: Installed = { bin: "", version: pinnedPi.version }

// The copies in this process, so one file's tests share one download.
let cached: Promise<{ readonly source: string; readonly licence: string }> | undefined

// How long to wait before each further try at a download: GitHub answers 503 now and then, and one
// fails a whole CI job (Mixed, 2026-12-24).
const pauses = [2_000, 10_000]

// Saves what is at `from` as `to`, unless it is there: `download` renames a file into place once it
// hashes right, so one that is there is whole, and the runner checks the same sums again as it
// unpacks from it.
const fetched = async (from: string, to: string, sha256: string, size: number): Promise<void> => {
  if (existsSync(to)) return
  const signal = new AbortController().signal
  for (const pause of [...pauses, undefined])
    try {
      // eslint-disable-next-line no-await-in-loop -- Tried again only once the last try failed.
      return await download({ from, to, sha256, size, signal, progress: () => {} })
    } catch (error) {
      if (pause === undefined || !(error instanceof DownloadError)) throw error
      // eslint-disable-next-line no-await-in-loop -- As above.
      await sleep(pause)
    }
}

const fetchCopy = async (): Promise<{ readonly source: string; readonly licence: string }> => {
  const build = buildFor(process.platform, process.arch)
  if (!build)
    throw new Error(`pi has no build for ${process.platform}-${process.arch}: no tour e2e here`)
  const source = join(cacheFolder(), `nova-${pinnedPi.version}`)
  const licence = join(source, "LICENSE")
  await mkdir(source, { recursive: true })
  await fetched(pinnedPi.licence.url, licence, pinnedPi.licence.sha256, pinnedPi.licence.size)
  await fetched(
    new URL(encodeURIComponent(build.file), pinnedPi.source).href,
    join(source, build.file),
    build.sha256,
    build.size,
  )
  return { source, licence }
}

/**
 * Fills the e2e cache with this system's archive of the pinned pi and its licence, as
 * `novaFromCache` would: for the install step that runs with the network (nova-fill.ts), the
 * suite then running without.
 */
export const fillNovaCache = (): Promise<{ readonly source: string; readonly licence: string }> =>
  fetchCopy()

/**
 * Downloads, once per e2e cache, this system's archive of the pinned pi and its licence
 * (`pinnedPi`), checked against their checksums, and points the runner at them: the folder holding
 * them is the archives' source and the file the licence. Returns what puts the two variables back
 * as they were.
 */
export const novaFromCache = async (): Promise<() => void> => {
  cached ??= fetchCopy()
  const { source, licence } = await cached.catch((error: unknown) => {
    cached = undefined
    throw error
  })
  const before = {
    source: process.env.NOVADECK_NOVA_SOURCE,
    licence: process.env.NOVADECK_NOVA_LICENCE,
  }
  process.env.NOVADECK_NOVA_SOURCE = source
  process.env.NOVADECK_NOVA_LICENCE = licence
  return () => {
    for (const [name, value] of [
      ["NOVADECK_NOVA_SOURCE", before.source],
      ["NOVADECK_NOVA_LICENCE", before.licence],
    ] as const)
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
  }
}
