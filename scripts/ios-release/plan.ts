// Whether a release uploads the iPhone app to TestFlight (.github/workflows/release.yml, job
// iOS Plan; dev-docs/release-signing.md, "The iPhone app"). The shell rarely changes, and an
// upload costs a Mac a quarter of an hour, so a release uploads only when the app would be
// another app than TestFlight's newest build, or when that build is near its end:
//
// - what the app is built from changed since the release whose version that build is (its
//   tag, vX.Y.Z, against the commit this release is of), or
// - that build is more than 60 days old, of the 90 a TestFlight build lasts.
//
// What the app is built from, as the iOS job builds it (`pnpm --filter @novadeck/mobile sync
// ios`, which is `vite build && cap sync`, then xcodebuild on apps/mobile/ios):
//
// - apps/mobile, but for its Android project: the page Vite builds, the configs, the Xcode
//   project, its Info.plist, entitlements and assets;
// - the packages the lockfile resolves for the app's dependencies (Capacitor, whose iOS sources
//   Xcode compiles) and for the tools its build runs (Vite, the Capacitor CLI, and TypeScript,
//   which the CLI compiles capacitor.config.ts with), with
//   everything they depend on: the lockfile's entries, not its text, which changes with every
//   package's dependencies;
// - the iOS job in release.yml, without its comments: the Xcode it builds with, and how.
//
// plan.test.ts holds the app to that list: its build script, the modules its configs import, and
// no workspace package among its dependencies.

import { execFileSync } from "node:child_process"

/** The app's folder, and the git pathspecs of what in it the iOS build reads. */
export const appFolder = "apps/mobile"
export const appPaths = [appFolder, `:(exclude)${appFolder}/android`]

/** The packages the build runs, beside the app's own dependencies. */
// TypeScript too: `cap sync` compiles capacitor.config.ts with the app's own.
export const buildTools = ["vite", "@capacitor/cli", "typescript"]

/** A build older than this is replaced, well before TestFlight expires it at 90 days. */
export const maxAgeDays = 60

const day = 24 * 60 * 60 * 1000

const unquote = (text: string): string => text.trim().replace(/^'(.*)'$/, "$1")

/** A top-level section of a pnpm lockfile (v9): its lines, up to the next. */
const section = (lines: readonly string[], name: string): string[] => {
  const start = lines.indexOf(`${name}:`)
  if (start === -1) throw new Error(`The lockfile has no ${name} section.`)
  const end = lines.findIndex((line, at) => at > start && /^\S/.test(line))
  return lines.slice(start + 1, end === -1 ? lines.length : end)
}

/** The entry a dependency resolves to: `name@version`, or an alias's own `name@version`. */
const entry = (name: string, version: string): string => {
  if (version.startsWith("link:"))
    throw new Error(
      `${name} is a workspace package (${version}): add its folder to what the iPhone app is built from (scripts/ios-release/plan.ts).`,
    )
  // An alias (`string-width-cjs: string-width@4.2.3`) names its package in its version.
  return /^[^(]+@/.test(version) && !/^\d/.test(version) ? version : `${name}@${version}`
}

/**
 * The lockfile entries the app's build installs: its dependencies and those of `tools` among
 * its devDependencies, with all they depend on, sorted. They name each package's version and
 * those of the peers it was resolved with, and a patch's hash, so the list changes when any of
 * those does.
 */
export const lockedPackages = (
  lock: string,
  importer = appFolder,
  tools: readonly string[] = buildTools,
): string[] => {
  const lines = lock.split(/\r?\n/)
  const importers = section(lines, "importers")
  const start = importers.findIndex((line) => unquote(line) === `${importer}:`)
  if (start === -1) throw new Error(`The lockfile has no importer ${importer}.`)
  const end = importers.findIndex((line, at) => at > start && /^ {2}\S/.test(line))
  const own = importers.slice(start + 1, end === -1 ? importers.length : end)
  const roots: string[] = []
  let group = ""
  let name = ""
  for (const line of own) {
    const found = /^( {4}| {6}| {8})(\S.*?):\s*(.*)$/.exec(line)
    if (!found) continue
    const [, indent, key, value] = found as unknown as [string, string, string, string]
    if (indent.length === 4) group = key
    else if (indent.length === 6) name = unquote(key)
    else if (key === "version") {
      const wanted =
        group === "dependencies" ||
        group === "optionalDependencies" ||
        (group === "devDependencies" && tools.includes(name))
      if (wanted) roots.push(entry(name, unquote(value)))
    }
  }
  for (const tool of tools)
    if (!roots.some((root) => root.startsWith(`${tool}@`)))
      throw new Error(`${importer} doesn't depend on ${tool}, which its build runs.`)

  // Each snapshot, two spaces in, with what it depends on, six spaces in.
  // Resolved only as the walk reaches them: another package's oddity is none of the app's.
  const snapshots = new Map<string, [string, string][]>()
  let current: [string, string][] | undefined
  for (const line of section(lines, "snapshots")) {
    const key = /^ {2}(\S.*?):(?:\s*\{\})?\s*$/.exec(line)
    if (key) {
      current = []
      snapshots.set(unquote(key[1]!), current)
      continue
    }
    const dependency = /^ {6}(\S.*?):\s*(\S.*)$/.exec(line)
    if (dependency && current) current.push([unquote(dependency[1]!), unquote(dependency[2]!)])
  }

  const seen = new Set<string>()
  const queue = [...roots]
  while (queue.length > 0) {
    const next = queue.pop()!
    if (seen.has(next)) continue
    const dependencies = snapshots.get(next)
    if (!dependencies) throw new Error(`The lockfile has no snapshot ${next}.`)
    seen.add(next)
    queue.push(...dependencies.map(([dependency, version]) => entry(dependency, version)))
  }
  return [...seen].toSorted()
}

/** A job of a workflow without its comments, or `undefined` where it has none of that id. */
export const jobText = (workflow: string, id: string): string | undefined => {
  const lines = workflow.split(/\r?\n/).filter((line) => !/^\s*#/.test(line))
  const start = lines.indexOf(`  ${id}:`)
  if (start === -1) return undefined
  const end = lines.findIndex((line, at) => at > start && /^ {2}[\w-]+:\s*$/.test(line))
  return lines
    .slice(start, end === -1 ? lines.length : end)
    .join("\n")
    .trimEnd()
}

const git = (root: string, args: readonly string[]): string =>
  execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })

const fileAt = (root: string, commit: string, path: string): string | undefined => {
  try {
    return git(root, ["show", `${commit}:${path}`])
  } catch {
    return undefined
  }
}

/**
 * What the app is built from that differs between `tag` and `commit`, one line each, or
 * `undefined` when the repository has no such tag.
 */
export const changesSince = (root: string, tag: string, commit: string): string[] | undefined => {
  try {
    git(root, ["rev-parse", "--verify", "--quiet", `refs/tags/${tag}^{commit}`])
  } catch {
    return undefined
  }
  const changes = git(root, ["diff", "--name-only", tag, commit, "--", ...appPaths])
    .split("\n")
    .filter(Boolean)

  // The tag's lockfile may be from before the app was: then its files are all changes anyway.
  // This commit's must be read, or the check fails.
  const lockAt = (at: string): string => {
    const lock = fileAt(root, at, "pnpm-lock.yaml")
    if (lock === undefined) throw new Error(`${at} has no pnpm-lock.yaml.`)
    return lock
  }
  const after = lockedPackages(lockAt(commit))
  let before: string[] | undefined
  try {
    before = lockedPackages(lockAt(tag))
  } catch (error) {
    changes.push(`pnpm-lock.yaml: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (before) {
    const added = after.filter((each) => !before.includes(each))
    const removed = before.filter((each) => !after.includes(each))
    for (const each of removed) changes.push(`pnpm-lock.yaml: − ${each}`)
    for (const each of added) changes.push(`pnpm-lock.yaml: + ${each}`)
  }

  const job = (at: string): string | undefined => {
    const workflow = fileAt(root, at, ".github/workflows/release.yml")
    return workflow === undefined ? undefined : jobText(workflow, "ios")
  }
  if (job(tag) !== job(commit)) changes.push(".github/workflows/release.yml: the iOS job")
  return changes
}

/** TestFlight's newest build that hasn't expired: its version, and when it was uploaded. */
export type Newest = { readonly version: string; readonly uploaded: Date }

export type Plan = { readonly upload: boolean; readonly reason: string }

const date = (when: Date): string => when.toISOString().slice(0, 10)

const parts = (version: string): number[] | undefined =>
  /^\d+(\.\d+)*$/.test(version) ? version.split(".").map(Number) : undefined

/** Whether version `a` comes after `b`, each as dot-separated numbers; `false` where either isn't. */
export const newer = (a: string, b: string): boolean => {
  const [left, right] = [parts(a), parts(b)]
  if (!left || !right) return false
  for (let at = 0; at < Math.max(left.length, right.length); at++) {
    const difference = (left[at] ?? 0) - (right[at] ?? 0)
    if (difference !== 0) return difference > 0
  }
  return false
}

/**
 * Whether release `version` uploads, and why, from TestFlight's newest build, the time, and what changed since
 * that build's tag (`changes(tag)`, as changesSince).
 */
export const decide = (
  version: string,
  newest: Newest | undefined,
  now: Date,
  changes: (tag: string) => readonly string[] | undefined,
): Plan => {
  if (!newest)
    return { upload: true, reason: "TestFlight has no build of the app that hasn't expired." }
  const age = Math.floor((now.getTime() - newest.uploaded.getTime()) / day)
  const build = `TestFlight's newest build, ${newest.version}, uploaded ${date(newest.uploaded)}`
  // A rerun of an older release's run: TestFlight already has a later release's build.
  if (newer(newest.version, version))
    return { upload: false, reason: `${build}, is of a later version than ${version}.` }
  if (age > maxAgeDays)
    return {
      upload: true,
      reason: `${build}, is ${age} days old: past ${maxAgeDays} of the 90 a build lasts.`,
    }
  const tag = `v${newest.version}`
  const changed = changes(tag)
  if (!changed)
    return {
      upload: true,
      reason: `${build}, has no tag ${tag} to compare with, so what changed since can't be told.`,
    }
  if (changed.length > 0) {
    const shown = changed.slice(0, 20).map((each) => `\n- ${each}`)
    const more = changed.length > 20 ? `\n- and ${changed.length - 20} more` : ""
    return {
      upload: true,
      reason: `What the app is built from changed since ${tag} (${build}):${shown.join("")}${more}`,
    }
  }
  const expires = new Date(newest.uploaded.getTime() + maxAgeDays * day)
  return {
    upload: false,
    reason: `Nothing the app is built from changed since ${tag}, and ${build}, is ${age} days old: testers keep it. A release from ${date(expires)} on uploads a new one.`,
  }
}
