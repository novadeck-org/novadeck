import { readFileSync } from "node:fs"

import { sharding } from "../e2e/plan/main"
import { core, macosRows, plan, quirks } from "../e2e/plan/plan"
import { context, describe, expect, it } from "../test"
import { type Flake, failuresOf, judgeJob, judgeRun, parseRegister, verdictSummary } from "./match"

const register = parseRegister(JSON.parse(readFileSync("scripts/flakes/register.json", "utf8")))
// Every job the E2E workflow runs: each harness's shards on each system, Mixed, macOS's core
// scenarios on a pull request, and the Windows quirks jobs. A shard's count changes its jobs'
// names, which an entry must follow or its flake reads as unknown.
const e2eJobs = (() => {
  const ids = Object.keys(
    JSON.parse(readFileSync("backend/runner/src/e2e/harnesses.json", "utf8")) as object,
  )
  const night = { event: "schedule", affected: undefined, runner: undefined, files: undefined }
  return [
    ...plan(night, ids, sharding()).rows.map((row) => row.job),
    ...macosRows("pull_request", ids, ids, sharding()).map((row) => row.job),
    ...quirks(ids).map((row) => `${row.name} (Windows quirks)`),
  ]
})()
// A failed job's log as CI caught it, by the flake it shows.
const fixture = (id: string): string => readFileSync(`scripts/flakes/fixtures/${id}.txt`, "utf8")
// The job each fixture's log is from.
const fixtures: Record<string, string> = {
  "ui-companions-plan-reopen-place": "Test (macOS)",
  "ui-companions-plan-restore-layout": "Test (macOS)",
  "ui-agents-pinned-drag-top": "Test (macOS)",
  "ui-preferences-murmur-cancel": "Test (Linux)",
  "ui-preferences-voice-cancel": "Test (macOS)",
  "ui-murmur-offer-expect-element": "Test (Windows)",
  "ui-process-windows-layout-settled": "Test (Windows, 1/3)",
  "ui-process-windows-macos-import-fetch": "Test (macOS)",
  "e2e-codex-quirks-stopped-thread": "Codex (Windows quirks)",
  "e2e-codex-windows-patch-never-returns": "Codex (Windows, 2/2)",
  "e2e-antigravity-macos-lead-tool-call": "Antigravity (macOS)",
  "e2e-claude-windows-interrupted-draft": "Claude Code (Windows)",
  "e2e-claude-windows-interrupt-draft": "Claude Code (Windows)",
  "e2e-claude-queued-turn-ends-in-hold": "Claude Code (Windows, 2/2)",
  "e2e-claude-macos-continuation-stop": "Claude Code (macOS, 2/2)",
  "release-quality-wait-window": "macOS",
  "runner-engines-server-port-picked-again": "Test (Linux, 3/3)",
  "sandbox-reap-macos-ps-timeout": "Test (macOS)",
  "adapter-restore-macos-shell-exited": "Test (macOS)",
  "secrets-macos-hex-group-timeout": "Test (macOS)",
  "viewers-macos-diff-update-budget": "Test (macOS)",
  "relay-status-line-windows-no-output": "Test (Windows, 1/3)",
  "relay-status-line-hook-windows-slow-shell": "Test (Windows, 1/3)",
  "viewers-windows-browser-session-connect": "Test (Windows, 1/3)",
  "scripts-reach-escapes-git-grep-cold": "Test (macOS, 1/3)",
  "ui-specs-page-draws-no-frame": "Test (macOS, 1/3)",
}

describe("the known-flake register", () => {
  context("when a job failed as a registered flake did", () => {
    // Each log matches its own flake and no other.
    it.each(Object.entries(fixtures))("knows %s by its log alone", (id, job) => {
      expect(judgeJob(register, job, fixture(id))).toEqual({ job, flakes: [id], unknown: [] })
    })
  })

  context("when Vitest's summary lands between a FAIL line and its error", () => {
    // Vitest writes its summary to stdout and the error to stderr, so CI's log can print any
    // summary line first: the real log has its counts there; here its times come first too.
    it("reads the error past each summary line", () => {
      const job = "Test (macOS, 1/3)"
      const lines = fixture("scripts-reach-escapes-git-grep-cold").split("\n")
      const summary = lines.filter((line) => /(?:Start at|Duration|Isolate|at least ~)/.test(line))
      const rest = lines.filter((line) => !summary.includes(line))
      const at = rest.findIndex((line) => line.includes("FAIL"))
      const early = [...rest.slice(0, at + 1), ...summary, ...rest.slice(at + 1)].join("\n")
      expect(judgeJob(register, job, early)).toEqual({
        job,
        flakes: ["scripts-reach-escapes-git-grep-cold"],
        unknown: [],
      })
    })
  })

  context("when the queued Stop gives back part of what it should", () => {
    it("takes it for no flake, as only `null` is excused", () => {
      const job = "Claude Code (Windows, 2/2)"
      const log = fixture("e2e-claude-queued-turn-ends-in-hold")
      const partial = log.replace("expected null to be", "expected 'Queued gamma' to be")
      expect(judgeJob(register, job, partial).flakes).toEqual([])
    })
  })

  context("when the transcripts test times out on another step", () => {
    it("takes it for no flake, as only the patch's step is excused", () => {
      const job = "Codex (Windows, 2/2)"
      const log = fixture("e2e-codex-windows-patch-never-returns")
      const other = log.replaceAll("Finished Transcript step 2.", "Finished Transcript step 1.")
      expect(judgeJob(register, job, other).flakes).toEqual([])
    })
  })

  context("when a spec file fails whole on macOS as it imports", () => {
    const job = "Test (macOS)"
    const log = fixture("ui-process-windows-macos-import-fetch")

    it("takes another error for no flake, as a broken import gives one", () => {
      // The log colours "Caused by: TypeError", so the error's name and its message go apart.
      const broken = log
        .replace("TypeError", "SyntaxError")
        .replace(
          "Failed to fetch dynamically imported module",
          "The requested module does not provide an export named 'x'",
        )
      expect(judgeJob(register, job, broken).flakes).toEqual([])
    })

    it("takes it for no flake on Linux or Windows, where a broken import fails too", () => {
      for (const other of ["Test (Linux, 1/3)", "Test (Windows, 2/3)"])
        expect(judgeJob(register, other, log).flakes).toEqual([])
    })

    it("takes another file for no flake, as only process-windows' was seen", () => {
      const other = log.replaceAll(
        "terminals/process-windows.spec.tsx",
        "agents/chat-screen.spec.tsx",
      )
      expect(judgeJob(register, job, other)).toEqual({
        job,
        flakes: [],
        unknown: ["src/agents/chat-screen.spec.tsx"],
      })
    })
  })

  context("when the relay's job fails on more than its status line tests", () => {
    it("takes it for no flake, as only status line tests printing nothing are excused", () => {
      const job = "Test (Windows, 1/3)"
      const log = fixture("relay-status-line-windows-no-output").replace(
        "    status_line::tests::prints_what_the_command_printed_from_the_same_input",
        "    status_line::tests::prints_what_the_command_printed_from_the_same_input\n    hook::tests::reports_a_prompt",
      )
      expect(judgeJob(register, job, log).flakes).toEqual([])
    })
  })

  context("when a relay's status line outlived it beside one that started slowly", () => {
    it("takes it for no flake, as that is the leak its tests are there to catch", () => {
      const job = "Test (Windows, 1/3)"
      const slow = fixture("relay-status-line-hook-windows-slow-shell")
      expect(judgeJob(register, job, slow).flakes).toEqual([
        "relay-status-line-hook-windows-slow-shell",
      ])
      const leaked = slow.replace(
        "the status line started: not within 20s",
        "the status line outlived its relay",
      )
      expect(judgeJob(register, job, leaked).flakes).toEqual([])
    })
  })

  context("when its job runs in halves", () => {
    it("knows a flake by any part's job, as it knew the whole one", () => {
      const log = fixture("ui-agents-pinned-drag-top")
      // The workflow names each log after its job with "/" as "-" (flakes.yml), which the
      // judge reads the name back from.
      for (const job of [
        "Test (Linux, 1/3)",
        "Test (Windows, 3-3)",
        "Test (Linux, 2/2)",
        "Test (macOS)",
      ])
        expect(judgeJob(register, job, log).flakes).toEqual(["ui-agents-pinned-drag-top"])
      for (const job of ["Test (Linux, 3/2)", "Test (Linux, 4/3)"])
        expect(judgeJob(register, job, log).flakes).toEqual([])
    })
  })

  context("when its job's log is named as Known Flakes saves it", () => {
    // Known Flakes saves each failed job's log under the job's name with "/" as "-", and judges
    // the job by that name: a pattern that names a shard's job only with "/" never matches its
    // log, so its flake reads as unknown there and gets no rerun.
    // Quality's Test jobs, as its workflow names them: Linux's in its matrix, macOS's and
    // Windows's in the rows it plans by default.
    const tests = [
      ...new Set(
        [
          ...readFileSync(".github/workflows/quality.yml", "utf8").matchAll(
            /Test \((?:Linux|macOS|Windows), \d+\/\d+\)/g,
          ),
        ].map(([name]) => name),
      ),
    ]

    it("is the job's name with each slash a dash", () => {
      expect(readFileSync(".github/workflows/flakes.yml", "utf8")).toContain(
        'file="$RUNNER_TEMP/logs/${name//\\//-}.log"',
      )
      expect(tests).toContain("Test (macOS, 1/3)")
    })

    it("names every shard's job in that form too", () => {
      const missed = register.flakes.flatMap((flake) =>
        flake.jobs.flatMap((pattern) =>
          [...tests, ...e2eJobs]
            .filter((job) => job.includes("/") && new RegExp(pattern).test(job))
            .map((job) => job.replaceAll("/", "-"))
            .filter((saved) => !new RegExp(pattern).test(saved))
            .map((saved) => `${flake.id}: ${pattern} misses ${saved}`),
        ),
      )
      expect(missed).toEqual([])
    })
  })

  context("when it names E2E jobs", () => {
    const jobs = e2eJobs

    it("names in each pattern a job that runs", () => {
      const e2e = /^\^(?:Claude Code|Codex|Antigravity|Mixed|Core scenarios)\b/
      const unmatched = register.flakes.flatMap((flake) =>
        flake.jobs
          .filter((pattern) => e2e.test(pattern))
          .filter((pattern) => !jobs.some((job) => new RegExp(pattern).test(job)))
          .map((pattern) => `${flake.id}: ${pattern}`),
      )
      expect(unmatched).toEqual([])
    })

    it("names every shard of a harness on a system where it names one", () => {
      // A job's harness and system, without its shard: `Codex (Windows, 1/2)` is `Codex (Windows)`.
      const whole = (job: string) =>
        job.replace(/(?:, | \()\d+\/\d+\)$/, (tag) => (tag.startsWith(",") ? ")" : ""))
      const partial = register.flakes.flatMap((flake) =>
        flake.jobs.flatMap((pattern) => {
          const named = jobs.filter((job) => new RegExp(pattern).test(job))
          const groups = new Set(named.map(whole))
          return jobs
            .filter((job) => groups.has(whole(job)) && !named.includes(job))
            .map((job) => `${flake.id}: ${pattern} misses ${job}`)
        }),
      )
      expect(partial).toEqual([])
    })
  })

  context("when a core scenario fails in macOS's one job of a pull request", () => {
    // On a pull request, macOS runs the core files of every harness in one job, "Core
    // scenarios (macOS)" (scripts/e2e/plan), where the rest of the time each harness runs its
    // own: an entry for a core file that names a harness's macOS job names that one too, or
    // the same flake reads as unknown there.
    const ids = Object.keys(
      JSON.parse(readFileSync("backend/runner/src/e2e/harnesses.json", "utf8")) as object,
    )
    const coreJob = macosRows("pull_request", ids, ids, sharding())
      .map((row) => row.job)
      .join(", ")
    // Each harness's own macOS jobs, Mixed's (every harness at once, its own files) aside.
    const harnessJobs = macosRows("schedule", ids, ids, sharding())
      .filter((row) => !row.setup.agents.includes(","))
      .map((row) => row.job)
    const coreFiles = core.split(" ").map((file) => `src/e2e/${file}`)
    // A flake's test is where its id begins: a file, or a folder holding one.
    const inCore = (test: string | undefined): boolean =>
      test !== undefined && coreFiles.some((file) => file.startsWith(test) || test.startsWith(file))
    const names = (flake: Flake, job: string): boolean =>
      flake.jobs.some((pattern) => new RegExp(pattern).test(job))

    it("names it beside each harness's own job", () => {
      const checked = register.flakes.filter(
        (flake) => inCore(flake.test) && harnessJobs.some((job) => names(flake, job)),
      )
      expect(coreJob).toBe("Core scenarios (macOS)")
      expect(checked.length).toBeGreaterThan(0)
      expect(checked.filter((flake) => !names(flake, coreJob)).map(({ id }) => id)).toEqual([])
    })

    it("knows the flake by its log there", () => {
      expect(
        judgeJob(register, coreJob, fixture("e2e-claude-macos-continuation-stop")).flakes,
      ).toEqual(["e2e-claude-macos-continuation-stop"])
    })
  })

  context("when a test fails that no flake names", () => {
    it("leaves it to be triaged", () => {
      const log = fixture("ui-agents-pinned-drag-top").replace(
        "still reorders the list when dragged to its top",
        "keeps its pins in order",
      )
      expect(judgeJob(register, "Test (macOS)", log).unknown).toEqual([
        expect.stringContaining("keeps its pins in order"),
      ])
    })

    it("leaves a registered test failing another way to be triaged", () => {
      const log = fixture("ui-agents-pinned-drag-top").replaceAll(
        "expected undefined to be 'docs-site'",
        "expected 'blog' to be 'docs-site'",
      )
      expect(judgeJob(register, "Test (macOS)", log).flakes).toEqual([])
    })

    it("leaves a registered test failing in another job to be triaged", () => {
      expect(
        judgeJob(register, "Codex (macOS)", fixture("e2e-codex-quirks-stopped-thread")).flakes,
      ).toEqual([])
    })
  })

  context("when a job failed with no failed test", () => {
    it("matches a job flake by its own error, not its echoed script", () => {
      const log = fixture("release-quality-wait-window")
        .split("\n")
        .filter((line) => !line.includes("##[error]"))
        .join("\n")
      expect(judgeJob(register, "macOS", log)).toEqual({
        job: "macOS",
        flakes: [],
        unknown: ["no failed test in its log"],
      })
    })
  })

  context("when a job's step ran out of its time", () => {
    const log = (job: string) =>
      `##[error]The action 'Run ${job}' has timed out after 22 minutes.\n##[error]The operation was canceled.`

    it("says so, naming the step and its limit, and leaves it unexplained", () => {
      expect(judgeJob(register, "Test (Windows, 2/3)", log("Test (Windows, 2/3)"))).toEqual({
        job: "Test (Windows, 2/3)",
        flakes: [],
        unknown: [
          'its step "Run Test (Windows, 2/3)" ran out of its 22 minutes with no test failing',
        ],
        outOfTime:
          'its step "Run Test (Windows, 2/3)" ran out of its 22 minutes with no test failing',
      })
    })

    it("leaves a job flake that matches the timeout first", () => {
      expect(judgeJob(register, "Test (macOS, 2/3)", log("Test (macOS, 2/3)"))).toEqual({
        job: "Test (macOS, 2/3)",
        flakes: ["test-macos-job-timeout"],
        unknown: [],
      })
    })
  })

  context("when a run is judged", () => {
    const known = { job: "Test (macOS)", log: fixture("ui-agents-pinned-drag-top") }

    it("reruns a run whose every failure is a known flake, once", () => {
      expect(judgeRun(register, [known, { job: "Test", log: "" }], 1).rerun).toBe(true)
      expect(judgeRun(register, [known], 2)).toMatchObject({
        rerun: false,
        reason: expect.stringContaining("failed it again"),
      })
    })

    it("reads E2E's gate as Quality's, a job that fails only for the jobs it needs", () => {
      const verdict = judgeRun(register, [known, { job: "E2E", log: "" }], 1)
      expect(verdict.jobs.map(({ job }) => job)).toEqual(["Test (macOS)"])
      expect(verdict.rerun).toBe(true)
    })

    it("reruns nothing beside a failure no flake explains", () => {
      const verdict = judgeRun(register, [known, { job: "Test (Linux)", log: "Error: boom" }], 1)
      expect(verdict.rerun).toBe(false)
      expect(verdictSummary(verdict, { workflow: "Quality", run: "https://run" })).toContain(
        "| Test (Linux) | – | no failed test in its log |",
      )
    })

    it("treats a flake registered as fixed coming back as news", () => {
      const back = {
        job: "Codex (Windows)",
        log: [
          " FAIL  src/e2e/controls.e2e.ts > Codex, its folder untrusted > never rings an agent at its folder-trust question, and rings it once trusted",
          "Error: Timed out after 60000 ms waiting for fox to be Ready.",
        ].join("\n"),
      }
      expect(judgeRun(register, [back], 1)).toMatchObject({
        rerun: false,
        reason: expect.stringContaining("e2e-codex-windows-folder-trust"),
      })
    })
  })

  context("when a log is read", () => {
    it("takes each failed test once, under GitHub's timestamps and colours", () => {
      const log = [
        "2026-10-17T11:33:27.9127150Z \u001b[31m FAIL \u001b[39m behaviour (chromium)  src/specs/a.spec.tsx > A > b",
        "2026-10-17T11:33:28.0000000Z AssertionError: expected 1 to be 2",
        "2026-10-17T11:40:00.0000000Z  FAIL  behaviour (chromium)  src/specs/a.spec.tsx > A > b",
      ].join("\n")
      expect(failuresOf(log).map((failure) => failure.test)).toEqual([
        "src/specs/a.spec.tsx > A > b",
      ])
    })
  })

  context("when a known flake fails beside what this can't read", () => {
    const known = fixture("ui-agents-pinned-drag-top")

    it.each([
      [" FAIL  unit  src/model/store.test.ts > a store > wakes its listeners", "store.test.ts"],
      [" FAIL  src/specs/zen.spec.tsx [ src/specs/zen.spec.tsx ]", "zen.spec.tsx"],
      [" FAIL  extract/routes.ts > reads them", "can't read"],
      ["⎯⎯⎯⎯ Unhandled Errors ⎯⎯⎯⎯", "outside any test"],
    ])("leaves the job to be triaged: %s", (line, named) => {
      const verdict = judgeJob(register, "Test (macOS)", `${known}\n${line}\n`)
      expect(verdict.flakes).toEqual(["ui-agents-pinned-drag-top"])
      expect(verdict.unknown).toEqual([expect.stringContaining(named)])
    })
  })

  context("when the viewers' browser session never connects on Windows", () => {
    const job = "Test (Windows, 1/3)"
    const log = fixture("viewers-windows-browser-session-connect")

    it("takes the same error on Linux or macOS for no flake", () => {
      for (const other of ["Test (Linux, 1/3)", "Test (macOS)"])
        expect(judgeJob(register, other, log).flakes).toEqual([])
    })

    it("takes another project's session for no flake, as only the viewers' was seen", () => {
      const other = log.replace("[browser (chromium)]", "[behaviour (chromium)]")
      expect(judgeJob(register, job, other)).toEqual({
        job,
        flakes: [],
        unknown: [expect.stringContaining("an error outside any test: Error: Failed to connect")],
      })
    })

    it("leaves the job to be triaged where another error outside any test came with it", () => {
      const lines = log.split("\n")
      // The error's closing line, the run's separator, after the Unhandled Error's head.
      const head = lines.findIndex((line) => line.includes(" Unhandled Error "))
      const second = lines.findIndex((line, index) => index > head && /⎯{10,}/.test(line))
      const other = [
        ...lines.slice(0, second),
        "2026-12-04T22:43:51.3000000Z @novadeck/viewers:test: ⎯⎯⎯⎯⎯⎯ Unhandled Rejection ⎯⎯⎯⎯⎯⎯⎯",
        "2026-12-04T22:43:51.3100000Z @novadeck/viewers:test: TypeError: Cannot read properties of null",
        ...lines.slice(second),
      ].join("\n")
      expect(judgeJob(register, job, other)).toEqual({
        job,
        flakes: ["viewers-windows-browser-session-connect"],
        unknown: ["an error outside any test: TypeError: Cannot read properties of null"],
      })
    })

    // The run's error list, with another error put after the viewers' own.
    const withError = (head: string, error: string, said = "1 unhandled error") => {
      const lines = log.replace("caught 1 unhandled error", `caught ${said}`).split("\n")
      const own = lines.findIndex((line) => line.includes(" Unhandled Error "))
      const end = lines.findIndex((line, index) => index > own && /⎯{10,}/.test(line))
      return [
        ...lines.slice(0, end),
        `2026-12-04T22:43:51.3000000Z @novadeck/viewers:test: ⎯⎯⎯⎯⎯⎯ ${head} ⎯⎯⎯⎯⎯⎯⎯`,
        `2026-12-04T22:43:51.3100000Z @novadeck/viewers:test: ${error}`,
        ...lines.slice(end),
      ].join("\n")
    }

    it.each(["Uncaught Exception", "Browser Error"])(
      "leaves the job to be triaged where an error of another kind came with it: %s",
      (head) => {
        expect(
          judgeJob(register, job, withError(head, "TypeError: x is null", "2 unhandled errors")),
        ).toEqual({
          job,
          flakes: ["viewers-windows-browser-session-connect"],
          unknown: ["an error outside any test: TypeError: x is null"],
        })
      },
    )

    it("leaves the job to be triaged where Vitest caught more errors than it lists", () => {
      const more = log.replace("caught 1 unhandled error", "caught 2 unhandled errors")
      expect(judgeJob(register, job, more).unknown).toEqual([
        "an error outside any test: ⎯⎯⎯⎯⎯⎯ Unhandled Errors ⎯⎯⎯⎯⎯⎯",
        "an error outside any test: Vitest caught 2 unhandled errors during the test run.",
      ])
    })

    it("leaves the job to be triaged where another task failed with nothing read, as Rust's tests", () => {
      const both = log.replace(
        "Failed:    @novadeck/viewers#test",
        "Failed:    @novadeck/relay#test, @novadeck/viewers#test",
      )
      expect(judgeJob(register, job, both)).toEqual({
        job,
        flakes: ["viewers-windows-browser-session-connect"],
        unknown: ["a failed task with no failure this can read: @novadeck/relay:test"],
      })
    })

    it("knows it beside a test flake of the same job", () => {
      const both = `${fixture("ui-process-windows-layout-settled")}\n${log}`
      expect(judgeJob(register, job, both)).toEqual({
        job,
        flakes: ["viewers-windows-browser-session-connect", "ui-process-windows-layout-settled"],
        unknown: [],
      })
    })
  })

  context("when two tests fail one after the other", () => {
    it("reads each failure's own lines, not the next one's", () => {
      const log = [
        " FAIL  behaviour (chromium)  src/specs/companions.spec.tsx > Undocking an item into a window of its own > when dragged onto the Grid's free space > opens a window there",
        "TypeError: Cannot read properties of null",
        "⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯",
        known(),
      ].join("\n")
      expect(judgeJob(register, "Test (macOS)", log)).toMatchObject({
        flakes: ["ui-agents-pinned-drag-top"],
        unknown: [expect.stringContaining("opens a window there")],
      })
    })

    it("knows a test as a flake only if each of its errors is the flake's", () => {
      const first = [
        " FAIL  src/e2e/messaging.e2e.ts > Codex > drops a stopped thread's waiting message, and refuses the sender another",
        "TypeError: Cannot read properties of null",
      ].join("\n")
      const log = `${first}\n${fixture("e2e-codex-quirks-stopped-thread")}`
      expect(judgeJob(register, "Codex (Windows quirks)", log)).toMatchObject({
        flakes: [],
        unknown: [expect.stringContaining("drops a stopped thread's waiting message")],
      })
    })

    it("gives each of the tests Vitest groups under one error that error", () => {
      const log = [
        " FAIL  behaviour (chromium)  src/specs/a.spec.tsx > first",
        " FAIL  behaviour (chromium)  src/specs/a.spec.tsx > second",
        "TypeError: Cannot read properties of null",
        "⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯",
      ].join("\n")
      expect(
        failuresOf(log).map(({ test, reports }) => [
          test,
          reports.length,
          /TypeError/.test(reports[0] ?? ""),
        ]),
      ).toEqual([
        ["src/specs/a.spec.tsx > first", 1, true],
        ["src/specs/a.spec.tsx > second", 1, true],
      ])
    })

    const known = (): string => fixture("ui-agents-pinned-drag-top")
  })

  context("when the register is read", () => {
    it("refuses a flake that couldn't match as meant", () => {
      const flake = register.flakes[0]!
      expect(() => parseRegister({ ...register, flakes: [{ ...flake, signature: "(" }] })).toThrow(
        "doesn't compile",
      )
      expect(() => parseRegister({ ...register, flakes: [flake, flake] })).toThrow("twice")
      expect(() => parseRegister({ ...register, flakes: [{ ...flake, status: "maybe" }] })).toThrow(
        "status",
      )
    })
  })
})
