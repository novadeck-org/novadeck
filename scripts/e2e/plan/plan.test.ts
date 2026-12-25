import { execFileSync } from "node:child_process"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { context, describe, expect, it } from "../../test"
import { runGate } from "./gate.ts"
import { sharding as recorded } from "./main.ts"
import {
  allSystemsFolders,
  browserOnlyFiles,
  type Facts,
  type Setup,
  core,
  coreName,
  followsChange,
  jobLimits,
  jobOverhead,
  parseAffected,
  parseHarnesses,
  plan,
  quirks,
  select,
  selectSystems,
  setups,
  shardShare,
  shardsOf,
  slowest,
  sharedFolders,
  split,
  systems,
} from "./plan.ts"

const ids = ["claude", "codex", "opencode", "agy"]
// The suite as it is, and the times recorded of it (durations.json).
const sharding = recorded()
// What `turbo ls --filter @novadeck/runner...` names: the runner and what it builds on.
const runner = [
  "@novadeck/runner",
  "@novadeck/harness-core",
  "@novadeck/harness-claude",
  "@novadeck/harness-codex",
  "@novadeck/harness-opencode",
  "@novadeck/harness-agy",
  "@novadeck/harness-nova",
  "@novadeck/protocol",
  "@novadeck/relay",
  "@novadeck/terminal",
  "@novadeck/emulator",
  "@novadeck/wire",
  "@novadeck/sandbox",
  "@novadeck/whisper",
  "@novadeck/murmur",
  "@novadeck/ggml-build",
]
const pullRequest = (affected: readonly string[], files: readonly string[] = []): Facts => ({
  event: "pull_request",
  affected,
  runner,
  files,
})
const nightly: Facts = {
  event: "schedule",
  affected: undefined,
  runner: undefined,
  files: undefined,
}

describe("E2E selection", () => {
  context("when nobody is waiting on a change", () => {
    it("runs everything on the nightly schedule", () => {
      expect(select({ ...nightly, affected: [], runner, files: [] }, ids)).toEqual(ids)
    })

    it("runs everything on a manual dispatch", () => {
      expect(select({ ...nightly, event: "workflow_dispatch" }, ids)).toEqual(ids)
    })
  })

  context("when a pull request changes adapters", () => {
    it("runs the harness of one adapter", () => {
      expect(select(pullRequest(["@novadeck/harness-codex"]), ids)).toEqual(["codex"])
    })

    it("runs only that harness when the runner is affected through its dependency", () => {
      const affected = ["@novadeck/harness-codex", "@novadeck/runner", "@novadeck/desktop"]
      expect(select(pullRequest(affected, ["harnesses/codex/src/index.ts"]), ids)).toEqual([
        "codex",
      ])
    })

    it("runs pi's rows for a change to Nova, which is agent pi on pi's adapter", () => {
      const affected = ["@novadeck/harness-nova", "@novadeck/runner", "@novadeck/desktop"]
      const all = [...ids, "pi"]
      expect(select(pullRequest(affected, ["harnesses/nova/src/pin.ts"]), all)).toEqual(["pi"])
    })

    it("runs each harness of two adapters, in the order of the pins", () => {
      expect(
        select(pullRequest(["@novadeck/harness-agy", "@novadeck/harness-claude"]), ids),
      ).toEqual(["claude", "agy"])
    })

    it("runs everything for an adapter no pin names yet, as for any package no rule names", () => {
      const facts = pullRequest(["@novadeck/harness-other"])
      expect(select({ ...facts, runner: [...runner, "@novadeck/harness-other"] }, ids)).toEqual(ids)
    })
  })

  context("when a pull request changes what every harness shares", () => {
    it.each([
      "@novadeck/harness-core",
      "@novadeck/protocol",
      "@novadeck/relay",
      "@novadeck/whisper",
      "@novadeck/murmur",
      "@novadeck/ggml-build",
    ])("runs everything for %s", (name) => {
      expect(select(pullRequest([name]), ids)).toEqual(ids)
    })

    it.each([
      "backend/runner/src/e2e/harnesses.json",
      "backend/runner/src/e2e/fixture.ts",
      "backend/runner/src/harnesses/service.ts",
    ])("runs everything for the runner's %s", (file) => {
      const affected = ["@novadeck/runner", "@novadeck/desktop"]
      expect(select(pullRequest(affected, [file]), ids)).toEqual(ids)
    })

    it("runs everything for the runner beside one adapter", () => {
      const affected = ["@novadeck/harness-codex", "@novadeck/runner"]
      const files = ["harnesses/codex/src/index.ts", "backend/runner/src/index.ts"]
      expect(select(pullRequest(affected, files), ids)).toEqual(ids)
    })

    it.each([
      ".github/workflows/e2e.yml",
      ".github/actions/e2e-harness-cache/save/action.yml",
      "scripts/e2e/plan/plan.ts",
      "scripts/e2e/install/main.ts",
      "libraries/terminal/patches/node-pty@1.2.0-beta.14.patch",
      "package.json",
      "pnpm-lock.yaml",
      "pnpm-workspace.yaml",
      "turbo.json",
    ])("runs everything for %s", (file) => {
      expect(select(pullRequest([], ["README.md", file]), ids)).toEqual(ids)
    })

    it("runs xterm's browser patch as a change to the emulator, on Linux alone", () => {
      const patch = "libraries/emulator/patches/@xterm__xterm@6.0.0.patch"
      const affected = ["@novadeck/emulator", "@novadeck/runner", "@novadeck/ui"]
      expect(select(pullRequest(affected, [patch, "pnpm-lock.yaml"]), ids)).toEqual(ids)
      expect(selectSystems(pullRequest(affected, [patch, "pnpm-lock.yaml"]))).toEqual([
        systems.linux,
      ])
    })
  })

  context("when a pull request changes a package no rule names", () => {
    it("runs everything when the runner builds on it", () => {
      const facts = pullRequest(["@novadeck/new-engine", "@novadeck/runner"])
      const files = ["engines/new-engine/index.ts"]
      expect(select({ ...facts, files, runner: [...runner, "@novadeck/new-engine"] }, ids)).toEqual(
        ids,
      )
    })

    it("runs nothing when the runner doesn't build on it, as for the viewers", () => {
      const affected = ["@novadeck/viewers", "@novadeck/ui", "@novadeck/desktop"]
      expect(select(pullRequest(affected, ["libraries/viewers/src/index.ts"]), ids)).toEqual([])
    })
  })

  context("when a pull request changes nothing the suite runs on", () => {
    it("runs nothing for documentation alone", () => {
      expect(select(pullRequest([], ["dev-docs/e2e-testing.md", "README.md"]), ids)).toEqual([])
    })

    it("runs nothing for the UI alone", () => {
      expect(select(pullRequest(["@novadeck/ui"], ["frontend/ui/src/app.tsx"]), ids)).toEqual([])
    })

    it("runs nothing for the host and the UI it bundles", () => {
      const affected = ["@novadeck/ui", "@novadeck/desktop"]
      expect(select(pullRequest(affected, ["apps/desktop/src/main/index.ts"]), ids)).toEqual([])
    })

    it("runs nothing for other scripts or workflows", () => {
      expect(
        select(pullRequest([], ["scripts/dev-web/main.ts", ".github/workflows/quality.yml"]), ids),
      ).toEqual([])
    })
  })

  context("when a pull request changes a library the runner imports", () => {
    it.each([
      ["@novadeck/terminal", "libraries/terminal/src/pty/index.ts"],
      ["@novadeck/wire", "libraries/wire/src/index.ts"],
      ["@novadeck/sandbox", "libraries/sandbox/src/sandbox.ts"],
    ])("runs everything for %s", (name, file) => {
      expect(select(pullRequest([name, "@novadeck/runner"], [file]), ids)).toEqual(ids)
    })
  })

  context("when the facts are missing", () => {
    it("runs everything without turbo's answer", () => {
      expect(select({ ...pullRequest([], ["README.md"]), affected: undefined }, ids)).toEqual(ids)
    })

    it("runs everything without the runner's packages", () => {
      expect(select({ ...pullRequest([], ["README.md"]), runner: undefined }, ids)).toEqual(ids)
    })

    it("runs everything without git's answer", () => {
      expect(select({ ...pullRequest([]), files: undefined }, ids)).toEqual(ids)
    })
  })
})

describe("E2E systems", () => {
  const all = [systems.linux, systems.windows, systems.macos]
  const linux = [systems.linux]

  it("runs all three on the nightly schedule and a manual dispatch", () => {
    expect(selectSystems(nightly)).toEqual(all)
    expect(selectSystems({ ...nightly, event: "workflow_dispatch" })).toEqual(all)
  })

  it("runs all three without git's answer", () => {
    expect(selectSystems({ ...pullRequest([]), files: undefined })).toEqual(all)
  })

  it.each([
    "backend/runner/src/terminals/manager.ts",
    "libraries/terminal/src/pty/index.ts",
    "libraries/wire/src/index.ts",
    "libraries/emulator/src/headless.ts",
    "libraries/emulator/src/width.ts",
    "libraries/emulator/src/screen.ts",
    "libraries/emulator/package.json",
    "libraries/emulator/patches/@xterm__addon-unicode-graphemes@0.4.0.patch",
    "harnesses/claude/src/index.ts",
    "harnesses/core/src/index.ts",
    "backend/relay/src/main.rs",
    "scripts/e2e/plan/plan.ts",
    ".github/workflows/e2e.yml",
    ".github/actions/e2e-harness-cache/save/action.yml",
    "libraries/sandbox/src/reap.ts",
    "libraries/sandbox/src/reap/lister.cs",
    "libraries/terminal/patches/node-pty@1.2.0-beta.14.patch",
  ])("runs all three for %s", (file) => {
    expect(selectSystems(pullRequest([], ["README.md", file]))).toEqual(all)
  })

  it.each([
    "contract/protocol/src/harnesses.ts",
    "engines/whisper/index.js",
    "pnpm-lock.yaml",
    "package.json",
    "pnpm-workspace.yaml",
    "turbo.json",
    "frontend/ui/src/app.tsx",
    "libraries/viewers/src/index.ts",
    "libraries/emulator/patches/@xterm__xterm@6.0.0.patch",
    "libraries/emulator/src/browser.ts",
    "libraries/emulator/src/browser.css",
    "libraries/emulator/src/view.ts",
    "libraries/emulator/src/renderer.test.ts",
  ])("runs Linux alone for %s", (file) => {
    expect(selectSystems(pullRequest([], [file]))).toEqual(linux)
  })

  it("runs all three when one file of several needs them", () => {
    expect(
      selectSystems(pullRequest([], ["pnpm-lock.yaml", "libraries/wire/src/index.ts"])),
    ).toEqual(all)
  })
})

// The jobs a plan starts: the `e2e` job's rows on each system, and the `quirks` job's on
// Windows.
// The jobs a plan starts: the `e2e` rows (a harness each, and Mixed, not counting halves) on
// Linux and Windows, macOS's rows, and the `quirks` job's on Windows.
const count = (planned: ReturnType<typeof plan>) => {
  if (!planned.run) return { jobs: 0, macos: 0 }
  const windows = planned.os.includes(systems.windows) ? planned.quirks.length : 0
  const macos = planned.os.includes(systems.macos) ? planned.jobs.macos.length : 0
  const others = planned.os.filter((os) => os !== systems.macos).length
  return { jobs: others * planned.e2e.length + macos + windows, macos }
}

describe("E2E jobs by change", () => {
  const planFor = (affected: readonly string[], files: readonly string[]) =>
    count(plan(pullRequest(affected, files), ids, sharding))

  // Each row's jobs and macOS jobs: the `e2e` rows (a harness each, and Mixed) on each
  // system the plan chose, and a quirks row per harness when it chose Windows.
  it.each([
    ["the UI alone", ["@novadeck/ui", "@novadeck/desktop"], ["frontend/ui/src/app.tsx"], 0, 0],
    [
      "the viewers alone",
      ["@novadeck/viewers", "@novadeck/ui", "@novadeck/desktop"],
      ["libraries/viewers/src/index.ts"],
      0,
      0,
    ],
    [
      "libraries/wire",
      ["@novadeck/wire", "@novadeck/protocol", "@novadeck/runner"],
      ["libraries/wire/src/index.ts"],
      15,
      1,
    ],
    [
      "libraries/terminal",
      ["@novadeck/terminal", "@novadeck/runner"],
      ["libraries/terminal/src/index.ts"],
      15,
      1,
    ],
    ["the runner alone", ["@novadeck/runner"], ["backend/runner/src/index.ts"], 15, 1],
    ["the lockfile alone", [], ["pnpm-lock.yaml"], 5, 0],
    [
      "harnesses/claude",
      ["@novadeck/harness-claude", "@novadeck/runner"],
      ["harnesses/claude/src/index.ts"],
      6,
      1,
    ],
    ["documentation alone", [], ["dev-docs/e2e-testing.md"], 0, 0],
  ])("starts the jobs of %s", (_name, affected, files, jobs, macos) => {
    expect(planFor(affected, files)).toEqual({ jobs, macos })
  })

  // Step 2 moves the pty (T2) and the host (T4) into libraries/terminal and edits the
  // runner's terminals/manager.ts: both must run every row on every system.
  it("runs all three systems for a change to the pty and the runner's terminal manager", () => {
    const affected = ["@novadeck/terminal", "@novadeck/runner", "@novadeck/desktop"]
    const files = [
      "libraries/terminal/src/pty/index.ts",
      "libraries/terminal/package.json",
      "backend/runner/src/terminals/manager.ts",
    ]
    const planned = plan(pullRequest(affected, files), ids, sharding)
    expect(planned.run).toBe(true)
    expect(planned.os).toEqual([systems.linux, systems.windows, systems.macos])
    expect(planned.e2e).toHaveLength(ids.length + 1)
    expect(planned.quirks).toHaveLength(ids.length)
  })
})

describe("E2E turbo output", () => {
  it("reads the package names", () => {
    const output = JSON.stringify({
      packages: { count: 2, items: [{ name: "a", path: "x" }, { name: "b" }] },
    })
    expect(parseAffected(output)).toEqual(["a", "b"])
  })

  it("reads an empty list", () => {
    expect(parseAffected('{"packages":{"count":0,"items":[]}}')).toEqual([])
  })

  it.each([
    "",
    "not json",
    "{}",
    '{"packages":{"items":"a"}}',
    '{"packages":{"items":[{"path":"x"}]}}',
    "null",
  ])("rejects %j", (output) => {
    expect(parseAffected(output)).toBeUndefined()
  })

  it("sends a plan running everything when the output is bad", () => {
    const facts: Facts = { ...pullRequest([]), affected: parseAffected("oops") }
    expect(plan(facts, ids, sharding).e2e).toHaveLength(ids.length + 1)
  })
})

describe("E2E rows", () => {
  it("names each selected harness, then Mixed over every harness", () => {
    expect(setups(["codex"], ids)).toEqual([
      { agents: "codex", name: "Codex" },
      { agents: "claude,codex,opencode,agy", name: "Mixed", files: "mixed.e2e.ts" },
    ])
  })

  it("names every system, for skipped jobs, when nothing is selected", () => {
    expect(plan(pullRequest([], ["README.md"]), ids, sharding).os).toEqual([
      systems.linux,
      systems.windows,
      systems.macos,
    ])
  })

  it("names every row, for skipped jobs, when nothing is selected", () => {
    const planned = plan(pullRequest([], ["README.md"]), ids, sharding)
    expect(planned.run).toBe(false)
    const everything = plan({ ...nightly, affected: [], runner, files: [] }, ids, sharding)
    expect(planned.e2e).toEqual(everything.e2e)
    expect(planned.quirks).toEqual(everything.quirks)
  })

  it("names a harness no one gave a name by its id", () => {
    expect(setups(["new"], ["new"])[0]).toEqual({ agents: "new", name: "new" })
  })

  it("gives the quirks job a row per selected harness and no Mixed", () => {
    expect(quirks(["claude", "agy"])).toEqual([
      {
        agents: "claude",
        name: "Claude Code",
        files:
          "messaging.e2e.ts requests.e2e.ts lifecycle.e2e.ts images.e2e.ts priority.e2e.ts accounts.e2e.ts windows-quirks.e2e.ts windows-autorun.e2e.ts",
      },
      {
        agents: "agy",
        name: "Antigravity",
        files:
          "messaging.e2e.ts requests.e2e.ts lifecycle.e2e.ts images.e2e.ts priority.e2e.ts accounts.e2e.ts windows-autorun.e2e.ts",
        autorun: true,
      },
    ])
  })

  it("plans everything for a nightly run", () => {
    const planned = plan(nightly, ids, sharding)
    expect(planned.run).toBe(true)
    expect(planned.e2e.map((setup) => setup.name)).toEqual([
      "Claude Code",
      "Codex",
      "OpenCode",
      "Antigravity",
      "Mixed",
    ])
    expect(planned.quirks.map((row) => row.agents)).toEqual(ids)
  })
})

describe("E2E on some harnesses alone", () => {
  const dispatch = (only: readonly string[]): Facts => ({
    ...nightly,
    event: "workflow_dispatch",
    only,
  })

  it("reads a dispatch's harnesses by their ids, in any case and spacing, in the order of the pins", () => {
    expect(parseHarnesses("codex", ids)).toEqual(["codex"])
    expect(parseHarnesses(" AGY, codex ,,claude ", ids)).toEqual(["claude", "codex", "agy"])
    expect(parseHarnesses("agy codex agy", ids)).toEqual(["codex", "agy"])
  })

  it("reads no harnesses, so all run, from an empty input or none", () => {
    expect(parseHarnesses("", ids)).toBeUndefined()
    expect(parseHarnesses(undefined, ids)).toBeUndefined()
  })

  // Its run's title would say `only` of a run of every harness.
  it("refuses an input of only spaces or commas", () => {
    expect(() => parseHarnesses(" , ", ids)).toThrow(
      "harnesses names no harness: give some of claude, codex, opencode, agy, or none for all.",
    )
  })

  it("refuses a name no pin has, saying which and what there is", () => {
    expect(() => parseHarnesses("codex,Gemini,cursor", ids)).toThrow(
      "harnesses names gemini, cursor, which no pin has: give some of claude, codex, opencode, agy, or none for all.",
    )
  })

  it("runs one harness's rows on all three systems, its whole suite on macOS, its quirks, and Mixed", () => {
    const planned = plan(dispatch(["codex"]), ids, sharding)
    expect(planned.run).toBe(true)
    expect(planned.os).toEqual([systems.linux, systems.windows, systems.macos])
    expect(planned.e2e.map((setup) => setup.name)).toEqual(["Codex", "Mixed"])
    expect(new Set(planned.rows.map((row) => row.setup.agents))).toEqual(
      new Set(["codex", ids.join(",")]),
    )
    for (const system of Object.values(systems)) {
      const of = planned.rows.filter((row) => row.os === system)
      expect(of.filter((row) => row.setup.agents === "codex")).toHaveLength(
        shardsOf("codex", system),
      )
      expect(of.filter((row) => row.setup.name === "Mixed")).toHaveLength(1)
    }
    expect(planned.jobs.macos.map((row) => row.job)).not.toContain(`${coreName} (macOS)`)
    expect(planned.quirks.map((row) => row.agents)).toEqual(["codex"])
  })

  it("runs exactly the rows a whole run has of the harnesses named", () => {
    const named = ["claude", "agy"]
    const whole = plan({ ...nightly, event: "workflow_dispatch" }, ids, sharding)
    const some = plan(dispatch(named), ids, sharding)
    const kept = (row: { readonly setup: Setup }) =>
      named.includes(row.setup.agents) || row.setup.name === "Mixed"
    expect(some.rows).toEqual(whole.rows.filter(kept))
    expect(some.quirks).toEqual(whole.quirks.filter((row) => named.includes(row.agents)))
  })

  it("plans as before when a dispatch names none", () => {
    const { only: _, ...none } = dispatch([])
    expect(plan(none, ids, sharding)).toEqual(
      plan({ ...nightly, event: "workflow_dispatch" }, ids, sharding),
    )
  })

  it("keeps a pull request's own choice within the harnesses named", () => {
    const facts = { ...pullRequest(["@novadeck/harness-codex"]), only: ["claude"] }
    expect(plan(facts, ids, sharding).run).toBe(false)
  })
})

describe("a suite split into shards", () => {
  it("puts the longest files first, each onto the shard with the least so far", () => {
    const times = { "a.e2e.ts": 9, "b.e2e.ts": 7, "c.e2e.ts": 5, "d.e2e.ts": 4, "e.e2e.ts": 2 }
    expect(split(Object.keys(times), times, 2)).toEqual([
      ["a.e2e.ts", "d.e2e.ts"],
      ["b.e2e.ts", "c.e2e.ts", "e.e2e.ts"],
    ])
  })

  it("runs every file once, whatever the count", () => {
    const suite = ["a.e2e.ts", "b.e2e.ts", "c.e2e.ts"]
    for (const many of [1, 2, 3]) {
      const shards = split(suite, { "a.e2e.ts": 3 }, many)
      expect(shards).toHaveLength(many)
      expect(shards.flat().toSorted()).toEqual(suite)
    }
  })

  it("weighs a file with no time recorded, as a new one, as the median of the rest", () => {
    // The new file weighs 2, the median, and joins the lighter shard, not the 9's.
    const times = { "a.e2e.ts": 9, "b.e2e.ts": 1, "c.e2e.ts": 2 }
    expect(split([...Object.keys(times), "new.e2e.ts"], times, 2)).toEqual([
      ["a.e2e.ts"],
      ["b.e2e.ts", "c.e2e.ts", "new.e2e.ts"],
    ])
    // With nothing recorded, the files share out one by one.
    expect(split(["x.e2e.ts", "y.e2e.ts"], undefined, 2)).toEqual([["x.e2e.ts"], ["y.e2e.ts"]])
    // Never a shard with no file: it would run the whole suite, or none of it.
    expect(split(["x.e2e.ts", "y.e2e.ts"], undefined, 3)).toEqual([["x.e2e.ts"], ["y.e2e.ts"]])
  })
})

describe("E2E jobs", () => {
  it("runs Claude Code in four shards on Linux and opencode in five, three on Windows, opencode in three on macOS, the rest in three and two, and Mixed whole", () => {
    expect(plan(nightly, ids, sharding).rows.map((row) => row.job)).toEqual([
      "Claude Code (1/4)",
      "Claude Code (2/4)",
      "Claude Code (3/4)",
      "Claude Code (4/4)",
      "Codex (1/3)",
      "Codex (2/3)",
      "Codex (3/3)",
      "OpenCode (1/5)",
      "OpenCode (2/5)",
      "OpenCode (3/5)",
      "OpenCode (4/5)",
      "OpenCode (5/5)",
      "Antigravity (1/3)",
      "Antigravity (2/3)",
      "Antigravity (3/3)",
      "Mixed",
      "Claude Code (Windows, 1/3)",
      "Claude Code (Windows, 2/3)",
      "Claude Code (Windows, 3/3)",
      "Codex (Windows, 1/2)",
      "Codex (Windows, 2/2)",
      "OpenCode (Windows, 1/3)",
      "OpenCode (Windows, 2/3)",
      "OpenCode (Windows, 3/3)",
      "Antigravity (Windows, 1/2)",
      "Antigravity (Windows, 2/2)",
      "Mixed (Windows)",
      "Claude Code (macOS, 1/2)",
      "Claude Code (macOS, 2/2)",
      "Codex (macOS, 1/2)",
      "Codex (macOS, 2/2)",
      "OpenCode (macOS, 1/3)",
      "OpenCode (macOS, 2/3)",
      "OpenCode (macOS, 3/3)",
      "Antigravity (macOS, 1/2)",
      "Antigravity (macOS, 2/2)",
      "Mixed (macOS)",
    ])
  })

  // What each shard of a harness on a system runs: the files it names, or for the last, every
  // file the others don't.
  const shardsOfRun = (agents: string, os: string) =>
    plan(nightly, ids, sharding).rows.filter((row) => row.os === os && row.setup.agents === agents)
  const named = (files: string | undefined) =>
    (files ?? "")
      .split(" ")
      .filter((word) => word.startsWith("src/e2e/"))
      .map((word) => word.slice("src/e2e/".length))

  it("names each shard's files but the last's, which runs every file the others don't", () => {
    for (const [agents, os] of [
      ["claude", systems.linux],
      ["codex", systems.windows],
      ["agy", systems.macos],
    ] as const) {
      const shards = shardsOfRun(agents, os)
      const earlier = shards.slice(0, -1).flatMap((row) => named(row.setup.files))
      expect(shards.at(-1)?.setup.files).toBe(
        earlier.map((file) => `--exclude src/e2e/${file}`).join(" "),
      )
      expect(shards.map((row) => row.setup.part)).toEqual(shards.map((_, at) => at + 1))
      // No file runs in two shards, and every file of the suite runs in one.
      expect(new Set(earlier).size).toBe(earlier.length)
      for (const file of earlier) expect(sharding.suite).toContain(file)
    }
  })

  // Time that tests not yet in durations.json will add, in seconds on Linux: tests that were
  // skipped when it was recorded and now run (the tour's teammates opening where they should:
  // Claude Code's tour about a minute, Codex's about 30 s, `lead.e2e.ts` about 10 s). Windows
  // runs them up to three times slower, as it runs `lead.e2e.ts` now, and macOS half again.
  // Drop each once durations.json is recorded again with it.
  const unrecorded: Readonly<Record<string, Readonly<Record<string, number>>>> = {
    claude: { "tour.e2e.ts": 60, "lead.e2e.ts": 10 },
    codex: { "tour.e2e.ts": 30, "lead.e2e.ts": 10 },
    agy: { "lead.e2e.ts": 10 },
  }
  const slower = { linux: 1, windows: 3, macos: 1.5 } as const
  const withUnrecorded = (
    times: Readonly<Record<string, number>> | undefined,
    agents: string,
    key: keyof typeof slower,
  ): Readonly<Record<string, number>> | undefined =>
    times &&
    Object.fromEntries(
      Object.entries(times).map(([file, time]) => [
        file,
        time + (unrecorded[agents]?.[file] ?? 0) * slower[key],
      ]),
    )

  it("keeps each shard a quarter under its job's limit at worst, by its files' times, those still to be recorded too", () => {
    // Every harness the suite pins, not only those split today.
    const pinned = Object.keys(
      JSON.parse(
        readFileSync(
          join(import.meta.dirname, "../../../backend/runner/src/e2e/harnesses.json"),
          "utf8",
        ),
      ) as object,
    )
    for (const agents of pinned)
      for (const os of [systems.linux, systems.windows, systems.macos]) {
        const key = (Object.keys(systems) as (keyof typeof systems)[]).find(
          (each) => systems[each] === os,
        )!
        const recordedTimes = sharding.durations[agents]?.[key]
        expect(recordedTimes, `${agents} on ${key} has recorded times`).toBeDefined()
        const times = withUnrecorded(recordedTimes, agents, key)
        // The shards as CI splits them, by the times recorded, each weighed with what is to come.
        const shards = split(sharding.suite, recordedTimes, shardsOf(agents, os))
        // A file with no time recorded yet weighs as the median one, as `split` weighs it.
        const known = sharding.suite.flatMap((file) =>
          recordedTimes?.[file] === undefined ? [] : [recordedTimes[file]!],
        )
        const median = known.toSorted((a, b) => a - b)[Math.floor(known.length / 2)] ?? 0
        for (const files of shards) {
          const minutes = files.reduce((sum, file) => sum + (times?.[file] ?? median), 0) / 60
          expect(
            minutes * slowest + jobOverhead[key],
            `${agents} on ${key}, a shard of ${shards.length}`,
          ).toBeLessThanOrEqual(jobLimits[key] * shardShare)
        }
      }
  })

  it("holds the limits the shards are planned by to those the workflow sets", () => {
    const workflow = readFileSync(
      join(import.meta.dirname, "../../../.github/workflows/e2e.yml"),
      "utf8",
    )
    expect(workflow).toContain(
      `timeout-minutes: \${{ matrix.os == 'windows-latest' && ${jobLimits.windows} || matrix.os == 'macos-latest' && ${jobLimits.macos} || ${jobLimits.linux} }}`,
    )
    const limitOf = (job: string) =>
      new RegExp(`\\n  ${job}:\\n(?:    .*\\n)*?    timeout-minutes: (\\d+)\\n`).exec(workflow)?.[1]
    expect(limitOf("e2e-windows")).toBe(String(jobLimits.windows))
    expect(limitOf("e2e-macos")).toBe(String(jobLimits.macos))
  })

  it("names only files the suite has, none of whose paths holds another's", () => {
    const suite = readdirSync(join(import.meta.dirname, "../../../backend/runner/src/e2e"))
    for (const file of core.split(" ")) expect(suite).toContain(file)
    // Vitest takes a file named on its command line as part of a path: one named must not be
    // part of another's, or both would run in that shard.
    const paths = sharding.suite.map((file) => `src/e2e/${file}`)
    for (const path of paths)
      expect(
        paths.filter((other) => other.includes(path)),
        path,
      ).toEqual([path])
  })

  it("splits only the systems the plan chose", () => {
    const linux = plan(
      pullRequest(["@novadeck/protocol"], ["contract/protocol/src/contract.ts"]),
      ids,
      sharding,
    )
    expect(linux.rows.map((row) => row.job)).toEqual([
      "Claude Code (1/4)",
      "Claude Code (2/4)",
      "Claude Code (3/4)",
      "Claude Code (4/4)",
      "Codex (1/3)",
      "Codex (2/3)",
      "Codex (3/3)",
      "OpenCode (1/5)",
      "OpenCode (2/5)",
      "OpenCode (3/5)",
      "OpenCode (4/5)",
      "OpenCode (5/5)",
      "Antigravity (1/3)",
      "Antigravity (2/3)",
      "Antigravity (3/3)",
      "Mixed",
    ])
  })
})

describe("the plan script", () => {
  // CI runs it with plain node, no package built: what it imports must load that way too.
  it("runs under plain node and plans every row for a nightly run", () => {
    const script = join(import.meta.dirname, "main.ts")
    const env = { ...process.env, GITHUB_EVENT_NAME: "schedule", GITHUB_OUTPUT: "" }
    const printed = execFileSync(process.execPath, [script], { env, encoding: "utf8" })
    const planned = JSON.parse(printed) as ReturnType<typeof plan>
    expect(planned.run).toBe(true)
    expect(planned.e2e.map((row) => row.name)).toEqual([
      "Claude Code",
      "Codex",
      "OpenCode",
      "Pi",
      "Antigravity",
      "Mixed",
    ])
  })
})

describe("the plan script on some harnesses alone", () => {
  const script = join(import.meta.dirname, "main.ts")
  const env = (harnesses: string) => ({
    ...process.env,
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_OUTPUT: "",
    HARNESSES: harnesses,
  })

  it("plans only the harnesses a dispatch names, and Mixed", () => {
    const printed = execFileSync(process.execPath, [script], {
      env: env("codex"),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    })
    const planned = JSON.parse(printed) as ReturnType<typeof plan>
    expect(planned.e2e.map((row) => row.name)).toEqual(["Codex", "Mixed"])
    expect(planned.quirks.map((row) => row.agents)).toEqual(["codex"])
  })

  it("fails on a harness no pin names, rather than plan something else", () => {
    expect(() =>
      execFileSync(process.execPath, [script], {
        env: env("codexx"),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }),
    ).toThrow(/harnesses names codexx, which no pin has/)
  })
})

// A path that names nothing selects nothing, silently: a folder moved without its entry here
// would stop running the suite for changes to it.
describe("the paths the plan names", () => {
  const root = join(import.meta.dirname, "..", "..", "..")
  const named = (prefix: string) =>
    execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
      .split("\0")
      .some((file) => file.startsWith(prefix))

  it("are each the start of a tracked file's path", () => {
    const prefixes = [...sharedFolders, ...allSystemsFolders, ...browserOnlyFiles]
    expect(prefixes.filter((prefix) => !named(prefix))).toEqual([])
  })
})

describe("E2E jobs per system", () => {
  const linuxOnly = plan(
    pullRequest(["@novadeck/protocol", "@novadeck/runner"], ["contract/protocol/src/harnesses.ts"]),
    ids,
    sharding,
  )

  it("gives each system's job that system's rows", () => {
    const { jobs } = plan(nightly, ids, sharding)
    expect(jobs.linux.every((row) => row.os === systems.linux)).toBe(true)
    expect(jobs.windows.every((row) => row.os === systems.windows)).toBe(true)
    expect(jobs.macos.every((row) => row.os === systems.macos)).toBe(true)
    expect([...jobs.linux, ...jobs.windows, ...jobs.macos]).toEqual(
      plan(nightly, ids, sharding).rows,
    )
  })

  // A skipped job's matrix is still read, and an empty one is an error there.
  it("names rows for every system's job, the systems the plan left out included", () => {
    expect(linuxOnly.os).toEqual([systems.linux])
    expect(linuxOnly.rows).toEqual(linuxOnly.jobs.linux)
    expect(linuxOnly.jobs.windows).not.toHaveLength(0)
    expect(linuxOnly.jobs.macos).not.toHaveLength(0)
  })
})

describe("E2E's workflow", () => {
  const workflow = readFileSync(
    join(import.meta.dirname, "..", "..", "..", ".github", "workflows", "e2e.yml"),
    "utf8",
  )
  const job = (id: string): string => {
    const start = workflow.indexOf(`\n  ${id}:\n`)
    const end = workflow.indexOf("\n  # ", start + 1)
    return workflow.slice(start, end < 0 ? undefined : end)
  }

  it("starts macOS's rows only once every Linux row has passed", () => {
    expect(job("e2e-macos")).toContain("needs: [plan, e2e]")
    expect(job("e2e-macos")).toContain("fromJSON(needs.plan.outputs.macos)")
    expect(job("e2e")).toContain("fromJSON(needs.plan.outputs.linux)")
  })

  it("runs Windows's rows beside Linux's, not after them", () => {
    expect(job("e2e-windows")).toContain("needs: plan\n")
  })

  // The pinned night, the latest-harness night and a dispatch, all on main, must not cancel
  // one another; a pull request's newer push still cancels its older run.
  it("cancels a pull request's superseded run, and no run that isn't a pull request's", () => {
    expect(workflow).toContain(
      "  group: ${{ github.workflow }}-${{ github.event.pull_request.number || github.run_id }}\n  cancel-in-progress: true\n",
    )
  })

  // Known Flakes reads the tests a retry passed from these artifacts (scripts/flakes/retries.ts):
  // a job without the step hides its flakes in a green run.
  it("uploads the tests a retry passed from every job that runs them", () => {
    const shared = job("e2e").slice(job("e2e").indexOf("steps: &e2e-steps"))
    expect(shared).toContain("- name: Upload Retried Tests")
    expect(shared).toMatch(
      /name: retried-e2e-.*\$\{\{ runner\.os \}\}.*\$\{\{ github\.run_attempt \}\}\n/,
    )
    for (const id of ["e2e-windows", "e2e-macos"]) {
      expect(job(id)).toContain("    steps: *e2e-steps\n")
    }
    expect(job("quirks")).toContain("- name: Upload Retried Tests")
  })

  // A pin bump's dispatch names its harness; the title says so, so the promotion check and
  // Nightly Report, which match the titles of whole runs exactly, never take it for one.
  it("passes a dispatch's harnesses to the plan, and names them in the run's title", () => {
    expect(job("plan")).toContain("HARNESSES: ${{ inputs.harnesses }}\n")
    expect(workflow).toContain(
      "inputs.harnesses != '' && format(', only {0}', inputs.harnesses) || ''",
    )
    expect(workflow).toMatch(/\n {6}harnesses:\n(?: {8}.*\n)*? {8}default: ""\n/)
  })

  it("has the gate wait on every job the plan can choose", () => {
    expect(job("gate")).toContain("needs: [plan, e2e, e2e-windows, e2e-macos, quirks]")
  })

  // The desktop app runs the runner on Electron's Node (backend/runner/node.json, which
  // apps/desktop's tests hold to it), so every job that drives a runner runs on it: e2e's steps,
  // which Windows's and macOS's jobs share, the probes and Windows's quirks. The plan, which
  // starts none, stays on the repository's Node.
  it("drives the runner on the Node the desktop app runs it on", () => {
    const runnerNode = /uses: \.\/\.github\/actions\/setup\n {8}with:\n {10}node: runner\n/
    for (const id of ["e2e", "probes", "quirks"]) expect(job(id), id).toMatch(runnerNode)
    expect(job("plan")).not.toContain("node: runner")
  })
})

describe("E2E's gate", () => {
  const every = '["ubuntu-latest","windows-latest","macos-latest"]'
  const passed = {
    PLAN_RESULT: "success",
    RUN: "true",
    OS: every,
    LINUX_RESULT: "success",
    WINDOWS_RESULT: "success",
    MACOS_RESULT: "success",
    QUIRKS_RESULT: "success",
    HELD: "false",
  }
  const gate = (env: Partial<typeof passed>) => runGate("e2e.yml", { ...passed, ...env })

  it("fails on a draft whose macOS rows were held, saying so in one line", () => {
    const draft = {
      OS: '["ubuntu-latest","windows-latest"]',
      MACOS_RESULT: "skipped",
      HELD: "true",
    }
    const { passed: ok, said } = gate(draft)
    expect(ok).toBe(false)
    expect(said).toBe("::error title=Draft::draft: macOS not run, mark ready to run it")
  })
  const skippedElsewhere = {
    OS: '["ubuntu-latest"]',
    WINDOWS_RESULT: "skipped",
    MACOS_RESULT: "skipped",
    QUIRKS_RESULT: "skipped",
  }

  it("passes when every job ran and passed", () => {
    expect(gate({}).passed).toBe(true)
  })

  it("passes when the plan chose Linux alone and the others were skipped", () => {
    expect(gate(skippedElsewhere).passed).toBe(true)
  })

  it("passes when the plan left macOS out and it was skipped", () => {
    const os = '["ubuntu-latest","windows-latest"]'
    expect(gate({ OS: os, MACOS_RESULT: "skipped" }).passed).toBe(true)
  })

  it("fails when a newer push cancelled the run while macOS waited for Linux", () => {
    expect(gate({ LINUX_RESULT: "cancelled", MACOS_RESULT: "skipped" }).passed).toBe(false)
  })

  it("fails when the plan job failed, and said nothing", () => {
    const silent = { RUN: "", OS: "", LINUX_RESULT: "skipped", WINDOWS_RESULT: "skipped" }
    expect(
      gate({ ...silent, PLAN_RESULT: "failure", MACOS_RESULT: "skipped", QUIRKS_RESULT: "skipped" })
        .passed,
    ).toBe(false)
  })

  it("passes when the plan chose nothing and every job was skipped", () => {
    expect(gate({ ...skippedElsewhere, RUN: "false", LINUX_RESULT: "skipped" }).passed).toBe(true)
  })

  it.each([
    ["the plan failed", { PLAN_RESULT: "failure" }],
    ["a Linux row failed", { LINUX_RESULT: "failure" }],
    // What a macOS job is when Linux's failed: skipped, which must not pass.
    ["macOS was skipped after Linux failed", { LINUX_RESULT: "failure", MACOS_RESULT: "skipped" }],
    ["macOS was planned and skipped", { MACOS_RESULT: "skipped" }],
    ["macOS was cancelled", { MACOS_RESULT: "cancelled" }],
    ["Windows failed", { WINDOWS_RESULT: "failure" }],
    ["the quirks were planned and skipped", { QUIRKS_RESULT: "skipped" }],
    ["Linux was planned alone and was skipped", { ...skippedElsewhere, LINUX_RESULT: "skipped" }],
  ])("fails when %s", (_name, env) => {
    expect(gate(env).passed).toBe(false)
  })
})

describe("E2E on a draft", () => {
  const runnerChange = pullRequest(["@novadeck/runner"], ["backend/runner/src/index.ts"])

  it("holds macOS's rows back where its change needs them, and runs Linux's and Windows's", () => {
    const planned = plan({ ...runnerChange, draft: true }, ids, sharding)
    expect(planned.held).toBe(true)
    expect(planned.os).toEqual([systems.linux, systems.windows])
    expect(planned.rows.some((row) => row.os === systems.macos)).toBe(false)
    expect(planned.quirks).not.toHaveLength(0)
  })

  it("holds nothing where its change needs no macOS, or reaches no harness", () => {
    const protocol = pullRequest(
      ["@novadeck/protocol", "@novadeck/runner"],
      ["contract/protocol/src/a.ts"],
    )
    expect(plan({ ...protocol, draft: true }, ids, sharding).held).toBe(false)
    expect(plan({ ...pullRequest([], ["docs/a.md"]), draft: true }, ids, sharding).held).toBe(false)
  })

  it("runs macOS once ready, and on every run no payload calls a draft", () => {
    expect(plan({ ...runnerChange, draft: false }, ids, sharding).os).toContain(systems.macos)
    expect(plan(runnerChange, ids, sharding).os).toContain(systems.macos)
  })

  it("runs again when a draft is marked ready, and reads whether it is one", () => {
    const workflow = readFileSync(
      join(import.meta.dirname, "..", "..", "..", ".github", "workflows", "e2e.yml"),
      "utf8",
    )
    expect(workflow).toContain("types: [opened, synchronize, reopened, ready_for_review]")
    expect(workflow).toContain("DRAFT: ${{ github.event.pull_request.draft }}")
    expect(workflow).toContain("HELD: ${{ needs.plan.outputs.held }}")
  })
})

describe("E2E on macOS", () => {
  const runnerChange = pullRequest(["@novadeck/runner"], ["backend/runner/src/index.ts"])
  const full = [
    "Claude Code (macOS, 1/2)",
    "Claude Code (macOS, 2/2)",
    "Codex (macOS, 1/2)",
    "Codex (macOS, 2/2)",
    "OpenCode (macOS, 1/3)",
    "OpenCode (macOS, 2/3)",
    "OpenCode (macOS, 3/3)",
    "Antigravity (macOS, 1/2)",
    "Antigravity (macOS, 2/2)",
    "Mixed (macOS)",
  ]

  it("runs one job on a pull request: the core scenarios of every chosen harness", () => {
    expect(plan(runnerChange, ids, sharding).jobs.macos).toEqual([
      {
        os: systems.macos,
        job: `${coreName} (macOS)`,
        setup: { agents: "claude,codex,opencode,agy", name: coreName, files: core },
      },
    ])
    expect(core).toBe(
      "messaging.e2e.ts requests.e2e.ts lifecycle.e2e.ts images.e2e.ts priority.e2e.ts accounts.e2e.ts",
    )
  })

  it("runs the core scenarios of only the harnesses a pull request chose", () => {
    const codex = pullRequest(
      ["@novadeck/harness-codex", "@novadeck/runner"],
      ["harnesses/codex/src/index.ts"],
    )
    expect(plan(codex, ids, sharding).jobs.macos.map((row) => row.setup.agents)).toEqual(["codex"])
  })

  it("keeps Linux's and Windows's rows whole on a pull request", () => {
    const planned = plan(runnerChange, ids, sharding)
    expect(planned.rows.filter((row) => row.os !== systems.macos)).toEqual([
      ...planned.jobs.linux,
      ...planned.jobs.windows,
    ])
    expect(planned.jobs.linux.map((row) => row.setup.name)).toContain("Mixed")
  })

  it.each(["schedule", "workflow_dispatch", "merge_group", "push", ""])(
    "runs the whole suite on a %s run, as on every event but a pull request",
    (event) => {
      expect(plan({ ...nightly, event }, ids, sharding).jobs.macos.map((row) => row.job)).toEqual(
        full,
      )
    },
  )
  it("runs the whole suite on a merge group that follows its change, for only the harnesses it chose", () => {
    const codex = {
      ...pullRequest(
        ["@novadeck/harness-codex", "@novadeck/runner"],
        ["harnesses/codex/src/index.ts"],
      ),
      event: "merge_group",
    }
    expect(plan(codex, ids, sharding).jobs.macos.map((row) => row.job)).toEqual([
      "Codex (macOS, 1/2)",
      "Codex (macOS, 2/2)",
      "Mixed (macOS)",
    ])
  })
})

// A merge queue's group is a change against the group's parent, read as a pull request's.
describe("E2E on a merge group", () => {
  const group = (affected: readonly string[], files: readonly string[]): Facts => ({
    ...pullRequest(affected, files),
    event: "merge_group",
  })

  it("follows the group's change, as a pull request's", () => {
    expect(followsChange("merge_group")).toBe(true)
    expect(followsChange("pull_request")).toBe(true)
    for (const event of ["schedule", "workflow_dispatch", "push", ""])
      expect(followsChange(event)).toBe(false)
    const docs = group([], ["dev-docs/development.md"])
    expect(plan(docs, ids, sharding)).toMatchObject({ run: false })
    expect(select(group(["@novadeck/harness-codex"], ["harnesses/codex/src/a.ts"]), ids)).toEqual([
      "codex",
    ])
  })

  it("runs Linux alone for a change that can't break one system but not the others", () => {
    expect(selectSystems(group(["@novadeck/ui"], ["frontend/ui/src/app.tsx"]))).toEqual([
      systems.linux,
    ])
  })

  it("runs everything where the facts are missing", () => {
    expect(select({ ...nightly, event: "merge_group" }, ids)).toEqual(ids)
  })

  // Only a pull request's payload says draft; a group always runs macOS.
  it("never holds macOS back", () => {
    const runnerGroup = {
      ...group(["@novadeck/runner"], ["backend/runner/src/a.ts"]),
      draft: false,
    }
    expect(plan(runnerGroup, ids, sharding)).toMatchObject({ held: false })
    expect(plan(runnerGroup, ids, sharding).os).toContain(systems.macos)
  })
})
