import { readFileSync } from "node:fs"
import { join } from "node:path"

import createPreset from "conventional-changelog-conventionalcommits"
import { describe, expect, it } from "vitest"

// The phone app (apps/mobile) ships in every release, as novadeck-android.apk, so a commit under
// its scope releases like any other: `.release-it.json` gives the `mobile` scope no entry of its
// own. This reads the real file through the real preset, with a commit taken apart by the
// preset's own patterns, as release-it's step does.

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
  it("publishes a minor release for a feature, and a patch for a fix or a speed-up", () => {
    expect(calledFor("feat(mobile): the list of computers (#1)")).toBe("minor")
    expect(calledFor("fix(mobile): a row that stayed after Remove (#2)")).toBe("patch")
    expect(calledFor("perf(mobile): a faster first screen (#3)")).toBe("patch")
    expect(calledFor("revert(mobile): the list of computers (#4)")).toBe("patch")
  })

  it("publishes nothing for the build or CI", () => {
    expect(calledFor("build(mobile): the package (#1)")).toBeUndefined()
    expect(calledFor("ci(mobile): the Android job (#2)")).toBeUndefined()
    expect(
      calledFor("ci: the Mobile workflow (#3)", "docs(mobile): the readme (#4)"),
    ).toBeUndefined()
  })

  it("takes the largest step among the commits beside it", () => {
    expect(calledFor("feat(mobile): the list (#1)", "fix(ui): a tab (#2)")).toBe("minor")
    expect(calledFor("fix(mobile): a row (#1)", "feat(chat): a composer (#2)")).toBe("minor")
    expect(calledFor("fix(mobile): a row (#1)", "build(deps): bump the npm group (#2)")).toBe(
      "patch",
    )
  })

  it("publishes a major release when it declares a breaking change, as any scope does", () => {
    expect(calledFor("feat(mobile)!: a new list (#1)")).toBe("major")
    expect(calledFor("fix(mobile): a row (#1)\n\nBREAKING CHANGE: rows are gone")).toBe("major")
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
