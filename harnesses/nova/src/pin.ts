import { join, posix, win32 } from "node:path"

// Nova's program: a pinned build of pi's standalone binary (Bun-compiled, no Node), which
// Novadeck downloads the first time it starts one, into its own data folder (the runner's
// harnesses/nova.ts fetches it), and runs on an agent folder of its own. It is not the
// person's pi (harnesses/pi, found on PATH), and never reads or writes `~/.pi`.

/** One build of pi for one system: its archive on the release, and its program inside. */
export type PiBuild = {
  readonly file: string
  readonly sha256: string
  readonly size: number
  /** The program, as the archive holds it. */
  readonly program: string
}

/**
 * The pinned pi: its release's archives by system (`<platform>-<arch>`, as Node names them),
 * from its `SHA256SUMS`, and pi's MIT licence, by the commit the release's tag names, which
 * every copy keeps beside its program. Read 2026-11-30 from github.com/earendil-works/pi,
 * release v1.7.0, which the pi e2e ran then (its pin, in backend/runner/src/e2e/harnesses.json,
 * moves on its own).
 */
export const pinnedPi = {
  version: "1.7.0",
  source: "https://github.com/earendil-works/pi/releases/download/v1.7.0/",
  builds: {
    "linux-x64": {
      file: "pi-linux-x64.tar.gz",
      sha256: "42f7ed67e83f727fe51dd2746d50dc45c7d1784159a9518296a282402ac68f4a",
      size: 59_006_255,
      program: "pi/pi",
    },
    "linux-arm64": {
      file: "pi-linux-arm64.tar.gz",
      sha256: "cd209cfc90fb94fb4b00ccd785a8d64a4a154f924e52f88febeb6cf36d5c9a24",
      size: 58_873_239,
      program: "pi/pi",
    },
    "darwin-x64": {
      file: "pi-darwin-x64.tar.gz",
      sha256: "427d03ed20d14ddeddbe610f56cc7a493f5880f5800e0ecae174284a0a9c4691",
      size: 50_667_023,
      program: "pi/pi",
    },
    "darwin-arm64": {
      file: "pi-darwin-arm64.tar.gz",
      sha256: "ff95a9ae160a55bb0417b35031a86c3fa52b39216999fba540b53568f2efc6eb",
      size: 48_159_938,
      program: "pi/pi",
    },
    "win32-x64": {
      file: "pi-windows-x64.zip",
      sha256: "e98bb945fb7f6917a4bea1956759ce9faf07cf6bdd8c42bfef521eccf2276a17",
      size: 62_025_323,
      program: "pi.exe",
    },
    "win32-arm64": {
      file: "pi-windows-arm64.zip",
      sha256: "603d4eb1b85a233ba395aa0166c53fc219df56680a85332f0bdbfef0c98967f4",
      size: 56_702_477,
      program: "pi.exe",
    },
  } satisfies { readonly [system: string]: PiBuild },
  licence: {
    url: "https://raw.githubusercontent.com/earendil-works/pi/fb0fe823539f6d04850f6e34748c01f01f212e1f/LICENSE",
    sha256: "4780a6e9d4b2213784027092b8f305d49059728495fab1ddb93f3c6fb8b283c7",
    size: 1069,
  },
} as const

export type PinnedPi = {
  readonly version: string
  readonly source: string
  readonly builds: { readonly [system: string]: PiBuild }
  readonly licence: { readonly url: string; readonly sha256: string; readonly size: number }
}

/** The build of `pinned` for this system, or undefined where pi publishes none. */
export const buildFor = (
  platform: NodeJS.Platform,
  arch: string,
  pinned: PinnedPi = pinnedPi,
): PiBuild | undefined => pinned.builds[`${platform}-${arch}`]

/** Where Nova lives under Novadeck's data folder `data`. */
export const novaFolder = (data: string): string => join(data, "nova")

/**
 * Where Nova keeps its settings, sign-ins and sessions (its `PI_CODING_AGENT_DIR`): a
 * folder of Novadeck's, never the person's `~/.pi/agent`. It outlives a new pinned version.
 */
export const novaHome = (data: string): string => join(novaFolder(data), "agent")

/**
 * Whether a pi session is Nova's, by its transcript: its sessions are kept in its own
 * agent folder (`novaHome`, its `PI_CODING_AGENT_DIR`), and the person's pi never writes
 * there. False with no transcript, which pi names as its session starts.
 */
export const novaSession = (
  transcript: string | undefined,
  data: string,
  platform: NodeJS.Platform = process.platform,
): boolean => {
  if (transcript === undefined) return false
  const paths = platform === "win32" ? win32 : posix
  const fold = (text: string) =>
    platform === "win32" || platform === "darwin" ? text.toLowerCase() : text
  const inner = paths.relative(fold(paths.resolve(novaHome(data))), fold(paths.resolve(transcript)))
  return inner !== "" && inner.split(paths.sep)[0] !== ".." && !paths.isAbsolute(inner)
}

/** The folder a build unpacks to: its version and the start of its checksum. */
export const buildFolder = (
  data: string,
  build: PiBuild,
  version: string = pinnedPi.version,
): string => join(novaFolder(data), `${version}-${build.sha256.slice(0, 12)}`)

/** The program of `build` once it is in place under `data`. */
export const novaBinary = (
  data: string,
  build: PiBuild,
  version: string = pinnedPi.version,
): string => join(buildFolder(data, build, version), build.program)
