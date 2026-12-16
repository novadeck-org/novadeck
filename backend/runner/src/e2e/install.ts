import { execFile } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { basename, delimiter, dirname, join } from "node:path"
import { promisify } from "node:util"

import { agentName, type AgentName } from "@novadeck/protocol"
import { z } from "zod"

// A version as it may appear in a folder's name: no path separator in it.
const versionPattern = /^[\w.+-]+$/

/** The version, once it is known to be safe in a path; `from` names where it came from. */
const safeVersion = (version: string, from: string): string => {
  if (!versionPattern.test(version) || /^\.+$/.test(version))
    throw new Error(`${from} gave ${JSON.stringify(version.slice(0, 80))}, which is no version`)
  return version
}

// The platforms the tests run on, by `<platform>-<arch>` as Node names them.
const platforms = z.enum(["linux-x64", "win32-x64", "darwin-arm64", "darwin-x64"])

// A program a harness fetches for itself at its first start online, which the tests, offline,
// install beside it instead: its version, its name, and for each platform the archive that
// holds it (`.tar.gz`, or `.zip` on Windows), its SHA-512 and the program's path inside it.
const toolPin = z.strictObject({
  version: z.string().regex(versionPattern),
  bin: z.string().min(1),
  releases: z.partialRecord(
    platforms,
    z.strictObject({
      archive: z.url(),
      sha512: z.string().regex(/^[0-9a-f]{128}$/),
      member: z.string().min(1),
    }),
  ),
})

// A harness published on npm: its package and the version the tests run, and the programs it
// fetches for itself (`tools`).
const npmPin = z.strictObject({
  package: z.string().min(1),
  version: z.string().regex(versionPattern),
  bin: z.string().min(1),
  tools: z.record(z.string().regex(/^[a-z]+$/), toolPin).optional(),
})

// One platform's release of a harness published only as a download, as Antigravity is:
// its address, which names its version and stays put, its SHA-512, the manifest its own
// installer reads for the newest release there, and the program inside it when it is an
// archive (`member`), or none when the download is the program itself.
const platformRelease = z.strictObject({
  archive: z.url(),
  sha512: z.string().regex(/^[0-9a-f]{128}$/),
  manifest: z.url(),
  member: z.string().min(1).optional(),
})

// Such a harness: its version, the program's name as Novadeck runs it, and its release
// for each platform the tests run on, by `<platform>-<arch>` as Node names them.
const archivePin = z.strictObject({
  version: z.string().regex(versionPattern),
  bin: z.string().min(1),
  releases: z.partialRecord(platforms, platformRelease),
})

// Grok Build has no npm pin yet: CI and appsrv01 install from the folder named in `fromEnv`.
const fromEnvPin = z.strictObject({
  version: z.string().regex(versionPattern),
  bin: z.string().min(1),
  fromEnv: z.string().min(1),
})

const pin = z.union([npmPin, archivePin, fromEnvPin])

/** Each harness's pinned release, from `harnesses.json`. */
export const pins = z
  .partialRecord(agentName, pin)
  .parse(JSON.parse(readFileSync(new URL("harnesses.json", import.meta.url), "utf8")))

// A harness's pin, or why it has none.
const pinOf = (name: AgentName): z.infer<typeof pin> => {
  const found = pins[name]
  if (!found) throw new Error(`harnesses.json pins no ${name}`)
  return found
}

/**
 * Where installed harnesses are kept between runs: `NOVADECK_E2E_CACHE`, or a folder in
 * the account's cache.
 */
export const cacheFolder = (env: NodeJS.ProcessEnv = process.env): string =>
  env.NOVADECK_E2E_CACHE || join(env.XDG_CACHE_HOME || join(homedir(), ".cache"), "novadeck", "e2e")

// npm beside the node running the tests, so whatever else is on PATH plays no part, or
// the first on the tests' own PATH when that node has none beside it.
const npm = (): string => {
  const name = process.platform === "win32" ? "npm.cmd" : "npm"
  const found = [dirname(process.execPath), ...(process.env.PATH ?? "").split(delimiter)]
    .filter(Boolean)
    .map((folder) => join(folder, name))
    .find((path) => existsSync(path))
  if (!found)
    throw new Error(`No npm beside ${process.execPath} or on PATH, so no harness can be installed`)
  return found
}

/**
 * The environment npm installs with: a home of the cache's own, so neither npm nor a
 * package's install script reads or writes the developer's, a D-Bus address that leads
 * nowhere, so no install script reaches their keyring, and their proxy, should the
 * registry be reachable only through it.
 */
const installEnvironment = (cache: string): NodeJS.ProcessEnv => {
  const proxies = Object.entries(process.env).filter(([name]) =>
    /^(https?_proxy|no_proxy)$/i.test(name),
  )
  const home = join(cache, "home")
  const windows = process.platform === "win32"
  const root = process.env.SystemRoot ?? "C:\\Windows"
  return {
    ...Object.fromEntries(proxies),
    HOME: home,
    USERPROFILE: home,
    DBUS_SESSION_BUS_ADDRESS: `unix:path=${join(cache, "no-bus")}`,
    PATH: [
      dirname(process.execPath),
      ...(windows ? [join(root, "System32"), root] : ["/usr/bin", "/bin"]),
    ].join(delimiter),
    // On Windows npm keeps its cache and a package's install script its files by these,
    // never HOME, and cmd, which runs npm, needs the system's own.
    ...(windows && {
      SystemRoot: root,
      ComSpec: process.env.ComSpec ?? join(root, "System32", "cmd.exe"),
      PATHEXT: process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD",
      APPDATA: join(home, "AppData", "Roaming"),
      LOCALAPPDATA: join(home, "AppData", "Local"),
      TEMP: join(cache, "tmp"),
      TMP: join(cache, "tmp"),
    }),
  }
}

// A word for cmd's command line: quoted where it holds a space or a character cmd reads.
const cmdWord = (word: string): string => (/^[\w@.:\\/=-]+$/.test(word) ? word : `"${word}"`)

/**
 * Runs npm with its arguments. On Windows npm is npm.cmd, which only cmd runs: the command
 * line goes to cmd whole, each word quoted where it needs it, as npm's own folder may be
 * `C:\Program Files\nodejs`, which cmd would split at its space.
 */
const run = (args: readonly string[], cache: string) => {
  const settings = { env: installEnvironment(cache), maxBuffer: 16 * 1024 * 1024 }
  if (process.platform !== "win32") return promisify(execFile)(npm(), [...args], settings)
  const line = [npm(), ...args].map(cmdWord).join(" ")
  return promisify(execFile)(settings.env.ComSpec ?? "cmd.exe", ["/d", "/s", "/c", `"${line}"`], {
    ...settings,
    windowsHide: true,
    windowsVerbatimArguments: true,
  })
}

/**
 * How long a newest release looked up stands: long enough for a run that installs with
 * the network and then tests without it, as under `scripts/e2e/isolated`, to test what it
 * installed; short enough that the next day's run looks again.
 */
/** Whether a release's version is `least` or later, by its first three numbers. */
export const atLeast = (version: string, least: readonly number[]): boolean => {
  const parts = version.split(/[.+-]/).map((part) => Number.parseInt(part, 10) || 0)
  for (const [at, want] of least.entries()) {
    const have = parts[at] ?? 0
    if (have !== want) return have > want
  }
  return true
}

export const latestMs = 60 * 60 * 1000

/**
 * The newest release, as `lookup` finds it, remembered in `file` with when it was looked
 * up: a later call within `latestMs`, as from another process, reads it there instead of
 * looking again. A record that is missing, old, unreadable or not one, or whose version
 * isn't safe in a path, is looked up again and replaced. Should the lookup fail, a record
 * that is only old stands: the run that installed it may have had the network, and this one
 * (a nightly's probes outlast the hour, and run under `scripts/e2e/isolated`) has none.
 */
export const latestRelease = async <T extends { readonly version: string }>(
  file: string,
  release: z.ZodType<T>,
  lookup: () => Promise<T>,
  now = Date.now(),
): Promise<T> => {
  const record = z.strictObject({ at: z.number(), release })
  let old: T | undefined
  try {
    const read = record.parse(JSON.parse(await readFile(file, "utf8")))
    safeVersion(read.release.version, file)
    if (now - read.at >= 0 && now - read.at < latestMs) return read.release
    old = read.release
  } catch {
    // None yet, or none to trust: looked up again.
  }
  let found: T
  try {
    found = await lookup()
  } catch (error) {
    if (old) return old
    throw error
  }
  // Written beside it, then moved into place, so no reader finds half a record.
  await mkdir(dirname(file), { recursive: true })
  const staging = `${file}.${randomBytes(6).toString("hex")}.tmp`
  await writeFile(staging, JSON.stringify({ at: now, release: found }))
  await rename(staging, file)
  return found
}

// Where the newest release of a harness looked up is remembered: beside its installs,
// though not among the folders a cache of them keeps.
const latestFile = (name: AgentName): string => join(cacheFolder(), `${name}.latest`)

/**
 * The version to install: the pinned one, or with `NOVADECK_E2E_HARNESS=latest`, as a
 * nightly job checks for drift, the newest npm has, looked up once for every run within
 * the hour (`latestRelease`).
 */
const npmVersion = async (
  name: AgentName,
  found: z.infer<typeof npmPin>,
  cache: string,
): Promise<string> => {
  if (process.env.NOVADECK_E2E_HARNESS !== "latest") return found.version
  const release = await latestRelease(
    latestFile(name),
    z.strictObject({ version: z.string() }),
    async () => {
      const { stdout } = await run(["view", found.package, "version"], cache)
      return { version: safeVersion(stdout.trim(), `npm view ${found.package} version`) }
    },
  )
  return release.version
}

/**
 * A harness installed in the cache: the folder holding its program, its version, and the path
 * of each program it fetches for itself (`tools` of its pin), by name, installed beside it.
 */
export type Installed = {
  readonly bin: string
  readonly version: string
  readonly tools?: Readonly<Record<string, string>>
}

// Each harness's install in this process, by harness and which version it runs, so a
// file's tests and its setup share one, and `latest` is looked up once.
const installs = new Map<string, Promise<Installed>>()

/**
 * Installs the harness's pinned version into the cache, once, and returns the folder
 * holding its program and the version installed, the newest one with
 * `NOVADECK_E2E_HARNESS=latest`. It never uses a copy installed elsewhere on the machine.
 */
export const installHarness = (name: AgentName): Promise<Installed> => {
  const key = `${name}:${process.env.NOVADECK_E2E_HARNESS === "latest" ? "latest" : "pinned"}`
  const known = installs.get(key)
  if (known) return known
  const found = pinOf(name)
  const install =
    "releases" in found
      ? installArchive(name, found)
      : "fromEnv" in found
        ? installFromEnv(name, found)
        : installPackage(name, found)
  installs.set(key, install)
  return install
}

// Codes Windows gives a rename while something still holds a file in the folder for a moment,
// as a virus scan of a fresh install does; the rename goes through once it lets go.
const heldCodes: ReadonlySet<unknown> = new Set(["EPERM", "EACCES", "EBUSY"])

/**
 * Renames `from` to `to`, trying again a few times, a little longer each, while the files are
 * held (`heldCodes`), about 10 s in all; any other failure, or the last, is thrown.
 */
export const renameHeld = async (
  from: string,
  to: string,
  move: (from: string, to: string) => Promise<void> = rename,
  wait: (ms: number) => Promise<void> = (ms) =>
    new Promise((resolve) => void setTimeout(resolve, ms)),
): Promise<void> => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop -- One try at a time.
      return await move(from, to)
    } catch (error) {
      const code = (error as { readonly code?: unknown }).code
      if (attempt >= 8 || !heldCodes.has(code)) throw error
      // eslint-disable-next-line no-await-in-loop -- Waits for the hold to end.
      await wait(attempt * 250)
    }
  }
}

// A staging folder beside the final one, named so no other run picks the same.
const stagingFor = (folder: string): string => `${folder}.${randomBytes(6).toString("hex")}.tmp`

/**
 * Moves a staged install into place whole. Should another run have put the same version
 * there meanwhile, its folder is kept, as that run may be using it, and the staging goes.
 * A folder there without the program is no install this code made: it is never removed
 * in place, and the install fails naming it.
 */
const settle = async (staging: string, folder: string, program: string): Promise<void> => {
  const broken = () =>
    new Error(`${folder} holds no ${program}: delete that folder, then run the tests again`)
  if (existsSync(program)) return
  if (existsSync(folder)) throw broken()
  try {
    await renameHeld(staging, folder)
  } catch (error) {
    if (existsSync(program)) return
    throw existsSync(folder) ? broken() : error
  }
}

/**
 * Copies the program named in an environment variable into the cache, as Grok Build installs
 * outside npm until public release archives are pinned like Antigravity's.
 */
const installFromEnv = async (
  name: AgentName,
  found: z.infer<typeof fromEnvPin>,
): Promise<Installed> => {
  const sourceDir = process.env[found.fromEnv]
  if (!sourceDir)
    throw new Error(
      `${found.fromEnv} must name the folder holding ${found.bin} to install ${name} for end-to-end tests`,
    )
  const programName = process.platform === "win32" ? `${found.bin}.exe` : found.bin
  const source = join(sourceDir, programName)
  if (!existsSync(source))
    throw new Error(`${source} is missing: set ${found.fromEnv} to Grok Build's install folder`)
  const folder = join(cacheFolder(), `${name}-${found.version}`)
  const bins = join(folder, "bin")
  const installed = join(bins, programName)
  if (existsSync(installed)) return { bin: bins, version: found.version }
  const staging = stagingFor(folder)
  await mkdir(join(staging, "bin"), { recursive: true })
  try {
    await writeFile(join(staging, "bin", programName), await readFile(source))
    await chmod(join(staging, "bin", programName), 0o755).catch(() => {})
    await settle(staging, folder, installed)
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
  return { bin: bins, version: found.version }
}

const installPackage = async (
  name: AgentName,
  found: z.infer<typeof npmPin>,
): Promise<Installed> => {
  const cache = cacheFolder()
  await mkdir(join(cache, "home"), { recursive: true })
  await mkdir(join(cache, "tmp"), { recursive: true })
  const { package: spec, bin } = found
  const wanted = await npmVersion(name, found, cache)
  const folder = join(cache, `${name}-${wanted}`)
  const bins = join(folder, "node_modules", ".bin")
  const tools = await installTools(found.tools ?? {})
  const installed = { bin: bins, version: wanted, ...(found.tools && { tools }) }
  if (existsSync(join(bins, bin))) return installed
  // Installed beside it first, then moved into place whole, so a run stopped halfway
  // leaves nothing that looks installed.
  const staging = stagingFor(folder)
  await mkdir(staging, { recursive: true })
  try {
    await run(
      [
        "install",
        "--prefix",
        staging,
        "--no-save",
        "--no-package-lock",
        "--no-audit",
        "--no-fund",
        "--loglevel=error",
        `${spec}@${wanted}`,
      ],
      cache,
    )
    if (!existsSync(join(staging, "node_modules", ".bin", bin)))
      throw new Error(`${spec}@${wanted} installed no ${bin} program`)
    await settle(staging, folder, join(bins, bin))
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
  return installed
}

type Release = { readonly version: string; readonly url: string; readonly sha512: string }

const release = z.strictObject({ version: z.string(), url: z.url(), sha512: z.string() })

/**
 * The release to install: the pinned one, or with `NOVADECK_E2E_HARNESS=latest`, the
 * newest the platform's manifest names, with that manifest's SHA-512, looked up once for
 * every run within the hour (`latestRelease`).
 */
const archiveRelease = async (
  name: AgentName,
  found: z.infer<typeof archivePin>,
  platform: z.infer<typeof platformRelease>,
): Promise<Release> => {
  if (process.env.NOVADECK_E2E_HARNESS !== "latest")
    return { version: found.version, url: platform.archive, sha512: platform.sha512 }
  return latestRelease(latestFile(name), release, async () => {
    const response = await fetchRetried(platform.manifest)
    if (!response.ok) throw new Error(`${platform.manifest} answered ${response.status}`)
    const { version, url, sha512 } = release.loose().parse(await response.json())
    return { version: safeVersion(version, platform.manifest), url, sha512 }
  })
}

/**
 * Installs a harness published as a download: fetches this platform's release, checks it
 * against its SHA-512 before anything of it runs, and keeps only its program, named as
 * Novadeck runs it (`agy`, or `agy.exe` on Windows): the archive's member, or the
 * download itself when it is the program.
 */
const installArchive = async (
  name: AgentName,
  found: z.infer<typeof archivePin>,
): Promise<Installed> => {
  const key = `${process.platform}-${process.arch}`
  const platform = found.releases[key as keyof typeof found.releases]
  if (!platform)
    throw new Error(
      `harnesses.json pins no ${name} release for ${key}: only ${Object.keys(found.releases).join(", ")}`,
    )
  const wanted = await archiveRelease(name, found, platform)
  const folder = join(cacheFolder(), `${name}-${wanted.version}`)
  const bins = join(folder, "bin")
  const program = process.platform === "win32" ? `${found.bin}.exe` : found.bin
  const installed = { bin: bins, version: wanted.version }
  if (existsSync(join(bins, program))) return installed
  // Unpacked beside it first, then moved into place whole, as a package is.
  const staging = stagingFor(folder)
  await mkdir(join(staging, "bin"), { recursive: true })
  try {
    const response = await fetchRetried(wanted.url)
    if (!response.ok) throw new Error(`${wanted.url} answered ${response.status}`)
    const download = Buffer.from(await response.arrayBuffer())
    const sha512 = createHash("sha512").update(download).digest("hex")
    if (sha512 !== wanted.sha512)
      throw new Error(`${wanted.url} doesn't match its SHA-512: got ${sha512}`)
    if (platform.member === undefined) {
      await writeFile(join(staging, "bin", program), download, { mode: 0o755 })
    } else {
      await writeFile(join(staging, "release.tar.gz"), download)
      await promisify(execFile)("tar", ["-xzf", "release.tar.gz", platform.member], {
        cwd: staging,
      })
      await rename(join(staging, platform.member), join(staging, "bin", program))
      await rm(join(staging, "release.tar.gz"))
    }
    await settle(staging, folder, join(bins, program))
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
  return installed
}

/**
 * Fetches `url`, again on a failure a moment may clear, as a download from GitHub's releases
 * sometimes answers: no connection, 429, any 5xx, or a status no standard names (618 on a macOS
 * runner, run 46521404783, and a Windows one, run 46521363745). A 4xx otherwise, as a release
 * that isn't there, fails at once. `waits` are the pauses before each try after the first.
 */
export const fetchRetried = async (
  url: string,
  waits: readonly number[] = [1_000, 3_000, 9_000],
  get: (url: string) => Promise<Response> = fetch,
): Promise<Response> => {
  for (let tried = 0; ; tried++) {
    let failure: string
    try {
      // eslint-disable-next-line no-await-in-loop -- One try after another.
      const response = await get(url)
      const transient = response.status === 429 || response.status >= 500
      if (response.ok || !transient || tried >= waits.length) return response
      failure = `answered ${response.status}`
    } catch (error) {
      if (tried >= waits.length) throw error
      failure = error instanceof Error ? error.message : String(error)
    }
    console.error(`${url} ${failure}; trying it again in ${waits[tried]! / 1000} s`)
    // eslint-disable-next-line no-await-in-loop -- As above.
    await new Promise((resolve) => setTimeout(resolve, waits[tried]))
  }
}

/** Fetches `url` whole, and checks it against its SHA-512 before anything of it is used. */
const fetchChecked = async (url: string, wanted: string): Promise<Buffer> => {
  const response = await fetchRetried(url)
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  const download = Buffer.from(await response.arrayBuffer())
  const sha512 = createHash("sha512").update(download).digest("hex")
  if (sha512 !== wanted) throw new Error(`${url} doesn't match its SHA-512: got ${sha512}`)
  return download
}

/**
 * Unpacks `member` of the archive `file` in `cwd`: a `.zip` with Windows' own tar (bsdtar, which
 * reads it, where a Git for Windows tar earlier on PATH doesn't), anything else with tar.
 */
const unpack = async (cwd: string, file: string, member: string): Promise<void> => {
  const zip = file.endsWith(".zip")
  const tar =
    zip && process.platform === "win32"
      ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
      : "tar"
  await promisify(execFile)(tar, [zip ? "-xf" : "-xzf", file, member], { cwd })
}

/**
 * Installs a program a harness fetches for itself (see `toolPin`), once, into the cache:
 * this platform's archive, checked against its SHA-512, its program kept alone. Undefined for a
 * platform it names no release for: the harness then goes without, as it would offline.
 */
const installTool = async (
  name: string,
  found: z.infer<typeof toolPin>,
): Promise<string | undefined> => {
  const key = `${process.platform}-${process.arch}`
  const platform = found.releases[key as keyof typeof found.releases]
  if (!platform) return undefined
  const folder = join(cacheFolder(), `${name}-${found.version}`)
  const program = join(folder, "bin", process.platform === "win32" ? `${found.bin}.exe` : found.bin)
  if (existsSync(program)) return program
  const staging = stagingFor(folder)
  await mkdir(join(staging, "bin"), { recursive: true })
  try {
    const download = await fetchChecked(platform.archive, platform.sha512)
    const file = platform.archive.endsWith(".zip") ? "release.zip" : "release.tar.gz"
    await writeFile(join(staging, file), download)
    await unpack(staging, file, platform.member)
    await rename(join(staging, platform.member), join(staging, "bin", basename(program)))
    await rm(join(staging, file))
    await settle(staging, folder, program)
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
  return program
}

/** Installs each of a harness's tools (`installTool`), and gives each one's path by name. */
const installTools = async (
  tools: Readonly<Record<string, z.infer<typeof toolPin>>>,
): Promise<Readonly<Record<string, string>>> => {
  const paths: Record<string, string> = {}
  for (const [name, found] of Object.entries(tools)) {
    // eslint-disable-next-line no-await-in-loop -- One download at a time.
    const program = await installTool(name, found)
    if (program !== undefined) paths[name] = program
  }
  return paths
}
