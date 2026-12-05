import { spawnSync } from "node:child_process"
import { resolve } from "node:path"

// The page a runner serves at `/` (architecture/multi-runner-frontend.md, "Step 3b", 3b.1): the
// web app's entry (apps/desktop/renderer/web) built as one a runner serves, whose policy reaches
// only `'self' wss:` (build-kit's `servedSources`). The runner sends that policy as its header.

/** Where `pnpm build:server` puts the page: the runner's `dist/web`, which it serves unless told. */
export const runnerWeb = resolve(import.meta.dirname, "../../backend/runner/dist/web")

/**
 * The environment the build runs in: the one given, built for a runner to serve, with no
 * runner or token of its own (a served page dials the runner it came from).
 */
export const servedEnvironment = (
  environment: NodeJS.ProcessEnv,
): Readonly<Record<string, string>> => {
  const kept = Object.entries(environment).filter(
    (entry): entry is [string, string] =>
      entry[1] !== undefined &&
      entry[0] !== "VITE_NOVADECK_RUNNER_URL" &&
      entry[0] !== "VITE_NOVADECK_RUNNER_TOKEN",
  )
  return { ...Object.fromEntries(kept), VITE_NOVADECK_SERVED: "true" }
}

/**
 * Builds the page into `out`, emptied first; the app's packages must be built already. Its
 * output goes to this process's, or, `quiet`, into the error should it fail.
 */
export const buildServedPage = (out: string, options: { readonly quiet?: boolean } = {}): void => {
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
      resolve(out),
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
}

// `node scripts/build-server/web.ts [folder]`: the page alone, into `folder` or the runner's.
if (import.meta.main) buildServedPage(process.argv[2] ?? runnerWeb)
