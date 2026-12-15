// What the app runs on beside its own code: what a packaged build ships in its resources
// folder, or a development run finds in the repository.
import { readFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"

import { app } from "electron"

import { releaseDownloadsUrl, releaseRepositoryOf } from "./releases/repository.js"

/** Where a development run's UI dev server serves the app's page. */
export const developmentOrigin = "http://127.0.0.1:5173"

/** The packaged UI's page, which the app's windows load once packaged. */
export const uiFile = (): string => join(process.resourcesPath, "ui", "index.html")

/** The address of the app's own page: the packaged UI's file, or the dev server. */
export const uiAddress = (): string =>
  app.isPackaged ? pathToFileURL(uiFile()).href : developmentOrigin

/** Waits for the UI dev server to answer, as a development run starts beside it. */
export const waitForUi = async (origin: string, attempts = 100): Promise<void> => {
  try {
    const response = await fetch(origin)
    if (response.ok) return
  } catch {
    // The UI dev server is still starting.
  }

  if (attempts === 1) throw new Error(`UI did not become ready at ${origin}`)

  await new Promise((resolve) => setTimeout(resolve, 100))
  return waitForUi(origin, attempts - 1)
}

/**
 * The relay agents start for Novadeck's MCP server and hooks: shipped beside the UI, or built
 * in the relay's package, which the app's dependency on it finds wherever its folder is.
 */
export const relayPath = (): string => {
  const name = process.platform === "win32" ? "novadeck-relay.exe" : "novadeck-relay"
  if (app.isPackaged) return join(process.resourcesPath, "relay", name)
  const relay = createRequire(join(app.getAppPath(), "package.json")).resolve("@novadeck/relay")
  return join(dirname(relay), "dist", name)
}

/** The helper the desktop host starts after the person grants an agent control. */
const computerUseName =
  process.platform === "win32" ? "novadeck-computer-use.exe" : "novadeck-computer-use"

export const computerUsePath = (): string =>
  app.isPackaged
    ? join(process.resourcesPath, "computer-use", computerUseName)
    : builtComputerUse(app.getAppPath())

export const builtComputerUse = (appPath: string): string => {
  const entry = createRequire(join(appPath, "package.json")).resolve("@novadeck/computer-use")
  return join(dirname(entry), "dist", computerUseName)
}

/**
 * The page the runner serves to phones, browsers and other machines once the person lets them
 * reach this computer (Preferences > Machines): the web build shipped beside the UI, or, in
 * development, the one `pnpm --filter @novadeck/desktop build` makes in the app's folder. The
 * files that say what the build holds (build.manifest, build.statement) are beside it.
 */
export const webFolder = (): string =>
  join(
    app.isPackaged ? join(process.resourcesPath, "served") : join(app.getAppPath(), "dist-served"),
    "web",
  )

/** The folders the tour's seed project and its library are read from (`TourAssets`, the tour's). */
export type TourFolders = { readonly seed: string; readonly three: string }

/**
 * Where the runner finds the tour's seed project and the library its page runs on: shipped in
 * the resources folder, the library as the files it takes of its package, or, in development,
 * the repository's seed and the package's own folder, found from the tour's package, which
 * the runner package depends on. The runner is bundled, so it can't find them from its own
 * place.
 */
export const tourAssets = (): TourFolders => {
  if (app.isPackaged) {
    const folder = join(process.resourcesPath, "tour")
    return {
      seed: join(folder, "seed"),
      three: join(folder, "three"),
    }
  }
  const runner = createRequire(join(app.getAppPath(), "package.json")).resolve("@novadeck/runner")
  const manifest = createRequire(runner).resolve("@novadeck/tour-runner/package.json")
  const tour = createRequire(manifest)
  // A package's folder is two up from its entry (`build/three.cjs`): it doesn't list its
  // manifest among its exports.
  const packageFolder = (name: string): string => join(dirname(tour.resolve(name)), "..")
  return {
    seed: join(dirname(manifest), "assets", "seed"),
    three: packageFolder("three"),
  }
}

/**
 * The repository the packaged build was released from, as `resources/app-update.yml`
 * names it, or undefined when that file is missing or names none GitHub could have.
 */
export const releaseRepository = async (): Promise<ReturnType<typeof releaseRepositoryOf>> =>
  releaseRepositoryOf(
    await readFile(join(process.resourcesPath, "app-update.yml"), "utf8").catch(() => ""),
  )

/** An engine's manifest, and the folder or address its archive is downloaded from. */
export type EngineFiles = { readonly manifest: string; readonly source: string }

/**
 * Where a development run finds the engine `pnpm build:engine` built in the engine package
 * `name`, as the package itself says: the app's dependency on it finds it wherever its folder
 * is, from `appPath`. Loaded as it is, not bundled, so it names its own folder. Where the
 * package can't be loaded, as before a `pnpm install` that links it, both are empty: the
 * runner then finds no engine, as it does one never built, and the app still starts.
 */
export const builtEngine = async (
  appPath: string,
  name: "@novadeck/whisper" | "@novadeck/murmur",
): Promise<EngineFiles> => {
  try {
    const entry = createRequire(join(appPath, "package.json")).resolve(name)
    const built = (await import(/* @vite-ignore */ pathToFileURL(entry).href)) as {
      readonly engineDirectory: string
      readonly engineManifest: string
    }
    return { manifest: built.engineManifest, source: built.engineDirectory }
  } catch {
    return { manifest: "", source: "" }
  }
}

/**
 * Where an engine is found: the manifest shipped beside the UI in `packaged`, or the one
 * `pnpm build:engine` built in the engine package `built`; and where its archive is downloaded
 * from, which is the release this build came from once packaged, in the repository
 * app-update.yml names. Without one the source is empty, and installing the engine fails
 * rather than download from a guess. The `sourceVariable` points a build at another folder
 * or address, as a local or pull request build needs: it has no release of its own to
 * download from.
 */
const engineFiles = async (
  built: Parameters<typeof builtEngine>[1],
  packaged: string,
  sourceVariable: string,
): Promise<EngineFiles> => {
  if (!app.isPackaged) return builtEngine(app.getAppPath(), built)
  const override = process.env[sourceVariable]
  const repository = override ? undefined : await releaseRepository()
  return {
    manifest: join(process.resourcesPath, packaged, "engine.json"),
    source: override || (repository && releaseDownloadsUrl(repository, app.getVersion())) || "",
  }
}

/** Where voice input finds its engine; see `engineFiles`. */
export const voiceEngine = (): Promise<EngineFiles> =>
  engineFiles("@novadeck/whisper", "voice", "NOVADECK_VOICE_SOURCE")

/** Where murmur finds its engine; see `engineFiles`. */
export const murmurEngine = (): Promise<EngineFiles> =>
  engineFiles("@novadeck/murmur", "murmur", "NOVADECK_MURMUR_SOURCE")
