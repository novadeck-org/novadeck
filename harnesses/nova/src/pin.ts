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
 * every copy keeps beside its program. Read 2026-12-04 from github.com/earendil-works/pi,
 * release v1.8.0, which the pi e2e ran then (its pin, in backend/runner/src/e2e/harnesses.json,
 * moves on its own).
 */
export const pinnedPi = {
  version: "1.8.0",
  source: "https://github.com/earendil-works/pi/releases/download/v1.8.0/",
  builds: {
    "linux-x64": {
      file: "pi-linux-x64.tar.gz",
      sha256: "acb943e33e71fe6f4db786f869724d3f43fa20dccac5d6b6b7e0d7461831a2f0",
      size: 59_026_468,
      program: "pi/pi",
    },
    "linux-arm64": {
      file: "pi-linux-arm64.tar.gz",
      sha256: "028f26cc2d025091b994193660d5dc08ad50a71b4ec14928661ae3c9ab6e2f9e",
      size: 58_892_743,
      program: "pi/pi",
    },
    "darwin-x64": {
      file: "pi-darwin-x64.tar.gz",
      sha256: "54f3bfabcac202c0787aa80e5948798e4d35afeed8e492dab8e11e1cad21eccb",
      size: 50_688_734,
      program: "pi/pi",
    },
    "darwin-arm64": {
      file: "pi-darwin-arm64.tar.gz",
      sha256: "d5e34f47eea56ec0aad6ef1a3bebb7256dc33392cae5b642f51a35a8443604c4",
      size: 48_179_247,
      program: "pi/pi",
    },
    "win32-x64": {
      file: "pi-windows-x64.zip",
      sha256: "0281e77aa0f6f0c7d7dbdc06dd1506595641fc33668bade8ab5e319d686ed879",
      size: 62_045_181,
      program: "pi.exe",
    },
    "win32-arm64": {
      file: "pi-windows-arm64.zip",
      sha256: "d7360bf2c005df7c263385b7de5673f3cdc0cf3ec82aa4f19715f3ab8631f44c",
      size: 56_721_719,
      program: "pi.exe",
    },
  } satisfies { readonly [system: string]: PiBuild },
  licence: {
    url: "https://raw.githubusercontent.com/earendil-works/pi/867444aa64f64a5dd69efe74a620530fa5fd37ea/LICENSE",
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
