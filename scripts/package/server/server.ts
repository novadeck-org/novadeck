import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"

import { build } from "esbuild"

import {
  bundledPackages,
  noticesFile,
  noticesText,
  unlicensed,
} from "../../../tools/build-kit/src/third-party-notices.ts"
import { buildFiles, signatureFile } from "../../build-server/web.ts"

// The headless server: one tarball per architecture, which install-server.sh unpacks and
// bin/novadeck-server runs. It holds what the desktop app's runner process holds, built the
// same way (apps/desktop/electron.vite.config.ts), with the official build of the Node
// Electron bundles in place of Electron (backend/runner/node.json, which the desktop app's
// tests hold to Electron's own):
//
//   bin/novadeck-server     the command (novadeck-server.sh)
//   node/                   that Node: bin/node and its license
//   lib/cli.js              the runner, bundled, with its two worker threads beside it, and
//                           THIRD_PARTY_NOTICES.txt, the licences of the packages it carries
//   lib/node_modules/       node-pty, external as in the app, with this architecture's prebuild
//   relay/novadeck-relay    the relay agents start for Novadeck's MCP server and hooks, and
//                           the licences of what it links (THIRD_PARTY_NOTICES.txt, and the
//                           Rust standard library's RUST_LIBRARY_NOTICES.html)
//   web/                    the page the runner serves while Machines is on
//   build.manifest          what the page's build holds, which a phone loads over the tunnel,
//   build.statement         and what it is a build of; build.sig, a release's signature over
//                           that, where the build has one
//   tour/                   the tour's seed project and the library its page runs on
//   install-server.sh       the installer this release renders, which `uninstall` runs
//   VERSION, LICENSE
//
// Voice input and murmur are left out: their engines are built per platform in the desktop
// package jobs, and a server without them says voice input isn't installed.

/** The architectures a server is built for, by Node's names. */
export const architectures = ["x64", "arm64"] as const
export type Architecture = (typeof architectures)[number]

export const isArchitecture = (value: string): value is Architecture =>
  (architectures as readonly string[]).includes(value)

/** The folder inside the tarball, and the tarball's name without `.tar.gz`. */
export const serverName = (version: string, arch: Architecture): string =>
  `novadeck-server-${version}-linux-${arch}`

/** The tarball's file name, as a release asset. */
export const tarballName = (version: string, arch: Architecture): string =>
  `${serverName(version, arch)}.tar.gz`

/** The pinned Node: its version, and the SHA-256 of its official archive for each architecture. */
export type NodePin = {
  readonly version: string
  readonly sha256: Readonly<Record<Architecture, string>>
}

export const readNodePin = (text: string): NodePin => {
  const pin = JSON.parse(text) as Partial<NodePin>
  if (typeof pin.version !== "string" || !/^\d+\.\d+\.\d+$/.test(pin.version))
    throw new Error("node.json names no Node version, such as 24.22.2")
  for (const arch of architectures)
    if (!/^[0-9a-f]{64}$/.test(pin.sha256?.[arch] ?? ""))
      throw new Error(`node.json has no SHA-256 for linux-${arch}`)
  return pin as NodePin
}

/** What esbuild compiles the runner for: the pinned Node, so nothing newer than it passes through. */
export const bundleTarget = (pin: NodePin): string => `node${pin.version}`

/** Where nodejs.org keeps the official archive of `pin` for `arch`, and its file name. */
export const nodeArchive = (pin: NodePin, arch: Architecture) => {
  const name = `node-v${pin.version}-linux-${arch}.tar.xz`
  return { name, url: `https://nodejs.org/dist/v${pin.version}/${name}` }
}

/**
 * What of node-pty goes in: its manifest and license, its JavaScript (the Windows parts
 * included, as its index requires them by name), and the prebuild for `arch` alone. Paths
 * inside the package's folder.
 */
export const ptyFiles = (arch: Architecture): readonly string[] => [
  "package.json",
  "LICENSE",
  "lib",
  `prebuilds/linux-${arch}`,
]

/** The licence files the relay's build writes beside it, which ship with it. */
export const relayNotices = ["THIRD_PARTY_NOTICES.txt", "RUST_LIBRARY_NOTICES.html"] as const

/** The tour's files, from where they sit in the repository to where they go under `tour/`. */
export const tourFiles: readonly (readonly [from: string, to: string])[] = [
  ["backend/tour/assets/seed", "seed"],
  ["backend/tour/node_modules/three/build/three.module.js", "three/build/three.module.js"],
  ["backend/tour/node_modules/three/build/three.core.js", "three/build/three.core.js"],
  ["backend/tour/node_modules/three/LICENSE", "three/LICENSE"],
]

/** install-server.sh with this repository and version in it, as the release workflow renders it. */
export const renderInstaller = (script: string, repository: string, version: string): string => {
  const rendered = script.replaceAll("@REPOSITORY@", repository).replaceAll("@VERSION@", version)
  if (/@(REPOSITORY|VERSION)@/.test(rendered))
    throw new Error("install-server.sh still holds a placeholder")
  return rendered
}

const run = (command: string, args: readonly string[], cwd?: string): void => {
  const result = spawnSync(command, args, { stdio: "inherit", ...(cwd && { cwd }) })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed`)
}

const sha256 = (path: string): string =>
  createHash("sha256").update(readFileSync(path)).digest("hex")

/** The official Node for `arch`, downloaded into `cache` once and checked against its pin. */
export const fetchNode = async (pin: NodePin, arch: Architecture, cache: string) => {
  const { name, url } = nodeArchive(pin, arch)
  const archive = join(cache, name)
  if (!existsSync(archive) || sha256(archive) !== pin.sha256[arch]) {
    mkdirSync(cache, { recursive: true })
    const response = await fetch(url)
    if (!response.ok) throw new Error(`Node's archive ${url} answered ${response.status}`)
    writeFileSync(archive, new Uint8Array(await response.arrayBuffer()))
  }
  const digest = sha256(archive)
  if (digest !== pin.sha256[arch])
    throw new Error(`${name} is ${digest}, not the ${pin.sha256[arch]} node.json pins`)
  return archive
}

export type ServerBuild = {
  /** The repository's root. */
  readonly root: string
  readonly version: string
  readonly arch: Architecture
  /** The GitHub repository releases come from, as owner/name. */
  readonly repository: string
  /** The folder the tarball goes to. */
  readonly out: string
  /** Where Node's archive is kept between builds. */
  readonly cache: string
  /** The relay for `arch`; the relay package's own build when left out. */
  readonly relay?: string
  /**
   * The page, with its build's files beside its folder; the runner's `dist/web`
   * (`pnpm build:server`) when left out.
   */
  readonly web?: string
}

// The runner, bundled as the desktop app bundles it: one file and its two worker threads
// beside it, where thread.ts looks for them, with node-pty left to Node's resolver.
const bundleRunner = async (root: string, lib: string, pin: NodePin): Promise<void> => {
  const runner = join(root, "backend/runner/src")
  const result = await build({
    entryPoints: {
      cli: join(runner, "cli.ts"),
      murmurWorker: join(runner, "murmur/worker.ts"),
      redactionWorker: join(runner, "terminals/redactionWorker.ts"),
    },
    outdir: lib,
    bundle: true,
    platform: "node",
    target: bundleTarget(pin),
    format: "esm",
    // @xterm/headless's module field points at a browser entry it does not ship.
    mainFields: ["main", "module"],
    external: ["node-pty"],
    // ws loads bufferutil and utf-8-validate only if installed; these turn them off, as in
    // the desktop app's bundle (apps/desktop/src/main/bundled-ws.test.ts).
    define: {
      "process.env.WS_NO_BUFFER_UTIL": JSON.stringify("1"),
      "process.env.WS_NO_UTF_8_VALIDATE": JSON.stringify("1"),
    },
    // CommonJS dependencies bundled into an ES module still call require.
    banner: {
      js: 'import { createRequire as __serverRequire } from "node:module"; const require = __serverRequire(import.meta.url);',
    },
    legalComments: "linked",
    metafile: true,
    logLevel: "warning",
  })
  // The licences of the packages it took code from, as the desktop app's build writes them
  // (build-kit's thirdPartyNotices): most keep theirs in a file, which legal comments miss.
  const packages = bundledPackages(
    Object.keys(result.metafile.inputs).map((input) => resolve(process.cwd(), input)),
  )
  const missing = unlicensed(packages)
  if (missing.length > 0)
    throw new Error(
      `Bundled packages that ship no licence text (hold it in tools/build-kit/licences): ${missing.map((one) => one.name).join(", ")}`,
    )
  writeFileSync(join(lib, noticesFile), noticesText(packages))
}

/** Builds the tarball for `options.arch` into `options.out`, and answers its path. */
export const buildServer = async (options: ServerBuild): Promise<string> => {
  const { root, version, arch } = options
  const name = serverName(version, arch)
  const stage = join(options.out, name)
  rmSync(stage, { recursive: true, force: true })
  mkdirSync(stage, { recursive: true })

  const pin = readNodePin(readFileSync(join(root, "backend/runner/node.json"), "utf8"))
  await bundleRunner(root, join(stage, "lib"), pin)

  const pty = dirname(
    createRequire(join(root, "backend/runner/package.json")).resolve("node-pty/package.json"),
  )
  for (const file of ptyFiles(arch)) {
    const from = join(pty, file)
    if (!existsSync(from)) throw new Error(`node-pty has no ${file}`)
    cpSync(from, join(stage, "lib/node_modules/node-pty", file), { recursive: true })
  }

  const relay = options.relay ?? join(root, "backend/relay/dist/novadeck-relay")
  if (!existsSync(relay)) throw new Error(`No relay at ${relay}: build it first`)
  mkdirSync(join(stage, "relay"))
  cpSync(relay, join(stage, "relay/novadeck-relay"))
  chmodSync(join(stage, "relay/novadeck-relay"), 0o755)
  // The relay's build writes the licences of what it links beside it.
  for (const file of relayNotices) {
    const from = join(dirname(relay), file)
    if (!existsSync(from))
      throw new Error(
        `No ${file} beside the relay at ${relay}: give the relay in its build's dist folder, where its build writes ${file}`,
      )
    cpSync(from, join(stage, "relay", file))
  }

  const web = options.web ?? join(root, "backend/runner/dist/web")
  if (!existsSync(join(web, "index.html")))
    throw new Error(`No page at ${web}: run pnpm build:server first`)
  cpSync(web, join(stage, "web"), { recursive: true })
  // What the page's build holds, beside its folder as the runner reads them, and a release's
  // signature where it has one.
  for (const file of buildFiles) {
    const from = join(dirname(web), file)
    if (!existsSync(from)) throw new Error(`No ${file} beside ${web}: run pnpm build:server first`)
    cpSync(from, join(stage, file))
  }
  if (existsSync(join(dirname(web), signatureFile)))
    cpSync(join(dirname(web), signatureFile), join(stage, signatureFile))

  for (const [from, to] of tourFiles)
    cpSync(join(root, from), join(stage, "tour", to), { recursive: true })

  const archive = await fetchNode(pin, arch, options.cache)
  const nodeFolder = `node-v${pin.version}-linux-${arch}`
  mkdirSync(join(stage, "node"))
  run("tar", [
    "-xJf",
    archive,
    "-C",
    join(stage, "node"),
    "--strip-components=1",
    `${nodeFolder}/bin/node`,
    `${nodeFolder}/LICENSE`,
  ])

  mkdirSync(join(stage, "bin"))
  cpSync(
    join(root, "scripts/package/server/novadeck-server.sh"),
    join(stage, "bin/novadeck-server"),
  )
  chmodSync(join(stage, "bin/novadeck-server"), 0o755)
  const installer = readFileSync(join(root, "scripts/install/install-server.sh"), "utf8")
  writeFileSync(
    join(stage, "install-server.sh"),
    renderInstaller(installer, options.repository, version),
    { mode: 0o755 },
  )
  writeFileSync(join(stage, "VERSION"), `${version}\n`)
  cpSync(join(root, "LICENSE"), join(stage, "LICENSE"))

  // Owned by no one in particular and in a fixed order, so the same tree packs the same.
  const tarball = resolve(options.out, tarballName(version, arch))
  run(
    "tar",
    ["--sort=name", "--owner=0", "--group=0", "--numeric-owner", "-czf", tarball, name],
    options.out,
  )
  return tarball
}
