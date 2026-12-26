import { existsSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"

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

/**
 * Saves what is at `from` as `to`, unless it is there: `download` renames a file into place once it
 * hashes right, so one that is there is whole, and the runner checks the same sums again as it
 * unpacks from it. A download that fails is tried again, as the release's host sometimes answers
 * 503 for a moment (raw.githubusercontent.com on a Windows runner, run 51777235021); a failed one
 * leaves nothing behind. `waits` are the pauses before each try after the first.
 */
export const fetched = async (
  file: { from: string; to: string; sha256: string; size: number },
  waits: readonly number[] = [1_000, 3_000, 9_000],
  get: typeof download = download,
): Promise<void> => {
  if (existsSync(file.to)) return
  for (let tried = 0; ; tried++) {
    try {
      // eslint-disable-next-line no-await-in-loop -- One try after another.
      await get({ ...file, signal: new AbortController().signal, progress: () => {} })
      return
    } catch (error) {
      if (!(error instanceof DownloadError) || tried >= waits.length) throw error
      console.error(`${file.from}: ${error.message} Trying it again in ${waits[tried]! / 1000} s`)
      // eslint-disable-next-line no-await-in-loop -- As above.
      await new Promise((resolve) => setTimeout(resolve, waits[tried]))
    }
  }
}

const fetchCopy = async (): Promise<{ readonly source: string; readonly licence: string }> => {
  const build = buildFor(process.platform, process.arch)
  if (!build)
    throw new Error(`pi has no build for ${process.platform}-${process.arch}: no tour e2e here`)
  const source = join(cacheFolder(), `nova-${pinnedPi.version}`)
  const licence = join(source, "LICENSE")
  await mkdir(source, { recursive: true })
  await fetched({
    from: pinnedPi.licence.url,
    to: licence,
    sha256: pinnedPi.licence.sha256,
    size: pinnedPi.licence.size,
  })
  await fetched({
    from: new URL(encodeURIComponent(build.file), pinnedPi.source).href,
    to: join(source, build.file),
    sha256: build.sha256,
    size: build.size,
  })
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
