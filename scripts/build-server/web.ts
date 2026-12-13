import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { parseArgs } from "node:util"

// The page a runner serves at `/` (architecture/multi-runner-frontend.md, "Step 3b", 3b.1): the
// web app's entry (apps/desktop/renderer/web) built as one a runner serves, whose policy reaches
// only `'self' wss:` (build-kit's `servedSources`). The runner sends that policy as its header.
//
// With the page goes its build (architecture/signed-builds-rfc.md, §2; the runner's
// tunnel/build.ts writes it): `index.tunnel.html` in the page's folder, and `build.manifest` and
// `build.statement` beside the folder, which say what a phone may load over the tunnel. A
// release builds the page once and signs that statement, and every package takes that build
// (`NOVADECK_WEB_BUILD`) rather than make its own; a build made here has no signature.

const root = resolve(import.meta.dirname, "../..")

/** Where `pnpm build:server` puts the page: the runner's `dist/web`, which it serves unless told. */
export const runnerWeb = resolve(root, "backend/runner/dist/web")

/** The files of a build beside its page's folder; a build from source has no signature. */
export const buildFiles = ["build.manifest", "build.statement"] as const
export const signatureFile = "build.sig"

/**
 * The environment the build runs in: the one given, built for production and for a runner to
 * serve, with no setting of the page's from whoever builds it (no `VITE_*`: a served page dials
 * the runner it came from), so the same commit builds the same page wherever it is built.
 */
export const servedEnvironment = (
  environment: NodeJS.ProcessEnv,
): Readonly<Record<string, string>> => {
  const kept = Object.entries(environment).filter(
    (entry): entry is [string, string] => entry[1] !== undefined && !entry[0].startsWith("VITE_"),
  )
  return { ...Object.fromEntries(kept), NODE_ENV: "production", VITE_NOVADECK_SERVED: "true" }
}

/** What a build made here is of: the app's version and the commit checked out, where known. */
export type Source = { readonly version?: string | undefined; readonly commit?: string | undefined }

const sourceHere = (source: Source): { readonly version: string; readonly commit: string } => {
  const version =
    source.version ??
    (
      JSON.parse(readFileSync(join(root, "apps/desktop/package.json"), "utf8")) as {
        version: string
      }
    ).version
  if (source.commit !== undefined) return { version, commit: source.commit }
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" })
  const commit = head.status === 0 ? head.stdout.trim() : ""
  // No commit to name, as in a source archive: the build still states one, of no commit.
  return { version, commit: /^[0-9a-f]{40}$/.test(commit) ? commit : "0".repeat(40) }
}

// The runner's own command for a build's files (backend/runner/src/tunnel/build-cli.ts): the
// rules a build is written and read by are the runner's. Run from its source with the tsx the
// runner's `dev` runs on, as the command reads nothing but Node's own modules: no package
// need be built for it.
const build = (args: readonly string[]): string => {
  const runner = join(root, "backend/runner")
  const tsx = createRequire(join(runner, "package.json")).resolve("tsx/cli")
  const result = spawnSync(
    process.execPath,
    [tsx, join(runner, "src/tunnel/build-cli.ts"), ...args],
    { encoding: "utf8" },
  )
  if (result.status !== 0) throw new Error(result.stderr.trim() || "The build's command failed.")
  return result.stdout.trim()
}

/** The id of the build at `web`, held to its manifest; it throws, saying how, for one that isn't. */
export const checked = (web: string): string => {
  try {
    return build(["check", resolve(web)])
  } catch (error) {
    throw new Error(`The web build at ${web} isn't what its manifest says.`, { cause: error })
  }
}

/**
 * Serves the build at `web` both ways at once, as this network's page and as the tunnel's build
 * (the runner's tunnel/probe.ts), each fetch held to its own bytes and headers; it throws,
 * saying how, for one that isn't.
 */
export const served = (web: string): void => {
  try {
    build(["probe", resolve(web)])
  } catch (error) {
    throw new Error(`The web build at ${web} isn't served as its own.`, { cause: error })
  }
}

/**
 * Puts the build in `from` (its `web/`, and the files beside it) at `web`, in place of whatever
 * was there, and holds what arrived to its manifest. Its signature comes with it, if it has one.
 */
export const takeBuild = (
  from: string,
  web: string,
  options: { readonly quiet?: boolean } = {},
): string => {
  const source = resolve(from)
  const out = resolve(web)
  for (const name of ["web/index.html", ...buildFiles])
    if (!existsSync(join(source, name)))
      throw new Error(`No ${name} in the web build at ${source}.`)
  // Held to its manifest where it is, before anything here makes way for it.
  checked(join(source, "web"))
  rmSync(out, { recursive: true, force: true })
  mkdirSync(dirname(out), { recursive: true })
  cpSync(join(source, "web"), out, { recursive: true })
  for (const name of buildFiles) cpSync(join(source, name), join(dirname(out), name))
  // Never another build's signature beside this one.
  rmSync(join(dirname(out), signatureFile), { force: true })
  if (existsSync(join(source, signatureFile)))
    cpSync(join(source, signatureFile), join(dirname(out), signatureFile))
  const id = checked(out)
  if (options.quiet !== true) console.log(`The page is build ${id}, taken from ${source}.`)
  return id
}

/**
 * Builds the page into `web`, emptied first, and writes its build's files; the app's packages
 * must be built already. Its output goes to this process's, or, `quiet`, into
 * the error should it fail. Answers the build's id.
 */
export const buildServedPage = (
  web: string,
  options: { readonly quiet?: boolean } & Source = {},
): string => {
  const out = resolve(web)
  const result = spawnSync(
    "pnpm",
    [
      "--filter",
      "@novadeck/desktop",
      "exec",
      "vite",
      "build",
      "--mode",
      "web",
      "--outDir",
      out,
      "--emptyOutDir",
    ],
    {
      stdio: options.quiet === true ? "pipe" : "inherit",
      encoding: "utf8",
      env: servedEnvironment(process.env),
      shell: process.platform === "win32",
    },
  )
  if (result.status !== 0)
    throw new Error(
      `The page's build failed (${result.status ?? result.signal}).\n${result.stdout ?? ""}${result.stderr ?? ""}`,
    )
  const source = sourceHere(options)
  const id = build(["write", out, source.version, source.commit])
  if (options.quiet !== true) console.log(`The page is build ${id}, with no signature.`)
  return id
}

/**
 * The page at `web`: the build `from` names, taken as it is, or, with none, one built here.
 * `from` is `NOVADECK_WEB_BUILD` where the page is built from a command.
 */
export const servedPage = (
  web: string,
  from: string | undefined,
  options: { readonly quiet?: boolean } & Source = {},
): string => (from ? takeBuild(from, web, options) : buildServedPage(web, options))

// `node scripts/build-server/web.ts [folder] [--version <version>] [--commit <commit>]`: the
// page alone, into `folder` or the runner's, with its build's files beside that folder.
if (import.meta.main) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { version: { type: "string" }, commit: { type: "string" } },
  })
  servedPage(positionals[0] ?? runnerWeb, process.env.NOVADECK_WEB_BUILD, values)
}
