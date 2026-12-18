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
 * every copy keeps beside its program. Read 2026-12-18 from github.com/earendil-works/pi,
 * release v1.10.0. The pi E2E pin in backend/runner/src/e2e/harnesses.json moves independently.
 */
export const pinnedPi = {
  version: "1.10.0",
  source: "https://github.com/earendil-works/pi/releases/download/v1.10.0/",
  builds: {
    "linux-x64": {
      file: "pi-linux-x64.tar.gz",
      sha256: "9d3ab63c88f9974b74526b206592f50b2ef6e5858a5016d174a0234b28a6bd82",
      size: 59_061_180,
      program: "pi/pi",
    },
    "linux-arm64": {
      file: "pi-linux-arm64.tar.gz",
      sha256: "8a481b3a167f8442813e2263b1f6025a99480ac39b1d02f841b4627a8b2aaaba",
      size: 58_927_410,
      program: "pi/pi",
    },
    "darwin-x64": {
      file: "pi-darwin-x64.tar.gz",
      sha256: "ef00212bb6347f81c9c0ab1fde4d07ba958ffb26078e07e6c6202ab1907fe4e6",
      size: 50_728_611,
      program: "pi/pi",
    },
    "darwin-arm64": {
      file: "pi-darwin-arm64.tar.gz",
      sha256: "f62b267c3f5a47b5cf2c560f883b599f530be1729e5a33b4df4769e9b32b1f8f",
      size: 48_220_918,
      program: "pi/pi",
    },
    "win32-x64": {
      file: "pi-windows-x64.zip",
      sha256: "ebfb395df6253aebf410f1efb27c8bc763d126b525f6a6b0adef6b952e5761cb",
      size: 62_081_072,
      program: "pi.exe",
    },
    "win32-arm64": {
      file: "pi-windows-arm64.zip",
      sha256: "28cd1c08118f53f643067af6f10b035cfa23138613da4356f67543400ed6f527",
      size: 56_756_807,
      program: "pi.exe",
    },
  } satisfies { readonly [system: string]: PiBuild },
  licence: {
    url: "https://raw.githubusercontent.com/earendil-works/pi/23b38e60d3506a7fefc2b31db65e680f4d7a8350/LICENSE",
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
