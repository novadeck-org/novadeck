// What Harness Release (.github/workflows/harness-release.yml) decides about one harness
// release, pure: whether it runs at all (a release pinned already, or reported or bumped
// before, doesn't), the issue of a failed run, and the pin bump of a green one, or, where the
// watch's token can't push or open it, the issue that says the pin is ready to move, with its
// new entry. main.ts reads GitHub and does what this says.

import { harnesses } from "../../contract/protocol/src/harnesses.ts"
import { readLog, type Failure, type Register } from "../flakes/match.ts"
import { verdictOf, type Verdict } from "../nightly/report.ts"
import { compareVersions, type HarnessId } from "./sources.ts"

/** How a release's run ended, as its issue says. */
export type Outcome = "fails" | "passes"

/** The label of each kind of issue the watch opens. */
export const labels: { readonly [outcome in Outcome]: string } = {
  fails: "harness-release",
  passes: "harness-bump",
}

/** A harness's name, as people call it. */
export const nameOf = (harness: HarnessId): string =>
  harnesses.find((each) => each.id === harness)?.name ?? harness

/** The line that marks an issue as one release's report, which no person writes. */
export const marker = (harness: HarnessId, version: string, outcome: Outcome): string =>
  `<!-- harness-release-watch: ${harness} ${version} ${outcome} -->`

/** The branch of a release's pin bump; Nova's, for pi's release, is `nova`'s. */
export const branchOf = (harness: HarnessId | "nova", version: string): string =>
  `harness-watch/${harness}-${version}`

// Any report's marker, read back: its harness, version and outcome.
const markerPattern = /<!-- harness-release-watch: (\S+) (\S+) (fails|passes) -->/

/** E2E's title for a run of one harness on its latest release (e2e.yml's `run-name`). */
export const runTitle = (harness: HarnessId): string =>
  `E2E on the latest harnesses, only ${harness}`

/** An issue as GitHub lists it; a pull request is listed among them, with `pull_request`. */
export type Issue = {
  readonly number: number
  readonly state: string
  readonly body: string | null
  readonly html_url: string
  readonly pull_request?: unknown
}

/** A pull request as GitHub lists it. */
export type Pull = {
  readonly number: number
  readonly state: string
  readonly merged_at: string | null
  readonly html_url: string
  readonly head: { readonly ref: string }
}

/** The issue reporting this release so, open or closed, if one is. */
export const reportOf = (
  issues: readonly Issue[],
  harness: HarnessId,
  version: string,
  outcome: Outcome,
): Issue | undefined =>
  issues.find(
    (issue) =>
      issue.pull_request === undefined && issue.body?.includes(marker(harness, version, outcome)),
  )

export type Prior = { readonly kind: "run" } | { readonly kind: "skip"; readonly reason: string }

/**
 * Whether a release's E2E runs: not when the pin is at it or past it, nor, unless forced,
 * when an issue reports it, failing or ready (open or closed), or a pull request (open, merged
 * or closed) bumps the pin to it, so a release is reported once however often it is
 * dispatched.
 */
export const prior = (facts: {
  readonly harness: HarnessId
  readonly version: string
  readonly pinned: string
  readonly issues: readonly Issue[]
  readonly pulls: readonly Pull[]
  readonly force?: boolean
}): Prior => {
  const { harness, version, pinned } = facts
  if (compareVersions(version, pinned) <= 0)
    return { kind: "skip", reason: `${nameOf(harness)} is pinned at ${pinned} already.` }
  if (facts.force) return { kind: "run" }
  const issue =
    reportOf(facts.issues, harness, version, "fails") ??
    reportOf(facts.issues, harness, version, "passes")
  if (issue)
    return {
      kind: "skip",
      reason: `#${issue.number} (${issue.state}) reports ${nameOf(harness)} ${version} already.`,
    }
  const pull = facts.pulls.find((each) => each.head.ref === branchOf(harness, version))
  if (pull)
    return {
      kind: "skip",
      reason: `#${pull.number} (${pull.merged_at ? "merged" : pull.state}) moves the pin to ${version} already.`,
    }
  return { kind: "run" }
}

/**
 * The watch's open pin bumps of the harness older than `version`, which a newer one
 * replaces: by their branches, so a person's own pull request is never among them.
 */
export const supersededPulls = (
  pulls: readonly Pull[],
  harness: HarnessId | "nova",
  version: string,
): readonly Pull[] =>
  pulls.filter((pull) => {
    const prefix = branchOf(harness, "")
    if (pull.state !== "open" || !pull.head.ref.startsWith(prefix)) return false
    return compareVersions(pull.head.ref.slice(prefix.length), version) < 0
  })

/**
 * The watch's open "ready to bump" issues of the harness older than `version`, which a newer
 * green release replaces: by their markers, so a person's own issue is never among them.
 */
export const supersededReports = (
  issues: readonly Issue[],
  harness: HarnessId,
  version: string,
): readonly Issue[] =>
  issues.filter((issue) => {
    const found = markerPattern.exec(issue.body ?? "")
    return (
      issue.state === "open" &&
      issue.pull_request === undefined &&
      found?.[1] === harness &&
      found[3] === "passes" &&
      compareVersions(found[2]!, version) < 0
    )
  })

// The install step's line for a harness: `claude 2.1.337: /path/to/bin`
// (scripts/e2e/install/main.ts), after GitHub's timestamp.
const installed = (harness: HarnessId) =>
  new RegExp(`^(?:\\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z )?${harness} (\\S+): `, "m")

/** The version of the harness a job installed, as its log says, if it does. */
export const testedVersion = (log: string, harness: HarnessId): string | undefined =>
  installed(harness).exec(log)?.[1]

/** A job of the run that didn't succeed, with what its log says. */
export type FailedJob = {
  readonly name: string
  readonly conclusion: string
  readonly url: string
  /** Its failed tests, with their lines, when its log was read. */
  readonly failures?: readonly Failure[]
  /** Its log against the known-flake register, when its log was read. */
  readonly verdict?: Verdict
  /**
   * The release of every harness it installed, for Mixed, which runs them all at their
   * latest: another's may have failed it.
   */
  readonly versions?: { readonly [harness: string]: string }
}

/** A job's log read: its failed tests and their verdict. */
export const readJob = (
  register: Register,
  name: string,
  log: string,
): Pick<FailedJob, "failures" | "verdict"> => ({
  failures: readLog(log).failures,
  verdict: verdictOf(register, name, log),
})

/** The run as its last attempt ended, or why it couldn't be followed to its end. */
export type Ended = {
  readonly harness: HarnessId
  /** The release the run installed, or the one dispatched when no log said. */
  readonly version: string
  /** The release the watch dispatched for, when the run installed another. */
  readonly dispatched: string
  readonly pinned: string
  readonly conclusion: string
  readonly url: string
  readonly attempt: number
  readonly failed: readonly FailedJob[]
  /** Its traces and retried tests, with their downloads. */
  readonly artifacts: readonly { readonly name: string; readonly url: string }[]
  /** Why it couldn't be followed to its end, as a run still going when the wait ran out. */
  readonly lost?: string
}

export type Action =
  | { readonly kind: "pin" }
  | {
      readonly kind: "open"
      readonly outcome: Outcome
      readonly title: string
      readonly body: string
    }
  | {
      readonly kind: "comment"
      readonly outcome: Outcome
      readonly issue: number
      readonly body: string
    }
  | { readonly kind: "none"; readonly reason: string }

const failing = new Set(["failure", "timed_out", "startup_failure"])

/** An issue's title for a release that failed, or passed. */
export const issueTitle = (harness: HarnessId, version: string, outcome: Outcome): string =>
  outcome === "fails"
    ? `${nameOf(harness)} ${version} fails the E2E`
    : `${nameOf(harness)} ${version} passed the E2E: ready to bump`

// The most of each a report lists: a file that failed whole can name dozens of tests.
const jobsShown = 12
const testsShown = 8
const linesShown = 12

const code = (text: string): string => `\`${text.replaceAll("`", "'")}\``

// A failure's own lines, without its FAIL line, short enough to read, in a fence nothing
// inside can close.
const errorLines = (failure: Failure): string[] => {
  const lines = (failure.reports[0] ?? "")
    .split("\n")
    .slice(1)
    .filter((line) => line.trim() !== "")
    .slice(0, linesShown)
    .map((line) => (line.length > 200 ? `${line.slice(0, 199)}…` : line).replaceAll("```", "'''"))
  return lines.length === 0 ? [] : ["    ```", ...lines.map((line) => `    ${line}`), "    ```"]
}

const jobLines = (job: FailedJob): string[] => {
  const head = `- [${job.name}](${job.url})${job.conclusion === "failure" ? "" : ` (${job.conclusion})`}`
  if (!job.failures) return [`${head} (log not read)`]
  const known = new Set([...(job.verdict?.known ?? []), ...(job.verdict?.back ?? [])])
  const tests = job.failures
    .slice(0, testsShown)
    .flatMap((failure) => [`  - ${code(failure.test)}`, ...errorLines(failure)])
  const more =
    job.failures.length > testsShown
      ? [`  - and ${job.failures.length - testsShown} more tests`]
      : []
  const other = [
    ...(job.verdict?.outOfTime ?? []).map((each) => `  - Ran out of time: ${each}`),
    ...(job.failures.length === 0
      ? (job.verdict?.unexplained ?? []).map((each) => `  - ${each}`)
      : []),
    ...(known.size > 0 ? [`  - Known flakes among them: ${[...known].map(code).join(", ")}`] : []),
  ]
  const versions = job.versions
    ? [
        `  - It ran every harness at its latest release, so another's may be the cause: ${Object.entries(
          job.versions,
        )
          .map(([id, version]) => `${id} ${version}`)
          .join(", ")}`,
      ]
    : []
  return [head, ...versions, ...tests, ...more, ...other]
}

const report = (run: Ended): string => {
  const name = nameOf(run.harness)
  const newer = newerThanSeen(run)
  const intro = run.lost
    ? `The E2E of ${name} ${run.version} couldn't be followed to its end: ${run.lost} [The run](${run.url}).`
    : `${name} ${run.version} fails the E2E: [${runTitle(run.harness)}](${run.url})${run.attempt > 1 ? `, attempt ${run.attempt}, after a rerun of its failed jobs` : ""}, ended \`${run.conclusion}\`.${newer}`
  const jobs = run.failed.slice(0, jobsShown).flatMap(jobLines)
  const failed =
    run.failed.length === 0
      ? []
      : [
          "",
          `${run.failed.length} job${run.failed.length === 1 ? "" : "s"} failed:`,
          "",
          ...jobs,
          ...(run.failed.length > jobsShown
            ? [`- and ${run.failed.length - jobsShown} more jobs`]
            : []),
        ]
  const artifacts =
    run.artifacts.length === 0
      ? []
      : ["", `Traces: ${run.artifacts.map((each) => `[${each.name}](${each.url})`).join(", ")}.`]
  return [intro, ...failed, ...artifacts].join("\n")
}

/**
 * What the run's end does: a green run bumps the pin; a failed one, or one that couldn't be
 * followed, opens the release's issue, or adds to the one there (open or closed: a person
 * closed it, and reads the comment); a cancelled one does nothing, as whoever cancelled it is
 * there to see it.
 */
export const decide = (run: Ended, issues: readonly Issue[]): Action => {
  if (!run.lost && run.conclusion === "success") return { kind: "pin" }
  if (!run.lost && !failing.has(run.conclusion))
    return { kind: "none", reason: `The run ended \`${run.conclusion}\`.` }
  const body = report(run)
  const issue = reportOf(issues, run.harness, run.version, "fails")
  if (issue) return { kind: "comment", outcome: "fails", issue: issue.number, body }
  return {
    kind: "open",
    outcome: "fails",
    title: issueTitle(run.harness, run.version, "fails"),
    body: [
      marker(run.harness, run.version, "fails"),
      body,
      "",
      `The pin stays at ${run.pinned}. People's ${nameOf(run.harness)} updates itself, so this is what they meet once it has.`,
      "",
      `Opened by the harness release watch (dev-docs/e2e-testing.md, "Harness release watch"); a later run on this release adds a comment here.`,
    ].join("\n"),
  }
}

/**
 * A green run's issue, where the watch's token couldn't push or open its pin bump (`why`):
 * the release is ready to bump, with the pin's new entry (`entry`, or why there is none), for
 * a person or an agent to open. Adds to the one there instead.
 */
export const readyAction = (
  run: Ended,
  issues: readonly Issue[],
  why: string,
  entry: { readonly json: string } | { readonly missing: string },
): Action => {
  const body = `${ready(run, entry)}\n\nThe watch didn't open it itself: ${why}`
  const issue = reportOf(issues, run.harness, run.version, "passes")
  if (issue) return { kind: "comment", outcome: "passes", issue: issue.number, body }
  return {
    kind: "open",
    outcome: "passes",
    title: issueTitle(run.harness, run.version, "passes"),
    body: [
      marker(run.harness, run.version, "passes"),
      body,
      "",
      `Opened by the harness release watch (dev-docs/e2e-testing.md, "Harness release watch"). A pull request that says it closes this one closes it once merged.`,
    ].join("\n"),
  }
}

// A green run's report: what to change, and how.
const ready = (
  run: Ended,
  entry: { readonly json: string } | { readonly missing: string },
): string => {
  const name = nameOf(run.harness)
  const tries =
    run.attempt > 1 ? `, on attempt ${run.attempt} after a rerun of its failed jobs` : ""
  const change =
    "json" in entry
      ? [
          `Move \`${run.harness}\` in \`backend/runner/src/e2e/harnesses.json\` from ${run.pinned} to:`,
          "",
          "```json",
          entry.json,
          "```",
        ]
      : [
          `Move \`${run.harness}\` in \`backend/runner/src/e2e/harnesses.json\` from ${run.pinned} to ${run.version}. Its entry couldn't be written here: ${entry.missing}`,
        ]
  return [
    `${name} ${run.version} passed the E2E: [${runTitle(run.harness)}](${run.url})${tries}. It ran ${name}'s whole suite at this release on main, on Linux, Windows and macOS, with its Windows quirks and Mixed, as a pin bump's dispatch on its branch would; it had no probes, so the next latest-harness night's are the first on it.${newerThanSeen(run)}`,
    "",
    ...change,
    "",
    `Open it as a pull request titled \`${pinTitle(run.harness, run.version)}\`, so its checks run: a unit test can name the version, as #1449's did. Read ${name}'s changelog for what Novadeck relies on.${
      run.harness === "pi"
        ? " Nova runs the pi the pi E2E runs, so move its pin (`harnesses/nova/src/pin.ts`, its tests and the demo's download size) to this release too, as #1450 did."
        : ""
    }`,
  ].join("\n")
}

const newerThanSeen = (run: Ended): string =>
  run.version === run.dispatched
    ? ""
    : ` The watch saw ${run.dispatched}; the run installed ${run.version}, newer still.`

/** One platform's release in Antigravity's own manifest. */
export type ManifestRelease = {
  readonly version: string
  readonly url: string
  readonly sha512: string
}

/**
 * harnesses.json with the harness pinned at `version`: an npm harness's version, or for
 * Antigravity its version and each platform's archive and SHA-512, from that platform's
 * manifest (`releases`, by the manifest's address), which must name the same version.
 */
export const bumpPins = (
  text: string,
  harness: HarnessId,
  version: string,
  releases: { readonly [manifest: string]: ManifestRelease } = {},
): string => {
  const pins = JSON.parse(text) as Record<string, Record<string, unknown>>
  const pin = pins[harness]
  if (!pin) throw new Error(`harnesses.json pins no ${harness}`)
  const platforms = pin.releases as
    | Record<string, { archive: string; sha512: string; manifest: string }>
    | undefined
  const next: Record<string, unknown> = { ...pin, version }
  if (platforms)
    next.releases = Object.fromEntries(
      Object.entries(platforms).map(([platform, release]) => {
        const found = releases[release.manifest]
        if (!found) throw new Error(`no manifest read for ${platform}: ${release.manifest}`)
        if (found.version !== version)
          throw new Error(
            `${platform}'s manifest names ${found.version}, not ${version}: it moved on since the run`,
          )
        if (!/^[0-9a-f]{128}$/.test(found.sha512))
          throw new Error(`${platform}'s manifest names no SHA-512`)
        return [platform, { ...release, archive: found.url, sha512: found.sha512 }]
      }),
    )
  return `${JSON.stringify({ ...pins, [harness]: next }, null, 2)}\n`
}

/** The harness's entry alone, as `bumpPins` writes it, for an issue to quote. */
export const pinEntry = (bumped: string, harness: HarnessId): string =>
  JSON.stringify({ [harness]: (JSON.parse(bumped) as Record<string, unknown>)[harness] }, null, 2)

/** The pin bump's title, for the pull request an agent opens. */
export const pinTitle = (harness: HarnessId, version: string): string =>
  `test(e2e): move the ${nameOf(harness)} pin to ${version}`

/** The pin bump's body. */
export const pinBody = (run: Ended): string => {
  const name = nameOf(run.harness)
  const tries =
    run.attempt > 1 ? `, on attempt ${run.attempt} after a rerun of its failed jobs` : ""
  return [
    "## What",
    "",
    `Moves the ${name} pin the E2E runs (\`backend/runner/src/e2e/harnesses.json\`) from ${run.pinned} to ${run.version}, its newest release.${
      run.harness === "agy" ? " Each platform's archive and SHA-512 are its own manifest's." : ""
    }`,
    "",
    "## Why",
    "",
    `${name} ${run.version} is out, and people's ${name} updates itself to it. Its E2E on this release passed on Linux, Windows and macOS: [${runTitle(run.harness)}](${run.url})${tries}.${newerThanSeen(run)}`,
    "",
    `Opened by the harness release watch (dev-docs/e2e-testing.md, "Harness release watch"). Read ${name}'s changelog for what Novadeck relies on before merging.`,
    "",
    "## Impact",
    "",
    `The pinned E2E, of pull requests and of the nights, runs ${name} ${run.version} from here on. The run above ran ${name}'s whole suite at this release on main, macOS included, with its Windows quirks and Mixed, as a pin bump's dispatch on its branch would; it had no probes, so the next latest-harness night's are the first on this release. This pull request's own checks run the unit tests, which can name the version, as #1449's did.`,
  ].join("\n")
}
