import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { join } from "node:path"

import { plan as graphPlan } from "../../ci/plan/plan.ts"
import { runGate } from "../../e2e/plan/gate.ts"
import { context, describe, expect, it } from "../../test"
import { type Package, workspacePackages } from "../../workspace/platform.ts"
import { changeCommit } from "./main.ts"
import {
  computerSmoke,
  type Facts,
  filters,
  invocations,
  mobileOnlyPullRequest,
  plan,
  declarationDiffers,
  proofChanges,
  proofRows,
  proves,
  systemPackages,
  systemMacos,
  systemWindows,
  testedFolders,
  turboTestArgs,
  wholeMacos,
  wholeWindows,
} from "./plan.ts"

const root = join(import.meta.dirname, "..", "..", "..")

/**
 * A matrix's rows as a workflow lists them under `include:` (each `- name:` and the keys under
 * it, `true` and numbers as such), from `text`, the slice that holds them.
 */
const matrixRows = (text: string): Record<string, unknown>[] =>
  text
    .split(/\n {10}- /)
    .slice(1)
    .map((item) =>
      Object.fromEntries(
        item
          .split("\n")
          .map((line) => /^\s*([a-z]+): (.+)$/.exec(line))
          .filter((match): match is RegExpExecArray => match !== null)
          .map(([, key, value]) => [
            key,
            value === "true" ? true : /^\d+$/.test(value!) ? Number(value) : value,
          ]),
      ),
    )

/**
 * A GitHub Actions expression over `values`, as far as the workflows' limits use them:
 * `&&`, `||`, `==`, `!=`, parentheses, numbers, strings and dotted names. Values pass through
 * `&&` and `||` as Actions passes them; false, 0, '' and null are falsy.
 */
const evaluate = (source: string, values: Record<string, unknown>): unknown => {
  const tokens = source
    .match(/\s*(\|\||&&|==|!=|\(|\)|'[^']*'|\d+|[A-Za-z_][\w.-]*)/g)!
    .map((token) => token.trim())
  let at = 0
  const falsy = (value: unknown) => value === false || value === 0 || value === "" || value == null
  const primary = (): unknown => {
    const token = tokens[at++]!
    if (token === "(") {
      const value = or()
      at += 1
      return value
    }
    if (/^\d+$/.test(token)) return Number(token)
    if (token.startsWith("'")) return token.slice(1, -1)
    if (token === "true" || token === "false") return token === "true"
    return token
      .split(".")
      .reduce<unknown>(
        (value, key) => (value as Record<string, unknown> | undefined)?.[key],
        values,
      )
  }
  const equal = (): unknown => {
    const left = primary()
    if (tokens[at] !== "==" && tokens[at] !== "!=") return left
    const operator = tokens[at++]
    const right = primary()
    // As Actions: two strings compare without case; otherwise both as numbers, null as 0.
    const number = (value: unknown) =>
      value == null ? 0 : typeof value === "boolean" ? Number(value) : Number(value)
    const same =
      typeof left === "string" && typeof right === "string"
        ? left.toLowerCase() === right.toLowerCase()
        : number(left) === number(right)
    return operator === "==" ? same : !same
  }
  const and = (): unknown => {
    let value = equal()
    while (tokens[at] === "&&") {
      at += 1
      const right = equal()
      value = falsy(value) ? value : right
    }
    return value
  }
  const or = (): unknown => {
    let value = and()
    while (tokens[at] === "||") {
      at += 1
      const right = and()
      value = falsy(value) ? right : value
    }
    return value
  }
  return or()
}

// A workspace in small: what each package declares, a name and a folder.
const declared = (folder: string, platform?: unknown): Package => ({
  folder,
  manifest: {
    name: `@novadeck/${folder.split("/")[1]}`,
    ...(platform === undefined ? {} : { novadeck: { platform } }),
  },
})
const packages = [
  declared("apps/desktop", "system"),
  declared("backend/runner", "system"),
  declared("contract/protocol", "neutral"),
  declared("frontend/ui", "neutral"),
  declared("frontend/specs", "neutral"),
  declared("libraries/terminal", "system"),
  // Declares nothing, or nothing it knows: as a package added in a hurry might.
  declared("libraries/clipboard"),
  declared("libraries/fonts", "neutal"),
]
const systemFolders = systemPackages(packages).map(({ folder }) => folder)
const all = { linux: "all", windows: "all", macos: "all" } as const
// What scripts/ci/plan says a change's systems test: the repository's own tests (`//`) and the
// affected packages on Linux, the affected `system` ones on Windows and macOS.
const narrowed = (system: readonly string[]): Facts => ({
  tests: { linux: ["//", ...system, "@novadeck/ui"], windows: system, macos: system },
})

describe("Quality's systems", () => {
  context("when the pull request changes only the mobile app or its workflows", () => {
    const mobile = [
      "apps/mobile/android/App.kt",
      "apps/mobile/ios/App.swift",
      ".github/workflows/mobile-ios.yml",
    ]

    it.each([
      { files: ["apps/mobile/android/App.kt"] },
      { files: [".github/workflows/mobile.yml"] },
      { files: mobile },
    ])("runs every Windows shard and passes the gate without macOS for $files", ({ files }) => {
      const mobileOnly = mobileOnlyPullRequest("pull_request", files)
      expect(mobileOnly).toBe(true)
      for (const draft of [false, true]) {
        const planned = plan({ tests: { ...all, windows: [] }, mobileOnly, draft }, packages)
        expect(planned.windowsRows).toEqual(wholeWindows)
        expect(
          runGate("quality.yml", {
            PLAN_RESULT: "success",
            QUALITY_RESULT: "success",
            CONTRACT_RESULT: "success",
            COMPUTER_PLANNED: "false",
            COMPUTER_RESULT: "skipped",
            WINDOWS_PLANNED: String(planned.windows),
            WINDOWS_RESULT: "success",
            MACOS_PLANNED: String(planned.macos),
            MACOS_RESULT: "skipped",
            MACOS_HELD: String(planned.held),
          }).passed,
        ).toBe(true)
      }
    })

    it.each([
      "pnpm-lock.yaml",
      "package.json",
      "apps/try/src/page.ts",
      "apps/mobile-tools/App.kt",
      ".github/workflows/mobile/sub.yml",
      ".github/workflows/mobile.yaml",
      ".github/workflows/quality.yml",
    ])("keeps the usual plan when the diff also includes %s", (shared) =>
      expect(mobileOnlyPullRequest("pull_request", [...mobile, shared])).toBe(false),
    )

    it("keeps the usual plan for missing paths, empty diffs and events other than a pull request", () => {
      expect(mobileOnlyPullRequest("pull_request", undefined)).toBe(false)
      expect(mobileOnlyPullRequest("pull_request", [])).toBe(false)
      for (const event of ["push", "release", "merge_group", "schedule", "workflow_dispatch"])
        expect(mobileOnlyPullRequest(event, mobile)).toBe(false)
    })
  })

  context("when the plan can't narrow the change, or follows none", () => {
    // `all` is the plan's answer where it couldn't read a fact, the declarations among them.
    it("runs every test on Windows, in three parts, and on macOS, as before", () => {
      expect(plan({ tests: all }, packages)).toEqual({
        windows: true,
        macos: true,
        held: false,
        windowsRows: wholeWindows,
        windowsPackages: [],
        macosRows: wholeMacos,
        packages: [],
      })
    })

    it("plans that from the graph's plan for a run that isn't a change's", () => {
      for (const event of ["schedule", "workflow_dispatch", "push"]) {
        const { tests } = graphPlan(
          {
            event,
            packages: undefined,
            scopes: undefined,
            affected: undefined,
            files: undefined,
            suite: undefined,
            packaged: undefined,
          },
          ["claude"],
        )
        expect(plan({ tests }, packages)).toMatchObject({ windows: true, macos: true })
      }
    })
  })

  context("when the change affects system packages", () => {
    it("tests those alone on Windows, in one job, and on macOS", () => {
      expect(plan(narrowed(["@novadeck/runner", "@novadeck/desktop"]), packages)).toEqual({
        windows: true,
        macos: true,
        held: false,
        windowsRows: systemWindows,
        windowsPackages: ["backend/runner", "apps/desktop"],
        macosRows: systemMacos,
        packages: ["backend/runner", "apps/desktop"],
      })
    })

    it("leaves the repository's own tests to `test:system`, which runs them anyway", () => {
      expect(plan(narrowed(["//", "@novadeck/terminal"]), packages)).toMatchObject({
        windowsPackages: ["libraries/terminal"],
        packages: ["libraries/terminal"],
      })
    })

    it("runs every test where it names one that is no package", () => {
      expect(plan(narrowed(["@novadeck/terminal", "@novadeck/gone"]), packages)).toMatchObject({
        windows: true,
        macos: true,
        windowsRows: wholeWindows,
        windowsPackages: [],
        macosRows: wholeMacos,
        packages: [],
      })
    })
  })

  context("when the change affects no system package", () => {
    it.each([
      ["neutral packages", []],
      ["the repository's tests alone", ["//"]],
    ])("runs Linux alone for %s", (_name, system) => {
      expect(plan(narrowed(system), packages)).toEqual({
        windows: false,
        macos: false,
        held: false,
        // Never run: a skipped job's matrix still has to be a list of rows.
        windowsRows: wholeWindows,
        windowsPackages: [],
        macosRows: wholeMacos,
        packages: [],
      })
    })
  })

  it("names the rows the steps read, each on Windows", () => {
    for (const row of [...wholeWindows, ...systemWindows]) {
      expect(row.os).toBe("windows-latest")
      expect(row.name).toMatch(/^Test \(Windows(, [1-3]\/3)?\)$/)
    }
    expect(wholeWindows.map(({ command }) => command)).toEqual([
      "npm run test:shard1",
      "npm run test:shard2",
      "npm run test:shard3",
    ])
    expect(systemWindows).toMatchObject([{ shard: 0, command: "npm run test:system" }])
    for (const row of [...wholeMacos, ...systemMacos]) expect(row.os).toBe("macos-latest")
    expect(wholeMacos.map(({ name, shard }) => [name, shard])).toEqual([
      ["Test (macOS, 1/3)", 1],
      ["Test (macOS, 2/3)", 2],
      ["Test (macOS, 3/3)", 3],
    ])
    expect(systemMacos).toMatchObject([{ name: "Test (macOS)", shard: 0 }])
  })
})

describe("Quality on a draft", () => {
  const runner = { ...narrowed(["@novadeck/runner"]), draft: true }

  it("holds macOS back where its change needs macOS, and runs Windows", () => {
    expect(plan(runner, packages)).toMatchObject({ windows: true, macos: false, held: true })
    expect(plan({ tests: all, draft: true }, packages)).toMatchObject({
      windows: true,
      macos: false,
      held: true,
    })
  })

  it("holds nothing where its change needs no macOS", () => {
    expect(plan({ ...narrowed([]), draft: true }, packages)).toMatchObject({
      macos: false,
      held: false,
    })
  })

  it("runs macOS once the pull request is ready, and where no payload says draft", () => {
    expect(plan({ ...runner, draft: false }, packages)).toMatchObject({ macos: true, held: false })
    const { draft: _, ...unsaid } = runner
    expect(plan(unsaid, packages)).toMatchObject({ macos: true, held: false })
  })
})

describe("test:system's turbo runs", () => {
  const folders = ["libraries/terminal", "backend/runner", "apps/desktop", "harnesses/claude"]

  it("run every package one at a time on macOS", () => {
    expect(invocations(folders, "darwin")).toEqual([{ folders, concurrency: 1 }])
  })

  it.each(["win32", "linux"] as const)(
    "run as the root's `test` on %s: the rest together, then the UI's, apps' and runner one at a time",
    (platform) => {
      expect(invocations(folders, platform)).toEqual([
        { folders: ["libraries/terminal", "harnesses/claude"] },
        { folders: ["backend/runner", "apps/desktop"], concurrency: 1 },
      ])
    },
  )

  it("leave out a group with nothing in it", () => {
    expect(invocations(["libraries/terminal"], "win32")).toEqual([
      { folders: ["libraries/terminal"] },
    ])
    expect(invocations(["frontend/terminal-views"], "win32")).toEqual([
      { folders: ["frontend/terminal-views"], concurrency: 1 },
    ])
    expect(invocations([], "darwin")).toEqual([])
  })
})

describe("the packages a system's test job runs", () => {
  it("are those that declare themselves system, and those that declare nothing it can read", () => {
    expect(systemPackages(packages).map(({ folder }) => folder)).toEqual([
      "apps/desktop",
      "backend/runner",
      "libraries/terminal",
      "libraries/clipboard",
      "libraries/fonts",
    ])
  })

  it("are the plan's list, when it names one", () => {
    expect(testedFolders('["apps/desktop"]', packages)).toEqual(["apps/desktop"])
    expect(filters(["apps/desktop"])).toEqual(["--filter=./apps/desktop"])
  })

  it.each([
    ["names none", undefined],
    ["is empty", ""],
    ["is an empty list", "[]"],
    ["isn't JSON", "apps/desktop"],
    ["names a folder that is no package", '["apps/desktop", "apps/gone"]'],
  ])("are every system package when the list %s", (_name, named) => {
    expect(testedFolders(named, packages)).toEqual(systemFolders)
  })

  it("leave no neutral package of the workspace in, and every system one", () => {
    const workspace = workspacePackages(root)
    // Without pnpm's check of the install, which prints to stdout ahead of turbo's JSON when it
    // finds the workspace's state stale, as after a rebase.
    // Real pnpm and turbo: 1.7 s here, 7.7 s on a loaded macOS runner, past Vitest's default 5 s.
    const out = execFileSync(
      "pnpm",
      [
        "--config.verify-deps-before-run=false",
        "exec",
        "turbo",
        "run",
        "test",
        "--dry=json",
        ...filters(testedFolders(undefined, workspace)),
      ],
      // turbo's dry run lists every task of every package: past execFileSync's 1 MiB default
      // once the workspace passed some forty packages (spawnSync ENOBUFS).
      { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    )
    const chosen = new Set((JSON.parse(out) as { packages: string[] }).packages)
    const names = (list: readonly Package[]) => list.map(({ manifest }) => manifest.name as string)
    const system = new Set(names(systemPackages(workspace)))
    expect([...chosen].toSorted()).toEqual([...system].toSorted())
    // The ones whose real processes, PTY or Electron main #784's macOS entries name.
    for (const name of [
      "@novadeck/runner",
      "@novadeck/sandbox",
      "@novadeck/desktop",
      "@novadeck/relay",
    ])
      expect(system.has(name)).toBe(true)
  }, 30_000)
})

describe("test:system's turbo arguments", () => {
  it("stop at the first package that fails, as a test job runs them", () => {
    expect(turboTestArgs({ folders: ["backend/runner"], concurrency: 1 }, false)).toEqual([
      "turbo",
      "run",
      "test",
      "--output-logs=new-only",
      "--concurrency=1",
      "--filter=./backend/runner",
      "--",
      "--reporter=default",
      "--reporter=hanging-process",
    ])
  })

  it("run every package's tests though one fails, as a proof row runs them", () => {
    expect(turboTestArgs({ folders: ["tools/atlas"] }, true, ["--bail=1"])).toEqual([
      "turbo",
      "run",
      "test",
      "--output-logs=new-only",
      "--continue",
      "--filter=./tools/atlas",
      "--",
      "--reporter=default",
      "--reporter=hanging-process",
      "--bail=1",
    ])
  })

  it("are what test:system hands turbo, reading whether to continue from the proof rows' env", () => {
    const script = readFileSync(join(root, "scripts", "quality", "plan", "system-tests.ts"), "utf8")
    expect(script).toContain('process.env.NOVADECK_TEST_CONTINUE === "true"')
    expect(script).toContain("turboTestArgs(")
    expect(script).toContain("if (!keepGoing) break")
  })
})

describe("the proof rows", () => {
  const never = () => false
  it.each([
    ".github/workflows/quality.yml",
    "scripts/quality/plan/plan.ts",
    "scripts/ci/plan/main.ts",
    "scripts/workspace/platform.ts",
    "package.json",
    "turbo.json",
    "backend/runner/turbo.json",
    "pnpm-workspace.yaml",
  ])("run for a pull request that changes %s", (file) => {
    expect(proves(["backend/runner/src/app.ts", file], never)).toBe(true)
  })

  it.each([
    ["a package's file", ["backend/runner/src/app.ts"]],
    ["another workflow", [".github/workflows/e2e.yml"]],
    ["nothing", []],
  ])("don't run for a change to %s", (_name, files) => {
    expect(proves(files, () => true)).toBe(false)
  })

  it("run for a package's manifest only where its declaration changed", () => {
    const asked: string[] = []
    const changedHere = (manifest: string) => (asked.push(manifest), manifest.startsWith("tools/"))
    expect(proves(["frontend/ui/package.json"], changedHere)).toBe(false)
    expect(proves(["frontend/ui/package.json", "tools/atlas/package.json"], changedHere)).toBe(true)
    expect(asked).toEqual([
      "frontend/ui/package.json",
      "frontend/ui/package.json",
      "tools/atlas/package.json",
    ])
  })

  it("don't run where the changed files couldn't be read: every test runs then", () => {
    expect(proves(undefined, () => true)).toBe(false)
  })

  context("a package's declaration", () => {
    const manifest = (fields: object) =>
      JSON.stringify({ name: "@novadeck/x", version: "1.0.0", ...fields })
    it("is the same where only its dependencies or version moved", () => {
      expect(
        declarationDiffers(
          manifest({ novadeck: { platform: "system" }, dependencies: { a: "1" } }),
          manifest({
            novadeck: { platform: "system" },
            dependencies: { a: "2" },
            version: "1.1.0",
          }),
        ),
      ).toBe(false)
    })

    it.each([
      ["its platform", { novadeck: { platform: "system" } }, { novadeck: { platform: "neutral" } }],
      [
        "what it reads",
        { novadeck: { reads: ["apps"] } },
        { novadeck: { reads: ["apps", "frontend"] } },
      ],
      ["a declaration added", {}, { novadeck: { platform: "neutral" } }],
    ])("differs where %s changed", (_name, before, after) => {
      expect(declarationDiffers(manifest(before), manifest(after))).toBe(true)
    })

    it.each([
      ["a package added", undefined, "{}"],
      ["a package removed", "{}", undefined],
      ["a manifest that isn't JSON", "{}", "{"],
    ])("differs for %s, as can't be told", (_name, before, after) => {
      expect(declarationDiffers(before, after)).toBe(true)
    })
  })

  it("are a system's narrowed row over each change's packages, under a name of its own", () => {
    const lists = { runner: ["backend/runner"], relay: ["backend/relay", "backend/runner"] }
    for (const [system, row, label] of [
      ["windows", systemWindows[0], "Windows"],
      ["macos", systemMacos[0], "macOS"],
    ] as const)
      expect(proofRows(system, lists)).toEqual(
        proofChanges.map(({ key }) => ({
          ...row,
          name: `Proof (${label}, ${key})`,
          proof: key,
          // One the plan couldn't narrow tests every system package (`testedFolders`).
          packages: lists[key as keyof typeof lists] ?? [],
        })),
      )
  })

  it("change files of system packages, each another", () => {
    const system = new Set(systemPackages(workspacePackages(root)).map(({ folder }) => folder))
    for (const { change } of proofChanges)
      expect(
        [...system].some((folder) => change.startsWith(`${folder}/`)),
        change,
      ).toBe(true)
    expect(new Set(proofChanges.map(({ change }) => change)).size).toBe(proofChanges.length)
  })

  // Git alone, no turbo: what the plan job plans each proof row from. Nine git runs over the
  // whole checkout, each blocking Vitest's own timer: 0.4 s here, 0.3 to 1.6 s on a macOS runner,
  // and 5.1 s on one about three times as slow as that for a while (#1396 run 46521363898).
  it("plan each from a commit on the head that changes its file alone, moving nothing", () => {
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim()
    const before = execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" })
    const commit = changeCommit(head, proofChanges[0]!.change)
    const changed = execFileSync("git", ["diff", "--name-only", head, commit], {
      cwd: root,
      encoding: "utf8",
    })
    expect(changed.trim().split("\n")).toEqual([proofChanges[0]!.change])
    expect(execFileSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" })).toBe(
      before,
    )
  }, 20_000)
})

describe("the plan script", () => {
  // CI runs it with plain node: what it imports must load that way too.
  it("runs under plain node and plans every system for a run that isn't a pull request", () => {
    const script = join(import.meta.dirname, "main.ts")
    const env = { ...process.env, GITHUB_EVENT_NAME: "schedule", GITHUB_OUTPUT: "" }
    const printed = execFileSync(process.execPath, [script], { env, encoding: "utf8" })
    expect(JSON.parse(printed)).toMatchObject({ windows: true, macos: true })
  })
})

describe("the computer smoke tests", () => {
  it.each([
    "backend/computer-use/src/platform/x11.rs",
    "backend/computer-use/src/platform/windows.rs",
    "backend/computer-use/Cargo.lock",
    "apps/desktop/src/main/computer/control.ts",
    "apps/desktop/scripts/computer-smoke.mjs",
    "apps/desktop/scripts/computer-smoke/share.py",
  ])("runs every desktop when %s changes", (file) => {
    expect(computerSmoke(["README.md", file])).toBe(true)
  })

  it("leaves other changes alone, even in the desktop app and CI", () => {
    expect(
      computerSmoke([
        "apps/desktop/src/main/index.ts",
        "backend/computer-use/README.md",
        "apps/desktop/scripts/smoke.mjs",
        ".github/workflows/quality.yml",
        "pnpm-lock.yaml",
      ]),
    ).toBe(false)
    expect(computerSmoke([])).toBe(false)
  })

  it("runs when the diff is unavailable", () => {
    expect(computerSmoke(undefined)).toBe(true)
  })
})

describe("Quality's Test gate", () => {
  const passed = {
    PLAN_RESULT: "success",
    QUALITY_RESULT: "success",
    CONTRACT_RESULT: "success",
    COMPUTER_PLANNED: "true",
    COMPUTER_RESULT: "success",
    WINDOWS_PLANNED: "true",
    WINDOWS_RESULT: "success",
    MACOS_PLANNED: "true",
    MACOS_RESULT: "success",
    MACOS_HELD: "false",
  }
  const gate = (env: Partial<typeof passed>) => runGate("quality.yml", { ...passed, ...env })
  const draft = { MACOS_PLANNED: "false", MACOS_RESULT: "skipped", MACOS_HELD: "true" }

  it("fails on a draft whose change needs macOS, saying so in one line, with Linux green", () => {
    const { passed: ok, said } = gate(draft)
    expect(ok).toBe(false)
    expect(said).toBe("::error title=Draft::draft: macOS not run, mark ready to run it")
  })

  it("passes on a draft whose change needs no macOS", () => {
    expect(gate({ ...draft, MACOS_HELD: "false" }).passed).toBe(true)
  })

  it("names Linux's failure first on a draft", () => {
    expect(gate({ ...draft, QUALITY_RESULT: "failure" }).said).toContain("Checks and Linux tests")
  })

  it("passes when every job ran and passed", () => {
    expect(gate({}).passed).toBe(true)
  })

  it("passes when the plan left Windows and macOS out and they were skipped", () => {
    const env = { WINDOWS_PLANNED: "false", WINDOWS_RESULT: "skipped" }
    expect(gate({ ...env, MACOS_PLANNED: "false", MACOS_RESULT: "skipped" }).passed).toBe(true)
  })

  // What Actions reports in the cases that matter most.
  it("fails when Linux failed, and macOS never started", () => {
    expect(gate({ QUALITY_RESULT: "failure", MACOS_RESULT: "skipped" }).passed).toBe(false)
  })

  it("fails when a newer push cancelled the run while macOS waited for Linux", () => {
    expect(gate({ QUALITY_RESULT: "cancelled", MACOS_RESULT: "skipped" }).passed).toBe(false)
    expect(gate({ WINDOWS_RESULT: "cancelled", MACOS_RESULT: "cancelled" }).passed).toBe(false)
  })

  // Without a plan's outputs, `!= 'false'` reads both as planned: every test runs there.
  it("passes when the plan job failed and Windows and macOS ran every test and passed", () => {
    const { passed: ok, said } = gate({ PLAN_RESULT: "failure" })
    expect(ok).toBe(true)
    expect(said).toBe("::warning title=Plan::Plan: failure, so Windows and macOS ran every test")
  })

  it("fails when the plan job failed and Windows or macOS didn't run", () => {
    expect(gate({ PLAN_RESULT: "failure", MACOS_RESULT: "skipped" }).passed).toBe(false)
    expect(gate({ PLAN_RESULT: "failure", WINDOWS_RESULT: "failure" }).passed).toBe(false)
  })

  it("passes when the plan said to skip macOS and it was skipped", () => {
    expect(gate({ MACOS_PLANNED: "false", MACOS_RESULT: "skipped" }).passed).toBe(true)
  })

  it.each([
    [
      "the plan was cancelled, and the jobs with it",
      { PLAN_RESULT: "cancelled", WINDOWS_RESULT: "cancelled", MACOS_RESULT: "cancelled" },
    ],
    ["a check or a Linux test failed", { QUALITY_RESULT: "failure" }],
    ["the contract doesn't fit its window", { CONTRACT_RESULT: "failure" }],
    ["the Linux jobs were cancelled", { QUALITY_RESULT: "cancelled" }],
    ["a computer smoke test failed", { COMPUTER_RESULT: "failure" }],
    ["the computer smoke tests were planned and skipped", { COMPUTER_RESULT: "skipped" }],
    ["Windows failed", { WINDOWS_RESULT: "failure" }],
    ["macOS was cancelled", { MACOS_RESULT: "cancelled" }],
    // Planned, but skipped: Linux failed first, or a condition went wrong.
    ["macOS was planned and skipped", { MACOS_RESULT: "skipped" }],
    ["Windows was planned and skipped", { WINDOWS_RESULT: "skipped" }],
  ])("fails when %s", (_name, env) => {
    expect(gate(env).passed).toBe(false)
  })
})

describe("Quality's workflow", () => {
  const workflow = readFileSync(join(root, ".github", "workflows", "quality.yml"), "utf8")
  const job = (id: string): string => {
    const start = workflow.indexOf(`\n  ${id}:\n`)
    const end = workflow.indexOf("\n  # ", start + 1)
    return workflow.slice(start, end < 0 ? undefined : end)
  }

  it("gates the desktop input tests on the plan", () => {
    expect(job("computer")).toContain("needs.plan.outputs.computer != 'false'")
    expect(job("computer")).toContain("desktop: [GNOME, KDE, wlroots, x11, Windows]")
    expect(job("test")).toContain("COMPUTER_PLANNED: ${{ needs.plan.outputs.computer != 'false' }}")
  })

  it("starts macOS's tests only once every Linux job has passed", () => {
    expect(job("macos")).toContain("needs: [plan, quality]")
    expect(job("quality")).not.toMatch(/os: (macos|windows)-latest/)
  })

  it("runs on macOS only the packages that touch the system, by the plan's script", () => {
    expect(systemMacos).toMatchObject([{ name: "Test (macOS)", command: "npm run test:system" }])
    const scripts = (
      JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
        scripts: Record<string, string>
      }
    ).scripts
    expect(scripts["test:system"]).toContain("scripts/quality/plan/system-tests.ts")
  })

  // Known Flakes reads the tests a retry passed from these artifacts (scripts/flakes/retries.ts):
  // a test job without the step hides its flakes in a green run.
  it("uploads the tests a retry passed from every test job, under a name of its own", () => {
    const shared = job("quality").slice(job("quality").indexOf("steps: &steps"))
    expect(shared).toContain("- name: Upload Retried Tests")
    expect(shared).toContain(
      "name: retried-${{ runner.os }}${{ matrix.shard && format('-{0}', matrix.shard) || '' }}-${{ github.run_attempt }}",
    )
    for (const id of ["windows", "macos"]) expect(job(id)).toContain("    steps: *steps\n")
    // The upload skips the proof rows by `NOVADECK_TEST_CONTINUE`: a test job that set it would
    // lose its retry records without a word.
    for (const id of ["quality", "windows", "macos"])
      expect(job(id)).not.toContain("NOVADECK_TEST_CONTINUE:")
  })

  // A plan that failed, or left its outputs out, runs every test there: it skips a system only
  // where it said so.
  it("skips Windows's and macOS's tests only where the plan said to", () => {
    expect(job("windows")).toContain(
      "if: ${{ !cancelled() && needs.plan.outputs.windows != 'false' }}",
    )
    expect(job("macos")).toContain(
      "if: ${{ !cancelled() && needs.quality.result == 'success' && needs.plan.outputs.macos != 'false' }}",
    )
    expect(job("test")).toContain("WINDOWS_PLANNED: ${{ needs.plan.outputs.windows != 'false' }}")
    expect(job("test")).toContain("MACOS_PLANNED: ${{ needs.plan.outputs.macos != 'false' }}")
  })

  it("runs every test on Windows and macOS where the plan's rows are missing", () => {
    const fallback = (id: string, output: string): unknown => {
      const line = job(id)
        .split("\n")
        .find((each) => each.includes(`fromJSON(needs.plan.outputs.${output} || '`))
      return JSON.parse(line!.slice(line!.indexOf("|| '") + 4, line!.lastIndexOf("')")))
    }
    expect(fallback("windows", "windows-rows")).toEqual(wholeWindows)
    expect(fallback("macos", "macos-rows")).toEqual(wholeMacos)
  })

  it("runs again when a draft is marked ready, and reads whether it is one", () => {
    expect(workflow).toContain("types: [opened, synchronize, reopened, ready_for_review]")
    expect(job("plan")).toContain("DRAFT: ${{ github.event.pull_request.draft }}")
    expect(job("test")).toContain("MACOS_HELD: ${{ needs.plan.outputs.held }}")
  })

  // On every run, a pushed draft's included, and on a ready one that needs no macOS, whose
  // gate passes: Package starts once, from Quality's gate, never on its own.
  it("runs Package once a run's gate passes, and from nowhere else", () => {
    const pkg = readFileSync(join(root, ".github", "workflows", "package.yml"), "utf8")
    const triggers = pkg.slice(pkg.indexOf("\non:\n"), pkg.indexOf("\npermissions:"))
    expect(triggers).toContain("workflow_call:")
    expect(triggers).not.toMatch(/pull_request|push:|ready_for_review/)
    expect(workflow.match(/uses: \.\/\.github\/workflows\/package\.yml/g)).toHaveLength(1)
    expect(job("package")).toContain("needs: [test, web-build]")
    expect(job("package")).toContain("needs.test.result == 'success'")
  })

  // The page the packages carry is built once, by Web Build, which starts from the same gate:
  // Package and Server take its build, so neither starts before it, nor without it.
  it("builds the page once the gate passes, before the packages that take it", () => {
    expect(workflow.match(/uses: \.\/\.github\/workflows\/web-build\.yml/g)).toHaveLength(1)
    expect(job("web-build")).toContain("needs: test")
    expect(job("web-build")).toContain("needs.test.result == 'success'")
    expect(job("web-build")).toContain("github.event.pull_request.draft == false")
    for (const taker of ["package", "server"]) {
      expect(job(taker)).toContain("needs: [test, web-build]")
      expect(job(taker)).toContain("needs.web-build.result == 'success'")
    }
  })

  it("passes a ready pull request's gate when its change needs no macOS", () => {
    const env = {
      PLAN_RESULT: "success",
      QUALITY_RESULT: "success",
      CONTRACT_RESULT: "success",
      COMPUTER_PLANNED: "false",
      COMPUTER_RESULT: "skipped",
      WINDOWS_PLANNED: "false",
      WINDOWS_RESULT: "skipped",
      MACOS_PLANNED: "false",
      MACOS_RESULT: "skipped",
      MACOS_HELD: "false",
    }
    expect(runGate("quality.yml", env).passed).toBe(true)
  })

  it("has the gate wait on every test job, and the contract's check", () => {
    expect(job("test")).toContain("needs: [plan, quality, computer, windows, macos, contract]")
  })

  // The tags the check compares with are only in the whole history; the base, as the next
  // release ships it, is compared too.
  it("checks the contract against the newest release and the base with the whole history", () => {
    expect(job("contract")).toContain("fetch-depth: 0")
    expect(job("contract")).toContain('base="$(git merge-base HEAD "$BASE_SHA")"')
    expect(job("contract")).toContain('node scripts/compatibility/main.ts --peer "$base"')
  })

  it("takes Windows's and macOS's rows and packages from the plan", () => {
    expect(job("windows")).toContain("include: ${{ fromJSON(needs.plan.outputs.windows-rows || '")
    expect(job("macos")).toContain("include: ${{ fromJSON(needs.plan.outputs.macos-rows || '")
    expect(job("windows")).toContain(
      "NOVADECK_TEST_PACKAGES: ${{ needs.plan.outputs.windows-packages }}",
    )
    expect(job("macos")).toContain("NOVADECK_TEST_PACKAGES: ${{ needs.plan.outputs.packages }}")
    for (const output of ["windows-rows", "windows-packages", "macos-rows", "packages"])
      expect(job("plan")).toContain(`${output}: \${{ steps.plan.outputs.${output} }}`)
  })

  it("runs the proof rows where the plan says, every package's tests, macOS after Linux", () => {
    expect(job("proof-windows")).toContain("needs: plan\n")
    expect(job("proof-windows")).toContain(
      "if: ${{ !cancelled() && needs.plan.outputs.proof == 'true' }}",
    )
    expect(job("proof-macos")).toContain("needs: [plan, quality]")
    expect(job("proof-macos")).toContain(
      "if: ${{ !cancelled() && needs.quality.result == 'success' && needs.plan.outputs.proof-macos == 'true' }}",
    )
    for (const [id, output] of [
      ["proof-windows", "proof-windows-rows"],
      ["proof-macos", "proof-macos-rows"],
    ] as const) {
      expect(job(id)).toContain(`include: \${{ fromJSON(needs.plan.outputs.${output}) }}`)
      expect(job(id)).toContain("NOVADECK_TEST_PACKAGES: ${{ toJSON(matrix.packages) }}")
      expect(job(id)).toContain('NOVADECK_TEST_CONTINUE: "true"')
      expect(job(id)).toContain("    steps: *steps\n")
    }
    for (const output of ["proof", "proof-macos", "proof-windows-rows", "proof-macos-rows"])
      expect(job("plan")).toContain(`${output}: \${{ steps.plan.outputs.${output} }}`)
  })

  // Not required: they find out, and the gate judges the change's own tests.
  it("leaves the proof rows out of the gate, and their artifacts out of Known Flakes'", () => {
    expect(job("test")).not.toContain("proof")
    const shared = job("quality").slice(job("quality").indexOf("steps: &steps"))
    expect(shared).toContain(
      "if: ${{ !cancelled() && hashFiles('test-results/retried/**') != '' && env.NOVADECK_TEST_CONTINUE != 'true' }}",
    )
    expect(shared).toContain(
      "if: failure() && matrix.browser && env.NOVADECK_TEST_CONTINUE != 'true'",
    )
  })

  // Known Flakes names a whole-suite macOS run that runs out of time (scripts/flakes/register.json,
  // `test-macos-job-timeout`) by the step's own line: it must still match at the limit set here.
  it("leaves the macOS timeout's register entry matching at the whole suite's limit", () => {
    const minutes = /matrix\.command == 'npm run test:macos2' && (\d+) \|\| /.exec(
      job("quality"),
    )![1]
    const { flakes } = JSON.parse(
      readFileSync(join(root, "scripts", "flakes", "register.json"), "utf8"),
    ) as { flakes: { id: string; jobs: string[]; signature: string }[] }
    const entry = flakes.find(({ id }) => id === "test-macos-job-timeout")!
    expect(
      new RegExp(entry.signature).test(
        `##[error]The action 'Run Test (macOS)' has timed out after ${minutes} minutes.`,
      ),
    ).toBe(true)
    // Both of the whole suite's parts, and the system packages' row, are its jobs.
    for (const name of [
      "Test (macOS)",
      "Test (macOS, 1/3)",
      "Test (macOS, 2/3)",
      "Test (macOS, 3/3)",
    ]) {
      expect(
        entry.jobs.some((pattern) => new RegExp(pattern).test(name)),
        name,
      ).toBe(true)
      expect(
        new RegExp(entry.signature).test(
          `##[error]The action 'Run ${name}' has timed out after 40 minutes`,
        ),
        name,
      ).toBe(true)
    }
  })

  it("gives each row's tests their time: macOS's whole suite 40 and 55, its system packages 30", () => {
    expect(job("quality")).toContain(
      "runner.os == 'macOS' && (matrix.command == 'npm run test:macos2' && 55 || matrix.command == 'npm run test:macos3' && 55 || matrix.command == 'npm run test:macos1' && 40 || 30) ||",
    )
    expect(job("macos")).toContain(
      "timeout-minutes: ${{ matrix.command == 'npm run test:macos2' && 65 || matrix.command == 'npm run test:macos3' && 65 || matrix.command == 'npm run test:macos1' && 50 || 40 }}",
    )
    expect(job("proof-macos")).toContain("timeout-minutes: 40")
    expect(wholeMacos).toMatchObject([
      { name: "Test (macOS, 1/3)", command: "npm run test:macos1" },
      { name: "Test (macOS, 2/3)", command: "npm run test:macos2" },
      { name: "Test (macOS, 3/3)", command: "npm run test:macos3" },
    ])
  })

  // The specs' job runs them with one worker, which no other row or system does: Linux's
  // shards keep their parallelism. A failed first part must not cancel the specs' job.
  it("runs the specs in halves on one worker, and every other test in the first", () => {
    const scripts = (
      JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
        scripts: Record<string, string>
      }
    ).scripts
    // The specs in two halves of Vitest's shards, each on one worker.
    for (const [name, shard] of [
      ["test:macos2", "1/2"],
      ["test:macos3", "2/2"],
    ] as const) {
      expect(scripts[name], name).toContain("--filter=@novadeck/specs")
      expect(scripts[name], name).toContain("--maxWorkers=1")
      expect(scripts[name], name).toContain(`--shard=${shard}`)
    }
    // The first part is `test` but for the specs, so a filter `test` gains reaches macOS too.
    expect(scripts["test:macos1"]).toBe(
      scripts.test!.replace(" --concurrency=1 ", " --filter=!@novadeck/specs --concurrency=1 "),
    )
    for (const name of ["test", "test:macos1", "test:shard1", "test:shard2"])
      expect(scripts[name], name).not.toContain("--maxWorkers")
    expect(job("macos")).toContain("fail-fast: false")
  })

  // A job cancelled mid-tests uploads no failure or retried record, and its gate reads
  // "planned true, cancelled": every Quality job's limit leaves its setup ten minutes (a
  // toolchain retry and a cold relay build) before its tests' own limit, for every row it runs,
  // read from the workflow's own expressions, so a later edit can't close the gap.
  it("gives every Quality job ten minutes more than its tests, for every row it runs", () => {
    const limit = (text: string, at: number) =>
      /timeout-minutes: (?:\$\{\{ (.+) \}\}|(\d+))\n/.exec(text.slice(at))!
    const expression = (found: RegExpExecArray) => found[1] ?? found[2]!
    const shared = job("quality")
    const tests = expression(limit(shared, shared.indexOf("- name: Run ${{ matrix.name }}")))
    const ofJob = (id: string) => expression(limit(job(id), 0))
    // Quality's own rows, as its matrix lists them.
    const listed = matrixRows(
      shared.slice(shared.indexOf("include:"), shared.indexOf("steps: &steps")),
    )
    expect(listed.length).toBeGreaterThan(5)
    const rows: [string, Record<string, unknown>][] = [
      ...listed.map((row): [string, Record<string, unknown>] => ["quality", row]),
      ...[...wholeWindows, ...systemWindows].map((row): [string, Record<string, unknown>] => [
        "windows",
        row,
      ]),
      ...[...wholeMacos, ...systemMacos].map((row): [string, Record<string, unknown>] => [
        "macos",
        row,
      ]),
      ...proofRows("windows", {}).map((row): [string, Record<string, unknown>] => [
        "proof-windows",
        row,
      ]),
      ...proofRows("macos", {}).map((row): [string, Record<string, unknown>] => [
        "proof-macos",
        row,
      ]),
    ]
    for (const [id, row] of rows) {
      const os = String(row.os ?? "ubuntu-latest")
      const runner = {
        os: os.startsWith("windows") ? "Windows" : os.startsWith("macos") ? "macOS" : "Linux",
      }
      const step = Number(evaluate(tests, { runner, matrix: row }))
      const whole = Number(evaluate(ofJob(id), { runner, matrix: row }))
      if (runner.os === "Windows") expect(step, String(row.name)).toBe(27)
      expect(step, `${id} ${String(row.name)}`).toBeGreaterThan(0)
      expect(whole, `${id} ${String(row.name)}`).toBeGreaterThanOrEqual(step + 10)
    }
  })

  // Nightly Quality keeps Quality's names and commands, and the same rule, read from its own
  // expressions so the two workflows can't drift apart.
  it("gives every Nightly Quality row ten minutes more than its tests", () => {
    const nightly = readFileSync(join(root, ".github", "workflows", "quality-nightly.yml"), "utf8")
    const expression = (pattern: RegExp) => pattern.exec(nightly)![1]!
    const whole = expression(/\n {4}timeout-minutes: \$\{\{ (matrix\.timeout .+) \}\}\n/)
    const tests = expression(/\n {8}timeout-minutes: \$\{\{ (matrix\.step .+) \}\}\n/)
    const rows = matrixRows(
      nightly.slice(nightly.indexOf("include:"), nightly.indexOf("\n    steps:")),
    )
    expect(rows.map(({ name }) => name)).toEqual(
      expect.arrayContaining([
        "Test (macOS, 1/3)",
        "Test (macOS, 2/3)",
        "Test (macOS, 3/3)",
        "Test (Windows, 1/3)",
      ]),
    )
    // The whole suite's two macOS parts, as Quality's rows run them.
    expect(
      rows.filter(({ os }) => os === "macos-latest").map(({ name, command }) => [name, command]),
    ).toEqual(wholeMacos.map(({ name, command }) => [name, command]))
    for (const row of rows) {
      const os = String(row.os ?? "ubuntu-latest")
      const runner = {
        os: os.startsWith("windows") ? "Windows" : os.startsWith("macos") ? "macOS" : "Linux",
      }
      const step = Number(evaluate(tests, { runner, matrix: row }))
      expect(step, String(row.name)).toBeGreaterThan(0)
      expect(
        Number(evaluate(whole, { runner, matrix: row })),
        String(row.name),
      ).toBeGreaterThanOrEqual(step + 10)
    }
  })

  // A limit Quality raises for a row (#1386 gave Windows's browser parts 27 minutes) holds on the
  // night too: the nightly's 22 cut Test (Windows, 2/3) on 12-03 with no test failing.
  it("gives every Nightly Quality row at least the time Quality gives its tests", () => {
    const nightly = readFileSync(join(root, ".github", "workflows", "quality-nightly.yml"), "utf8")
    const nightlyTests = /\n {8}timeout-minutes: \$\{\{ (matrix\.step .+) \}\}\n/.exec(nightly)![1]!
    const shared = job("quality")
    const at = shared.indexOf("- name: Run ${{ matrix.name }}")
    const tests = /timeout-minutes: \$\{\{ (.+) \}\}\n/.exec(shared.slice(at))![1]!
    const quality = [
      ...matrixRows(shared.slice(shared.indexOf("include:"), shared.indexOf("steps: &steps"))),
      ...wholeWindows,
      ...wholeMacos,
    ]
    const rows = matrixRows(
      nightly.slice(nightly.indexOf("include:"), nightly.indexOf("\n    steps:")),
    )
    const runnerOf = (row: Record<string, unknown>) => {
      const os = String(row.os ?? "ubuntu-latest")
      return {
        os: os.startsWith("windows") ? "Windows" : os.startsWith("macos") ? "macOS" : "Linux",
      }
    }
    // Every nightly row is one of Quality's, by name, so none escapes the comparison.
    expect(rows.map(({ name }) => name).toSorted()).toEqual(
      quality.map(({ name }) => name).toSorted(),
    )
    for (const row of rows) {
      const theirs = quality.find(({ name }) => name === row.name)!
      const ours = Number(evaluate(nightlyTests, { runner: runnerOf(row), matrix: row }))
      const limit = Number(
        evaluate(tests, { runner: runnerOf(theirs), matrix: theirs as Record<string, unknown> }),
      )
      expect(ours, String(row.name)).toBeGreaterThanOrEqual(limit)
    }
  })
})

// The runner's tests run on the Node the desktop app runs the runner on (backend/runner/node.json,
// which apps/desktop's tests hold to Electron's), and every other row on the repository's: a row
// takes `node: runner` exactly where its command runs @novadeck/runner's tests, in Quality, the
// fallback rows quality.yml writes out, and Nightly Quality.
describe("the runner's Node in Quality", () => {
  const read = (name: string) =>
    readFileSync(join(root, ".github", "workflows", `${name}.yml`), "utf8")
  const scripts = (
    JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      scripts: Record<string, string>
    }
  ).scripts
  const runsRunner = (command: string): boolean => {
    if (command === "npm run test:system") return true
    const script = /^npm run (\S+)$/.exec(command)?.[1]
    return script !== undefined && /--filter=@novadeck\/runner(\s|$)/.test(scripts[script] ?? "")
  }
  const expectRunnerNode = (rows: readonly Record<string, unknown>[]) => {
    for (const row of rows.filter(({ command }) => String(command).startsWith("npm run test:")))
      expect(row.node, String(row.name)).toBe(
        runsRunner(String(row.command)) ? "runner" : undefined,
      )
  }

  it("runs the rows that test the runner on its Node, and no other", () => {
    expect(runsRunner("npm run test:shard3")).toBe(true)
    expect(runsRunner("npm run test:shard1")).toBe(true)
    expect(runsRunner("npm run test:shard2")).toBe(true)
    expect(runsRunner("npm run test:macos2")).toBe(false)
    expectRunnerNode([...wholeWindows, ...systemWindows, ...wholeMacos, ...systemMacos])
    expectRunnerNode(proofRows("windows", {}))
    expectRunnerNode(proofRows("macos", {}))
    const quality = read("quality")
    expectRunnerNode(
      matrixRows(quality.slice(quality.indexOf("include:"), quality.indexOf("steps: &steps"))),
    )
    const nightly = read("quality-nightly")
    expectRunnerNode(
      matrixRows(nightly.slice(nightly.indexOf("include:"), nightly.indexOf("\n    steps:"))),
    )
  })

  it("falls back to the plan's own rows where the plan gave none", () => {
    const fallback = (output: string) =>
      JSON.parse(
        new RegExp(`fromJSON\\(needs\\.plan\\.outputs\\.${output} \\|\\| '(.+?)'\\)`).exec(
          read("quality"),
        )![1]!,
      ) as unknown
    expect(fallback("windows-rows")).toEqual(wholeWindows)
    expect(fallback("macos-rows")).toEqual(wholeMacos)
  })

  it("passes the row's Node to the setup in both workflows", () => {
    for (const name of ["quality", "quality-nightly"])
      expect(read(name), name).toContain("node: ${{ matrix.node || 'tools' }}")
  })
})

// Inert until main requires a merge queue (architecture/ci-plan/merge-queue.md): every required
// check must report on a group, and nothing may assume a pull request there.
describe("the workflows on a merge queue's group", () => {
  const read = (name: string) =>
    readFileSync(join(root, ".github", "workflows", `${name}.yml`), "utf8")
  const triggers = (text: string) =>
    text.slice(text.indexOf("\non:\n"), text.indexOf("\npermissions:"))

  it.each(["quality", "e2e", "pr", "benchmark"])("runs %s", (name) => {
    expect(triggers(read(name))).toMatch(/\n {2}merge_group:\n/)
  })

  // An empty pull request number would put every group in one concurrency group, each
  // cancelling the one ahead of it.
  it.each(["quality", "e2e", "pr", "benchmark"])(
    "keys %s's concurrency by more than a pull request",
    (name) => {
      expect(read(name)).toMatch(
        /group: \$\{\{ github\.workflow \}\}-\$\{\{ github\.event\.pull_request\.number \|\| github\.(ref|run_id|sha) \}\}/,
      )
    },
  )

  it.each(["quality", "e2e"])("plans %s from the group's base and head", (name) => {
    expect(read(name)).toContain(
      "BASE_SHA: ${{ github.event.pull_request.base.sha || github.event.merge_group.base_sha }}",
    )
    expect(read(name)).toContain(
      "HEAD_SHA: ${{ github.event.pull_request.head.sha || github.event.merge_group.head_sha }}",
    )
  })

  // `null == false` holds in Actions' expressions, so the draft test alone packages a group.
  it("never packages a group", () => {
    expect(read("quality")).toContain(
      "github.event_name == 'pull_request' && github.event.pull_request.draft == false",
    )
  })

  it("has Verify read the group's pull request from its branch", () => {
    expect(read("pr")).toContain("MERGE_GROUP_HEAD_REF: ${{ github.event.merge_group.head_ref }}")
  })
})
