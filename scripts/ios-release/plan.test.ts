import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

import { afterEach } from "vitest"

import { context, describe, expect, it } from "../test"
import {
  appFolder,
  buildTools,
  changesSince,
  decide,
  jobText,
  lockedPackages,
  maxAgeDays,
  newer,
  type Newest,
} from "./plan.ts"

const root = join(import.meta.dirname, "../..")
const app = join(root, appFolder)
const manifest = JSON.parse(readFileSync(join(app, "package.json"), "utf8")) as {
  scripts: Record<string, string>
  dependencies: Record<string, string>
  devDependencies: Record<string, string>
}

// A lockfile as pnpm writes it (v9): the app, another package, and their snapshots.
const lockfile = ({
  ios = "9.1.1",
  vite = "7.3.8",
  other = "1.0.0",
}: { ios?: string; vite?: string; other?: string } = {}): string => `lockfileVersion: '9.0'

importers:

  apps/mobile:
    dependencies:
      '@capacitor/ios':
        specifier: ${ios}
        version: ${ios}(@capacitor/core@9.1.1)
    devDependencies:
      '@capacitor/cli':
        specifier: 9.1.1
        version: 9.1.1
      vite:
        specifier: ^${vite}
        version: ${vite}(yaml@2.9.1)
      typescript:
        specifier: ^7.0.2
        version: 7.0.2
      vitest:
        specifier: ^5.1.0
        version: 5.1.0

  apps/other:
    dependencies:
      left-pad:
        specifier: ^${other}
        version: ${other}

packages:

  '@capacitor/ios@${ios}':
    resolution: {integrity: sha512-x}

snapshots:

  '@capacitor/cli@9.1.1':
    dependencies:
      string-width-cjs: string-width@4.2.3

  '@capacitor/core@9.1.1': {}

  '@capacitor/ios@${ios}(@capacitor/core@9.1.1)':
    dependencies:
      '@capacitor/core': 9.1.1

  left-pad@${other}:
    dependencies:
      local-thing: link:../local-thing

  string-width@4.2.3: {}

  typescript@7.0.2: {}

  vite@${vite}(yaml@2.9.1):
    dependencies:
      yaml: 2.9.1
    optionalDependencies:
      fsevents: 2.3.3

  fsevents@2.3.3: {}

  vitest@5.1.0: {}

  yaml@2.9.1: {}
`

describe("what the iPhone app is built from", () => {
  it("is the app's dependencies and its build's tools, with all they depend on", () => {
    expect(lockedPackages(lockfile())).toEqual([
      "@capacitor/cli@9.1.1",
      "@capacitor/core@9.1.1",
      "@capacitor/ios@9.1.1(@capacitor/core@9.1.1)",
      "fsevents@2.3.3",
      "string-width@4.2.3",
      "typescript@7.0.2",
      "vite@7.3.8(yaml@2.9.1)",
      "yaml@2.9.1",
    ])
  })

  it("changes with the app's packages, and not with another package's", () => {
    expect(lockedPackages(lockfile({ ios: "9.1.2" }))).not.toEqual(lockedPackages(lockfile()))
    expect(lockedPackages(lockfile({ vite: "7.3.9" }))).not.toEqual(lockedPackages(lockfile()))
    expect(lockedPackages(lockfile({ other: "2.0.0" }))).toEqual(lockedPackages(lockfile()))
  })

  it("reads past what isn't the app's: another package's link is none of its own", () => {
    expect(lockfile()).toContain("local-thing: link:")
    expect(lockedPackages(lockfile())).not.toContain("left-pad@1.0.0")
  })

  it("fails where it can't follow the lockfile, rather than see no change", () => {
    expect(() => lockedPackages(lockfile().replace("  yaml@2.9.1: {}\n", ""))).toThrow(
      "no snapshot yaml@2.9.1",
    )
    expect(() => lockedPackages(lockfile().replace("apps/mobile:", "apps/phone:"))).toThrow(
      "no importer apps/mobile",
    )
    expect(() =>
      lockedPackages(lockfile().replace("version: 9.1.1\n", "version: link:../x\n")),
    ).toThrow("workspace package")
    expect(() => lockedPackages(lockfile().replace(/^ {6}vite:$/m, "      vote:"))).toThrow(
      "doesn't depend on vite",
    )
  })

  it("follows the repository's own lockfile to Capacitor's iOS sources and Vite, and leaves the tests' tools out", () => {
    const packages = lockedPackages(readFileSync(join(root, "pnpm-lock.yaml"), "utf8"))
    const named = (name: string) => packages.filter((each) => each.startsWith(`${name}@`))
    for (const name of [
      "@capacitor/ios",
      "@capacitor/core",
      "@capacitor/cli",
      "vite",
      "typescript",
    ])
      expect(named(name), name).toHaveLength(1)
    for (const name of ["vitest", "jsdom"]) expect(named(name), name).toEqual([])
  })

  context("as the app has it", () => {
    it("builds with Vite and the Capacitor CLI alone, which compiles its config with TypeScript", () => {
      expect(manifest.scripts.sync).toBe("vite build && cap sync")
      for (const tool of buildTools) expect(manifest.devDependencies[tool], tool).toBeDefined()
    })

    it("depends on no workspace package, whose files would be more of what it's built from", () => {
      for (const version of Object.values({
        ...manifest.dependencies,
        ...manifest.devDependencies,
      }))
        expect(version).not.toMatch(/^workspace:/)
    })

    it("imports, in its configs and its page, only its dependencies and the build's tools", () => {
      const page = (folder: string): string[] =>
        readdirSync(folder, { withFileTypes: true }).flatMap((each) => {
          const path = join(each.parentPath, each.name)
          if (each.isDirectory()) return page(path)
          return each.name.endsWith(".ts") && !/\.test\.ts$|^test\.ts$/.test(each.name)
            ? [path]
            : []
        })
      const files = [
        join(app, "vite.config.ts"),
        join(app, "capacitor.config.ts"),
        ...page(join(app, "src")),
      ]
      const allowed = new Set([...Object.keys(manifest.dependencies), ...buildTools])
      for (const file of files) {
        const text = readFileSync(file, "utf8")
        for (const [, specifier] of text.matchAll(/\bfrom\s+"([^".][^"]*)"/g)) {
          const name = specifier!.startsWith("@")
            ? specifier!.split("/").slice(0, 2).join("/")
            : specifier!.split("/")[0]!
          expect(allowed.has(name), `${file}: ${specifier}`).toBe(true)
        }
        expect(text, file).not.toMatch(/\.\.\/\.\.\//)
      }
    })
  })
})

describe("a workflow's job, as compared", () => {
  const workflow = `jobs:
  # About ios.
  ios:
    # Why.
    runs-on: macos-26
    env:
      XCODE: "26.6"

  later:
    runs-on: ubuntu-latest
`
  it("is its own lines, without comments", () => {
    expect(jobText(workflow, "ios")).toBe(
      '  ios:\n    runs-on: macos-26\n    env:\n      XCODE: "26.6"',
    )
    expect(jobText(workflow, "android")).toBeUndefined()
  })
})

// Each test makes a repository by six git processes and reads it by more, 0.1 s here; Windows CI
// spawns them far slower, past the 5 s default (Test (Windows), PR #1652).
describe("what changed since a build's tag", { timeout: 60_000 }, () => {
  const folders: string[] = []
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
  })

  const release = (xcode = "26.6", comment = "Why.") => `jobs:
  ios:
    # ${comment}
    runs-on: macos-26
    env:
      XCODE: "${xcode}"
`

  // A repository with the app, its lockfile and the release workflow, tagged v1.0.0.
  const repository = () => {
    const repo = mkdtempSync(join(tmpdir(), "novadeck-ios-plan-"))
    folders.push(repo)
    const git = (...args: string[]): string =>
      execFileSync("git", args, {
        cwd: repo,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: join(repo, ".gitconfig-none"),
        },
      })
    const write = (path: string, text: string) => {
      mkdirSync(dirname(join(repo, path)), { recursive: true })
      writeFileSync(join(repo, path), text)
    }
    const commit = (): string => {
      git("add", "-A")
      git(
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "-qm",
        "change",
        "--allow-empty",
      )
      return git("rev-parse", "HEAD").trim()
    }
    git("init", "-q")
    write("apps/mobile/index.html", "<p>shell</p>\n")
    write("apps/mobile/android/build.gradle", "android\n")
    write("pnpm-lock.yaml", lockfile())
    write(".github/workflows/release.yml", release())
    commit()
    git("tag", "v1.0.0")
    return { repo, write, commit }
  }

  it("is nothing when only the Android app, another package or a comment changed", () => {
    const { repo, write, commit } = repository()
    write("apps/mobile/android/build.gradle", "android, changed\n")
    write("pnpm-lock.yaml", lockfile({ other: "2.0.0" }))
    write(".github/workflows/release.yml", release("26.6", "Why, said otherwise."))
    write("README.md", "elsewhere\n")
    expect(changesSince(repo, "v1.0.0", commit())).toEqual([])
  })

  it("names the app's files, its packages and the iOS job that changed", () => {
    const { repo, write, commit } = repository()
    write("apps/mobile/index.html", "<p>shell, changed</p>\n")
    write("pnpm-lock.yaml", lockfile({ ios: "9.1.2" }))
    write(".github/workflows/release.yml", release("26.7"))
    expect(changesSince(repo, "v1.0.0", commit())).toEqual([
      "apps/mobile/index.html",
      "pnpm-lock.yaml: − @capacitor/ios@9.1.1(@capacitor/core@9.1.1)",
      "pnpm-lock.yaml: + @capacitor/ios@9.1.2(@capacitor/core@9.1.1)",
      ".github/workflows/release.yml: the iOS job",
    ])
  })

  it("can't tell without the tag", () => {
    const { repo, commit } = repository()
    expect(changesSince(repo, "v0.9.0", commit())).toBeUndefined()
  })
})

describe("whether a release uploads the iPhone app", () => {
  const now = new Date("2026-12-12T12:00:00Z")
  const ago = (days: number): Newest => ({
    version: "1.2.3",
    uploaded: new Date(now.getTime() - days * 24 * 60 * 60 * 1000),
  })
  const unchanged = () => []

  it("uploads when TestFlight has no build", () => {
    expect(decide("1.2.4", undefined, now, unchanged)).toMatchObject({ upload: true })
  })

  it("uploads when the newest build is past 60 days, and not on the 60th", () => {
    expect(decide("1.2.4", ago(maxAgeDays + 1), now, unchanged)).toMatchObject({ upload: true })
    expect(decide("1.2.4", ago(maxAgeDays), now, unchanged)).toMatchObject({ upload: false })
  })

  it("compares with the newest build's tag, and uploads where it changed or can't be told", () => {
    const asked: string[] = []
    const changed = (tag: string) => {
      asked.push(tag)
      return ["apps/mobile/index.html"]
    }
    const plan = decide("1.2.4", ago(3), now, changed)
    expect(asked).toEqual(["v1.2.3"])
    expect(plan).toMatchObject({ upload: true })
    expect(plan.reason).toContain("\n- apps/mobile/index.html")
    expect(decide("1.2.4", ago(3), now, () => undefined)).toMatchObject({ upload: true })
  })

  it("skips a rerun of an older release, whose version TestFlight has gone past", () => {
    const plan = decide("1.2.2", ago(maxAgeDays + 10), now, () => ["apps/mobile/index.html"])
    expect(plan).toMatchObject({ upload: false })
    expect(plan.reason).toContain("later version than 1.2.2")
    expect(newer("1.10.0", "1.9.9")).toBe(true)
    expect(newer("1.2.3", "1.2.3")).toBe(false)
    expect(newer("1.0", "1.0.1")).toBe(false)
    expect(newer("1.0 beta", "0.1.0")).toBe(false)
  })

  it("skips when nothing changed, and says until when", () => {
    const plan = decide("1.2.4", ago(3), now, unchanged)
    expect(plan.upload).toBe(false)
    expect(plan.reason).toContain("since v1.2.3")
    expect(plan.reason).toContain("2027-02-07")
  })
})
