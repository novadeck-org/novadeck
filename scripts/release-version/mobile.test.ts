import { readFileSync } from "node:fs"
import { join } from "node:path"

import createPreset from "conventional-changelog-conventionalcommits"
import { describe, expect, it } from "vitest"

// The mobile app (apps/mobile) has releases of its own, so a commit under its scope publishes
// no release of the desktop app and the server. `.release-it.json` says so with a `hidden` entry
// per releasing type, ahead of that type's own: the preset takes the first entry whose type and
// scope fit a commit. This reads the real file through the real preset, with a commit taken
// apart by the preset's own patterns, as release-it's step does.

type Preset = {
  readonly parser: {
    readonly headerPattern: RegExp
    readonly revertPattern: RegExp
    readonly noteKeywords: readonly string[]
  }
  readonly whatBump: (commits: readonly object[]) => { readonly level: number } | null
}

const root = join(import.meta.dirname, "..", "..")
const config = (
  JSON.parse(readFileSync(join(root, ".release-it.json"), "utf8")) as {
    readonly plugins: {
      readonly "@release-it/conventional-changelog": { readonly preset: object }
    }
  }
).plugins["@release-it/conventional-changelog"].preset
const preset = (createPreset as (config: object) => Preset)(config)

const levels = ["major", "minor", "patch"] as const

/**
 * What commits with these messages call for: a release's level, or `undefined` for none. A
 * message is its subject line, then a body after an empty line if it has one.
 */
const calledFor = (...messages: readonly string[]): (typeof levels)[number] | undefined => {
  const commits = messages.map((message) => {
    const [header = "", ...body] = message.split("\n")
    const [, type, scope, subject] = preset.parser.headerPattern.exec(header) ?? []
    const notes = body.flatMap((line) =>
      preset.parser.noteKeywords.flatMap((title) =>
        line.startsWith(`${title}: `) ? [{ title, text: line.slice(title.length + 2) }] : [],
      ),
    )
    const [, reverted, hash] = preset.parser.revertPattern.exec(message) ?? []
    const revert = reverted === undefined ? null : { header: reverted, hash }
    return { header, type: type ?? null, scope: scope ?? null, subject, notes, revert }
  })
  const bump = preset.whatBump(commits)
  return bump ? levels[bump.level] : undefined
}

describe("a commit under the mobile scope", () => {
  it("publishes no release, whatever its type", () => {
    expect(
      calledFor(
        "feat(mobile): the list of computers (#1)",
        "fix(mobile): a row that stayed after Remove (#2)",
        "perf(mobile): a faster first screen (#3)",
        "revert(mobile): the list of computers (#4)",
        "build(mobile): the package (#5)",
      ),
    ).toBeUndefined()
  })

  it("leaves the commits beside it to publish what they call for", () => {
    expect(calledFor("feat(mobile): the list of computers (#1)", "fix(ui): a tab (#2)")).toBe(
      "patch",
    )
    expect(calledFor("fix(mobile): a row (#1)", "feat(chat): a composer (#2)")).toBe("minor")
    expect(calledFor("feat(mobile): the list (#1)", "build(deps): bump the npm group (#2)")).toBe(
      "patch",
    )
  })

  it("is told from a scope that only starts or ends with it", () => {
    expect(calledFor("fix(mobile-web): the phone layout (#1)")).toBe("patch")
    expect(calledFor("feat(ui,mobile): both (#1)")).toBe("minor")
  })

  it("still publishes a major release when it declares a breaking change, so it never does", () => {
    // The preset counts a breaking change before it reads the type's entry. The mobile app's
    // versions are its own: nothing under this scope is breaking for the desktop app.
    expect(calledFor("feat(mobile)!: a new list (#1)")).toBe("major")
    expect(calledFor("fix(mobile): a row (#1)\n\nBREAKING CHANGE: rows are gone")).toBe("major")
  })

  it("publishes a release when it is undone under a title with no scope, so a revert keeps the scope", () => {
    // A revert's scope is its own title's. GitHub's "Revert" button writes a title with none,
    // which the pull request title check refuses; `revert(mobile): …` is the one to write.
    const undone = "This reverts commit 0123abc."
    expect(calledFor(`revert(mobile): the list of computers (#2)\n\n${undone}`)).toBeUndefined()
    expect(calledFor(`Revert "feat(mobile): the list of computers (#1)" (#2)\n\n${undone}`)).toBe(
      "patch",
    )
    expect(calledFor(`revert: the list of computers (#2)\n\n${undone}`)).toBe("patch")
  })
})

describe("the types that publish a release", () => {
  it("still do, with any other scope or none", () => {
    expect(calledFor("feat: a feature (#1)")).toBe("minor")
    expect(calledFor("fix(runner): a fix (#1)")).toBe("patch")
    expect(calledFor("perf(ui): a faster list (#1)")).toBe("patch")
    expect(calledFor("chore: nothing (#1)", "docs(mobile): the readme (#2)")).toBeUndefined()
  })
})
