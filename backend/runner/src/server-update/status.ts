import type { ServerCheckFailure, ServerState } from "@novadeck/protocol"

// What the server's own scripts tell the runner (dev-docs/server.md, "Updating from a
// frontend"): `novadeck-server update --check`'s answer, and the status file an update replaces
// at each step. Both are key=value lines.

/** A step an update's status file names (install-server.sh's `report`). */
export type StatusPhase =
  | "starting"
  | "downloading"
  | "verifying"
  | "installing"
  | "restarting"
  | "done"
  | "current"
  | "failed"

/** An update's status file, as read. */
export type Status = {
  readonly phase: StatusPhase
  /** When it was written, in epoch ms. */
  readonly at: number
  readonly from?: string
  readonly to?: string
  readonly words?: string
}

const phases: ReadonlySet<string> = new Set<StatusPhase>([
  "starting",
  "downloading",
  "verifying",
  "installing",
  "restarting",
  "done",
  "current",
  "failed",
])

/** The phases after which nothing more comes. */
export const ended = (phase: StatusPhase): boolean =>
  phase === "done" || phase === "current" || phase === "failed"

/** key=value lines as a map; the first `=` divides them, and later lines win. */
const pairs = (text: string): ReadonlyMap<string, string> =>
  new Map(
    text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.includes("="))
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
  )

const version = (value: string | undefined): string | undefined =>
  value !== undefined && /^[0-9][0-9A-Za-z.+-]{0,63}$/.test(value) ? value : undefined

const words = (value: string | undefined): string | undefined =>
  value === undefined || value === "" ? undefined : value.slice(0, 500)

/** A status file's text as a status, or undefined where it isn't one. `at` is in seconds there. */
export const readStatus = (text: string): Status | undefined => {
  const all = pairs(text)
  const phase = all.get("phase")
  const at = Number(all.get("at"))
  if (phase === undefined || !phases.has(phase) || !Number.isFinite(at)) return undefined
  const from = version(all.get("from"))
  const to = version(all.get("to"))
  const said = words(all.get("words"))
  return {
    phase: phase as StatusPhase,
    at: at * 1000,
    ...(from !== undefined && { from }),
    ...(to !== undefined && { to }),
    ...(said !== undefined && { words: said }),
  }
}

/** A status as its file's text, as the runner writes it when it starts one. */
export const writeStatus = (status: Status): string =>
  [
    `phase=${status.phase}`,
    `at=${Math.floor(status.at / 1000)}`,
    ...(status.from !== undefined ? [`from=${status.from}`] : []),
    ...(status.to !== undefined ? [`to=${status.to}`] : []),
    ...(status.words !== undefined ? [`words=${status.words.replaceAll("\n", " ")}`] : []),
    "",
  ].join("\n")

/**
 * The last line the installer printed to its standard error, as words: its failure, without
 * its colours or its "✗ flatlined —" mark.
 */
export const failureWords = (stderr: string): string | undefined => {
  // eslint-disable-next-line no-control-regex -- Its colours are escape codes.
  const plain = stderr.replaceAll(/\u001b\[[0-9;]*m/g, "")
  const line = plain
    .split("\n")
    .map((each) => each.trim())
    .findLast((each) => each !== "")
  if (line === undefined) return undefined
  const mark = line.indexOf("— ")
  const said = mark === -1 ? line : line.slice(mark + 2)
  return words(said.charAt(0).toUpperCase() + said.slice(1))
}

const failures: ReadonlySet<string> = new Set<ServerCheckFailure>([
  "unreachable",
  "no-server",
  "other",
])

/** What `update --check` found. */
export type Check = {
  readonly channel?: "stable" | "prerelease"
  readonly newest: NonNullable<ServerState["newest"]>
}

/** `update --check`'s answer at `at` (epoch ms): the newest version, or why there is none. */
export const readCheck = (
  result: { readonly code: number | null; readonly stdout: string; readonly stderr: string },
  at: number,
): Check => {
  const all = pairs(result.stdout)
  const said = all.get("channel")
  const channel = said === "stable" || said === "prerelease" ? said : undefined
  const newest = version(all.get("newest"))
  if (result.code === 0 && newest !== undefined) {
    return { ...(channel && { channel }), newest: { version: newest, checkedAt: at } }
  }
  const failed = all.get("failed")
  const reason =
    failed !== undefined && failures.has(failed) ? (failed as ServerCheckFailure) : "other"
  return {
    ...(channel && { channel }),
    newest: {
      version: null,
      checkedAt: at,
      failed: {
        reason,
        words: failureWords(result.stderr) ?? "The check for a newer release failed.",
      },
    },
  }
}

/** A release's numbers, as "1.10.0" is 1, 10, 0. */
const numbers = (release: string): readonly number[] =>
  release.split(/[.+-]/).map((part) => Number.parseInt(part, 10) || 0)

/** Whether release `a` is newer than `b`, by their numbers, as the installer's `sort -V` sees. */
export const newer = (a: string, b: string): boolean => {
  const [x, y] = [numbers(a), numbers(b)]
  for (let at = 0; at < Math.max(x.length, y.length); at += 1) {
    const [p, q] = [x[at] ?? 0, y[at] ?? 0]
    if (p !== q) return p > q
  }
  return false
}
