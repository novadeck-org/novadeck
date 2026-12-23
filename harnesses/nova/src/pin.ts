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
 * every copy keeps beside its program. Read 2026-12-23 from github.com/earendil-works/pi,
 * release v1.11.0. The pi E2E pin in backend/runner/src/e2e/harnesses.json moves independently.
 */
export const pinnedPi = {
  version: "1.11.0",
  source: "https://github.com/earendil-works/pi/releases/download/v1.11.0/",
  builds: {
    "linux-x64": {
      file: "pi-linux-x64.tar.gz",
      sha256: "347e2f9f2a33eca08b60587e227ea9262772bf1f344708a9b7fc31f7d2bcb6ba",
      size: 59_083_830,
      program: "pi/pi",
    },
    "linux-arm64": {
      file: "pi-linux-arm64.tar.gz",
      sha256: "d13dfb0ea87bbac2b740b7a290e44aeded314aef8376a709cb01254528186ca9",
      size: 58_949_800,
      program: "pi/pi",
    },
    "darwin-x64": {
      file: "pi-darwin-x64.tar.gz",
      sha256: "7a3dd4a2cc6ff92cca33553004b7137ed085c014eb6df0e902f9d0fe046f72ef",
      size: 50_744_902,
      program: "pi/pi",
    },
    "darwin-arm64": {
      file: "pi-darwin-arm64.tar.gz",
      sha256: "44628583b354ea6ed3652befc8fbedffdea637086cd845d2e10e8347f2436621",
      size: 48_239_450,
      program: "pi/pi",
    },
    "win32-x64": {
      file: "pi-windows-x64.zip",
      sha256: "551ef784e8cb1e9ad72fe0ba266302072517794e695db2463c1b6f5a39115811",
      size: 62_102_743,
      program: "pi.exe",
    },
    "win32-arm64": {
      file: "pi-windows-arm64.zip",
      sha256: "83f550a7f79a390394ece85068c71aae527a70c9282040db0af3253eac846464",
      size: 56_778_990,
      program: "pi.exe",
    },
  } satisfies { readonly [system: string]: PiBuild },
  licence: {
    url: "https://raw.githubusercontent.com/earendil-works/pi/968e93846beaa5c881d32ed95dd8b7be072e323f/LICENSE",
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
