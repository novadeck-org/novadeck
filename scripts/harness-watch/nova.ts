// Nova's pi (harnesses/nova/src/pin.ts) moved to a pi release, as a person moves it by hand
// (#1450): each archive's sha256 from the release's SHA256SUMS and its size from the
// release, the licence read at the commit the release's tag names, and the tests and the
// demo that name the version or the Linux archive's size. Pure: main.ts reads the release.

/** The files a Nova bump changes, from the repository's root. */
export const novaFiles = {
  pin: "harnesses/nova/src/pin.ts",
  pinTest: "harnesses/nova/src/pin.test.ts",
  installTest: "backend/runner/src/shell/install.test.ts",
  demo: "frontend/demo/src/nova.ts",
} as const

/** A pi release as Nova pins it. */
export type NovaRelease = {
  readonly version: string
  /** Each archive's sha256 and size, by its file name. */
  readonly builds: { readonly [file: string]: { readonly sha256: string; readonly size: number } }
  readonly licence: { readonly url: string; readonly sha256: string; readonly size: number }
}

const one = (pattern: RegExp, text: string, what: string): RegExpExecArray => {
  const match = pattern.exec(text)
  if (!match) throw new Error(`pin.ts has no ${what}`)
  return match
}

/** The pi release Nova pins now. */
export const pinnedVersion = (pin: string): string =>
  one(/^ {2}version: "([^"]+)",$/m, pin, "version")[1]!

/** The GitHub repository pi's releases are on, as `owner/name`. */
export const repositoryOf = (pin: string): string =>
  one(/source: "https:\/\/github\.com\/([^/"]+\/[^/"]+)\/releases\/download\//, pin, "source")[1]!

/** The archives Nova pins, by file name. */
export const filesOf = (pin: string): readonly string[] =>
  [...pin.matchAll(/file: "([^"]+)",/g)].map((match) => match[1]!)

/** Every archive's sha256 by its file name, from a release's SHA256SUMS. */
export const parseSums = (sums: string): { readonly [file: string]: string } =>
  Object.fromEntries(
    sums
      .split("\n")
      .map((line) => /^([0-9a-f]{64}) [ *]?(\S+)$/.exec(line.trim()))
      .filter((match) => match !== null)
      .map((match) => [match[2]!, match[1]!]),
  )

/** A size as the pin writes it: `59_026_468`, and `1069` with fewer than five digits. */
export const sizeText = (size: number): string =>
  size < 10_000 ? String(size) : String(size).replace(/\B(?=(\d{3})+(?!\d))/g, "_")

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

// Replaces what `pattern` matches once, failing when it matches nothing.
const swap = (text: string, pattern: RegExp, to: string, what: string): string => {
  if (!pattern.test(text)) throw new Error(`No ${what} to change`)
  return text.replace(pattern, to)
}

/** pin.ts moved to `release`, read on `today` (an ISO date). */
export const rewritePin = (pin: string, release: NovaRelease, today: string): string => {
  const old = pinnedVersion(pin)
  const { version } = release
  let text = swap(pin, /^( {2}version: ")[^"]+(",)$/m, `$1${version}$2`, "version")
  text = swap(text, new RegExp(`(source: "[^"]*/v)${escape(old)}/`), `$1${version}/`, "source")
  text = text
    .replaceAll(`release v${old}`, `release v${version}`)
    .replace(/Read \d{4}-\d\d-\d\d from/, `Read ${today} from`)
  for (const file of filesOf(pin)) {
    const build = release.builds[file]
    if (!build) throw new Error(`pi ${version} has no ${file}`)
    text = swap(
      text,
      new RegExp(`(file: "${escape(file)}",\\s*sha256: ")[0-9a-f]{64}(",\\s*size: )[\\d_]+`),
      `$1${build.sha256}$2${sizeText(build.size)}`,
      `${file}'s sha256 and size`,
    )
  }
  return swap(
    text,
    /(licence: \{\s*url: ")[^"]+(",\s*sha256: ")[0-9a-f]{64}(",\s*size: )[\d_]+/,
    `$1${release.licence.url}$2${release.licence.sha256}$3${sizeText(release.licence.size)}`,
    "licence",
  )
}

/** A test that names Nova's build folder, `<version>-<sha>`, with the new version. */
export const rewriteTest = (text: string, old: string, version: string): string =>
  swap(
    text,
    new RegExp(`\`${escape(old)}-\\$\\{`, "g"),
    `\`${version}-\${`,
    `\`${old}-\${…}\` build folder`,
  )

/** The demo's download, as big as the Linux x64 archive of `version`. */
export const rewriteDemo = (
  text: string,
  old: string,
  version: string,
  linuxSize: number,
): string =>
  swap(
    swap(
      text,
      new RegExp(`pi ${escape(old)}'s Linux archive`),
      `pi ${version}'s Linux archive`,
      "size's comment",
    ),
    /^const size = [\d_]+$/m,
    `const size = ${sizeText(linuxSize)}`,
    "size",
  )

/** The Nova bump's title. */
export const novaTitle = (version: string): string => `fix(nova): run Nova on pi ${version}`

/** The Nova bump's body. */
export const novaBody = (facts: {
  readonly old: string
  readonly version: string
  readonly repository: string
  readonly commit: string
  readonly pull: string
  readonly linuxSize: number
  readonly needsReopen: boolean
}): string =>
  [
    "## What",
    "",
    `Nova runs on pi ${facts.version} in place of ${facts.old}. Each archive's sha256 in \`pinnedPi\` is the v${facts.version} release's \`SHA256SUMS\`, and its size the release's own; the licence is read at the commit the v${facts.version} tag names (${facts.commit.slice(0, 9)}). The tests that name the version, and the demo's download size, follow.`,
    "",
    "Experimental: none",
    "",
    "## Why",
    "",
    `Nova runs the pi that the pi E2E runs, and the harness release watch found pi ${facts.version} green there (${facts.pull}). Opened by the watch (dev-docs/e2e-testing.md, "Harness release watch"): nobody has read pi ${facts.version}'s changelog against what Nova relies on yet, so read it before merging (https://github.com/${facts.repository}/releases/tag/v${facts.version}).`,
    "",
    "## Impact",
    "",
    `The first time Nova starts after the update, it downloads pi ${facts.version} (${(facts.linuxSize / 1e6).toFixed(1)} MB on Linux x64) into a new folder beside ${facts.old}'s. This PR's E2E runs Nova's tour files on Linux and Windows; a PR's macOS job runs only the core scenarios.${
      facts.needsReopen
        ? "\n\nThe Actions token opened this, and GitHub starts no checks for that: close and reopen it to run them."
        : ""
    }`,
  ].join("\n")
