import { execFileSync } from "node:child_process"
import { appendFileSync, readdirSync, readFileSync } from "node:fs"

import {
  followsChange,
  parseAffected,
  parseHarnesses,
  plan,
  type Durations,
  type Sharding,
} from "./plan.ts"

// `node scripts/e2e/plan/main.ts`: decides which E2E rows a run needs and prints the plan as
// JSON; in Actions it also sets the job's outputs `run`, `held`, `os`, `quirks`, and each system's
// rows (`linux`, `windows`, `macos`). A draft (`DRAFT`) holds macOS back. A pull request
// reads its changes from `BASE_SHA` and `HEAD_SHA` (the full history must be there), and so
// does a merge queue's group, its `merge_group.base_sha` and `head_sha` given as those; any
// other event, or anything that can't be read, runs everything. A dispatch's `harnesses`
// input (`HARNESSES`, ids apart by commas) keeps only those harnesses' rows, and Mixed.

const pins = new URL("../../../backend/runner/src/e2e/harnesses.json", import.meta.url)
const suite = new URL("../../../backend/runner/src/e2e/", import.meta.url)
const durations = new URL("durations.json", import.meta.url)

/** The suite's files and their recorded times, which a split harness's shards are made by. */
export const sharding = (): Sharding => ({
  suite: readdirSync(suite)
    .filter((file) => file.endsWith(".e2e.ts"))
    .toSorted(),
  durations: JSON.parse(readFileSync(durations, "utf8")) as Durations,
})

const run = (
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): string | undefined => {
  try {
    return execFileSync(command, args, {
      encoding: "utf8",
      env,
      stdio: ["ignore", "pipe", "inherit"],
    })
  } catch (error) {
    console.error(
      `${command} ${args.join(" ")} failed: ${error instanceof Error ? error.message : error}`,
    )
    return undefined
  }
}

const facts = (event: string, base: string | undefined, head: string | undefined) => {
  if (!followsChange(event))
    return { event, affected: undefined, runner: undefined, files: undefined }
  if (!base || !head) {
    console.error("BASE_SHA or HEAD_SHA is missing: running everything.")
    return { event, affected: undefined, runner: undefined, files: undefined }
  }
  const env = { ...process.env, TURBO_SCM_BASE: base, TURBO_SCM_HEAD: head }
  // Without pnpm's check of the install, which can print to stdout ahead of turbo's JSON.
  const ls = (...args: string[]) =>
    run(
      "pnpm",
      ["--config.verify-deps-before-run=false", "exec", "turbo", "ls", ...args, "--output", "json"],
      env,
    )
  const turbo = ls("--affected")
  // The runner and what it builds on: a change to any other package can't reach the suite.
  const closure = ls("--filter", "@novadeck/runner...")
  // Unquoted and NUL-separated, so a path with spaces or non-ASCII letters reads as it is.
  const diff = run(
    "git",
    [
      "-c",
      "core.quotePath=false",
      "diff",
      "-z",
      "--name-only",
      "--no-renames",
      `${base}...${head}`,
    ],
    env,
  )
  return {
    event,
    // Only a pull request's payload says so; a merge group, or anything else, runs macOS.
    draft: event === "pull_request" && process.env.DRAFT === "true",
    affected: turbo === undefined ? undefined : parseAffected(turbo),
    runner: closure === undefined ? undefined : parseAffected(closure),
    files: diff?.split("\0").filter(Boolean),
  }
}

export const main = (): void => {
  const ids = Object.keys(JSON.parse(readFileSync(pins, "utf8")) as object)
  const found = facts(
    process.env.GITHUB_EVENT_NAME ?? "",
    process.env.BASE_SHA,
    process.env.HEAD_SHA,
  )
  console.error(
    `${found.event || "no event"}: ${found.affected?.length ?? "unknown"} affected packages, ${found.files?.length ?? "unknown"} changed files`,
  )
  const only = parseHarnesses(process.env.HARNESSES, ids)
  if (only) console.error(`Only ${only.join(", ")}, as the dispatch asked.`)
  const decided = plan({ ...found, ...(only ? { only } : {}) }, ids, sharding())
  console.log(JSON.stringify(decided, null, 2))
  const output = process.env.GITHUB_OUTPUT
  if (output)
    appendFileSync(
      output,
      [
        `run=${decided.run}`,
        `held=${decided.held}`,
        `os=${JSON.stringify(decided.os)}`,
        `linux=${JSON.stringify(decided.jobs.linux)}`,
        `windows=${JSON.stringify(decided.jobs.windows)}`,
        `macos=${JSON.stringify(decided.jobs.macos)}`,
        `quirks=${JSON.stringify(decided.quirks)}`,
        "",
      ].join("\n"),
    )
}

if (import.meta.main) {
  try {
    main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
