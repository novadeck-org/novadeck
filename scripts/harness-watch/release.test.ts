import { readFileSync } from "node:fs"

import { parseRegister } from "../flakes/match"
import { context, describe, expect, it } from "../test"
import {
  branchOf,
  bumpPins,
  decide,
  issueTitle,
  marker,
  pinBody,
  pinTitle,
  prior,
  readJob,
  pinEntry,
  readyAction,
  supersededPulls,
  supersededReports,
  testedVersion,
  type Ended,
  type Issue,
  type Pull,
} from "./release"

// Files are read as GitHub's API answers them, with LF, though a Windows checkout has CRLF.
const pinsText = readFileSync(
  new URL("../../backend/runner/src/e2e/harnesses.json", import.meta.url),
  "utf8",
).replaceAll("\r\n", "\n")
const pins = JSON.parse(pinsText) as Record<string, { version: string }>

const issue = (number: number, body: string, state = "open"): Issue => ({
  number,
  state,
  body,
  html_url: `https://github.test/issues/${number}`,
})

const pull = (number: number, ref: string, state = "open", merged = false): Pull => ({
  number,
  state,
  merged_at: merged ? "2026-12-04T10:00:00Z" : null,
  html_url: `https://github.test/pull/${number}`,
  head: { ref },
})

const ended = (overrides: Partial<Ended> = {}): Ended => ({
  harness: "codex",
  version: "0.175.0",
  dispatched: "0.175.0",
  pinned: "0.174.0",
  conclusion: "success",
  url: "https://github.test/runs/1",
  attempt: 1,
  failed: [],
  artifacts: [],
  ...overrides,
})

const register = parseRegister({
  aggregates: ["E2E"],
  flakes: [
    {
      id: "codex-slow-start",
      jobs: ["^Codex"],
      test: "src/e2e/codex.e2e.ts > starts",
      signature: "Timed out waiting",
      status: "known",
      cause: "A slow runner.",
      seen: ["#1"],
    },
  ],
})

describe("Harness Release's decisions", () => {
  context("before it runs", () => {
    const facts = { harness: "codex" as const, version: "0.175.0", pinned: "0.174.0" }

    it("runs a release newer than the pin that nothing reports", () => {
      expect(prior({ ...facts, issues: [], pulls: [] })).toEqual({ kind: "run" })
    })

    it("runs nothing for a release the pin is at or past", () => {
      expect(prior({ ...facts, pinned: "0.175.0", issues: [], pulls: [], force: true })).toEqual({
        kind: "skip",
        reason: "Codex is pinned at 0.175.0 already.",
      })
    })

    it("runs nothing for a release an issue reports, open or closed", () => {
      const issues = [
        issue(7, `${marker("codex", "0.174.1", "fails")}\nolder`),
        issue(9, `${marker("codex", "0.175.0", "fails")}\nfails`, "closed"),
      ]
      expect(prior({ ...facts, issues, pulls: [] })).toEqual({
        kind: "skip",
        reason: "#9 (closed) reports Codex 0.175.0 already.",
      })
    })

    it("reads a marker only in an issue, not a pull request quoting it", () => {
      const quoted = { ...issue(9, marker("codex", "0.175.0", "fails")), pull_request: {} }
      expect(prior({ ...facts, issues: [quoted], pulls: [] })).toEqual({ kind: "run" })
    })

    it("runs nothing for a release a pull request bumps the pin to, merged or not", () => {
      const pulls = [pull(12, branchOf("codex", "0.175.0"), "closed", true)]
      expect(prior({ ...facts, issues: [], pulls })).toEqual({
        kind: "skip",
        reason: "#12 (merged) moves the pin to 0.175.0 already.",
      })
    })

    it("runs a reported release again when forced", () => {
      const issues = [issue(9, marker("codex", "0.175.0", "fails"))]
      expect(prior({ ...facts, issues, pulls: [], force: true })).toEqual({ kind: "run" })
    })
  })

  context("when the run ends", () => {
    it("bumps the pin of a green run", () => {
      expect(decide(ended(), [])).toEqual({ kind: "pin" })
    })

    it("opens one issue for a failed release, marked and labelled by it", () => {
      const log = [
        "2026-12-04T10:00:00.0000000Z codex 0.175.0: /cache/codex/bin",
        " FAIL  src/e2e/codex.e2e.ts > Codex > answers a question",
        "AssertionError: expected 'idle' to be 'working'",
        " ❯ src/e2e/codex.e2e.ts:120:5",
        "⎯⎯⎯⎯⎯⎯⎯",
      ].join("\n")
      const action = decide(
        ended({
          conclusion: "failure",
          attempt: 2,
          failed: [
            {
              name: "Codex (1/2)",
              conclusion: "failure",
              url: "https://github.test/jobs/3",
              ...readJob(register, "Codex (1/2)", log),
            },
          ],
          artifacts: [{ name: "e2e-traces-Codex-Linux-1", url: "https://github.test/a/4" }],
        }),
        [issue(3, marker("codex", "0.174.1", "fails"))],
      )

      expect(action).toMatchObject({ kind: "open", title: "Codex 0.175.0 fails the E2E" })
      const body = action.kind === "open" ? action.body : ""
      expect(body.split("\n")[0]).toBe(marker("codex", "0.175.0", "fails"))
      expect(body).toContain("attempt 2, after a rerun of its failed jobs")
      expect(body).toContain("- [Codex (1/2)](https://github.test/jobs/3)")
      expect(body).toContain("  - `src/e2e/codex.e2e.ts > Codex > answers a question`")
      expect(body).toContain("    AssertionError: expected 'idle' to be 'working'")
      expect(body).toContain("[e2e-traces-Codex-Linux-1](https://github.test/a/4)")
      expect(body).toContain("The pin stays at 0.174.0.")
    })

    it("names the known flakes among a job's failures", () => {
      const log = [
        " FAIL  src/e2e/codex.e2e.ts > starts",
        "Error: Timed out waiting for the box",
        "⎯⎯⎯⎯⎯⎯⎯",
      ].join("\n")
      const action = decide(
        ended({
          conclusion: "failure",
          failed: [
            {
              name: "Codex",
              conclusion: "failure",
              url: "u",
              ...readJob(register, "Codex", log),
            },
          ],
        }),
        [],
      )
      expect(action.kind === "open" && action.body).toContain(
        "Known flakes among them: `codex-slow-start`",
      )
    })

    it("adds to the release's issue rather than open a second", () => {
      const action = decide(ended({ conclusion: "failure" }), [
        issue(9, marker("codex", "0.175.0", "fails"), "closed"),
      ])
      expect(action).toMatchObject({ kind: "comment", issue: 9 })
    })

    it("reports a run that couldn't be followed to its end", () => {
      const action = decide(ended({ conclusion: "", lost: "it was still going." }), [])
      expect(action).toMatchObject({ kind: "open", title: issueTitle("codex", "0.175.0", "fails") })
      expect(action.kind === "open" && action.body).toContain("couldn't be followed to its end")
    })

    it("does nothing for a cancelled run", () => {
      expect(decide(ended({ conclusion: "cancelled" }), [])).toEqual({
        kind: "none",
        reason: "The run ended `cancelled`.",
      })
    })

    it("says when the run installed a newer release than the one dispatched", () => {
      const action = decide(
        ended({ conclusion: "failure", version: "0.175.1", dispatched: "0.175.0" }),
        [],
      )
      expect(action).toMatchObject({ title: "Codex 0.175.1 fails the E2E" })
      expect(action.kind === "open" && action.body).toContain(
        "The watch saw 0.175.0; the run installed 0.175.1",
      )
    })
  })

  context("reading a job's log", () => {
    it("finds the version the install step installed", () => {
      const log =
        "2026-12-04T10:00:00.1Z claude 2.1.337: /c/bin\n2026-12-04T10:00:00.1Z codex 0.175.0: /d"
      expect(testedVersion(log, "claude")).toBe("2.1.337")
      expect(testedVersion(log, "codex")).toBe("0.175.0")
      expect(testedVersion(log, "agy")).toBeUndefined()
    })
  })

  context("the pin bump", () => {
    it("moves an npm harness's version and nothing else", () => {
      const next = JSON.parse(bumpPins(pinsText, "claude", "2.1.400")) as typeof pins
      expect(next.claude?.version).toBe("2.1.400")
      expect({ ...next, claude: pins.claude }).toEqual(pins)
    })

    it("writes harnesses.json as the repository formats it", () => {
      const same = bumpPins(pinsText, "codex", pins.codex!.version)
      expect(same).toBe(pinsText)
    })

    it("moves Antigravity's archives and SHA-512s to each platform's manifest", () => {
      const agy = JSON.parse(pinsText).agy as {
        releases: Record<string, { manifest: string; member?: string }>
      }
      const releases = Object.fromEntries(
        Object.entries(agy.releases).map(([platform, release]) => [
          release.manifest,
          { version: "1.5.30", url: `https://dl.test/1.5.30/${platform}`, sha512: "a".repeat(128) },
        ]),
      )
      const next = JSON.parse(bumpPins(pinsText, "agy", "1.5.30", releases)).agy as {
        version: string
        releases: Record<
          string,
          { archive: string; sha512: string; manifest: string; member?: string }
        >
      }
      expect(next.version).toBe("1.5.30")
      for (const [platform, release] of Object.entries(next.releases)) {
        expect(release.archive).toBe(`https://dl.test/1.5.30/${platform}`)
        expect(release.sha512).toBe("a".repeat(128))
        expect(release.manifest).toBe(agy.releases[platform]!.manifest)
        expect(release.member).toBe(agy.releases[platform]!.member)
      }
    })

    it("refuses Antigravity's bump when a manifest moved past the release tested", () => {
      const agy = JSON.parse(pinsText).agy as { releases: Record<string, { manifest: string }> }
      const releases = Object.fromEntries(
        Object.values(agy.releases).map((release) => [
          release.manifest,
          { version: "1.5.31", url: "https://dl.test/x", sha512: "a".repeat(128) },
        ]),
      )
      expect(() => bumpPins(pinsText, "agy", "1.5.30", releases)).toThrow(/moved on since the run/)
    })

    it("is titled and written as the repository's pull requests are", () => {
      expect(pinTitle("claude", "2.1.337")).toBe("test(e2e): move the Claude Code pin to 2.1.337")
      const body = pinBody(ended({ attempt: 2 }))
      expect(body.match(/^## (What|Why|Impact)$/gm)).toEqual(["## What", "## Why", "## Impact"])
      expect(body).toContain("from 0.174.0 to 0.175.0")
      expect(body).toContain("on attempt 2 after a rerun of its failed jobs")
      expect(body).not.toContain("close and reopen")
    })

    it("closes only the watch's own older bumps of the harness", () => {
      const open = [
        pull(1, branchOf("codex", "0.174.1")),
        pull(2, branchOf("codex", "0.176.0")),
        pull(3, branchOf("claude", "2.1.300")),
        pull(4, "fix/codex-0.174.1"),
        pull(5, branchOf("codex", "0.174.2"), "closed"),
      ]
      expect(supersededPulls(open, "codex", "0.175.0").map((each) => each.number)).toEqual([1])
    })
  })

  context("when its token can't open the bump", () => {
    it("opens a ready-to-bump issue with the pin's new entry", () => {
      const entry = pinEntry(bumpPins(pinsText, "codex", "0.175.0"), "codex")
      const action = readyAction(ended({ attempt: 2 }), [], "its token may not (403).", {
        json: entry,
      })
      expect(action).toMatchObject({
        kind: "open",
        outcome: "passes",
        title: "Codex 0.175.0 passed the E2E: ready to bump",
      })
      const body = action.kind === "open" ? action.body : ""
      expect(body.split("\n")[0]).toBe(marker("codex", "0.175.0", "passes"))
      expect(body).toContain("```json\n" + entry + "\n```")
      expect(JSON.parse(entry)).toEqual({
        codex: { ...JSON.parse(pinsText).codex, version: "0.175.0" },
      })
      expect(body).toContain("titled `test(e2e): move the Codex pin to 0.175.0`")
      expect(body).toContain("The watch didn't open it itself: its token may not (403).")
    })

    it("says why it has no entry, as when a manifest moved on", () => {
      const action = readyAction(ended({ harness: "agy", version: "1.5.30" }), [], "403.", {
        missing: "linux-x64's manifest names 1.5.31",
      })
      expect(action.kind === "open" && action.body).toContain(
        "Its entry couldn't be written here: linux-x64's manifest names 1.5.31",
      )
    })

    it("tells pi's to move Nova too", () => {
      const action = readyAction(ended({ harness: "pi", version: "1.9.0" }), [], "403.", {
        json: "{}",
      })
      expect(action.kind === "open" && action.body).toContain("harnesses/nova/src/pin.ts")
    })

    it("adds to the release's ready issue rather than open a second", () => {
      const issues = [issue(14, marker("codex", "0.175.0", "passes"))]
      expect(readyAction(ended(), issues, "403.", { json: "{}" })).toMatchObject({
        kind: "comment",
        issue: 14,
      })
    })

    it("runs nothing for a release a ready issue reports", () => {
      const issues = [issue(14, marker("codex", "0.175.0", "passes"), "closed")]
      expect(
        prior({ harness: "codex", version: "0.175.0", pinned: "0.174.0", issues, pulls: [] }),
      ).toMatchObject({ kind: "skip" })
    })

    it("closes only the watch's own older ready issues of the harness", () => {
      const issues = [
        issue(1, marker("codex", "0.174.1", "passes")),
        issue(2, marker("codex", "0.176.0", "passes")),
        issue(3, marker("claude", "2.1.300", "passes")),
        issue(4, marker("codex", "0.174.1", "fails")),
        issue(5, marker("codex", "0.174.2", "passes"), "closed"),
        issue(6, "codex 0.174.1 passes, by hand"),
      ]
      expect(supersededReports(issues, "codex", "0.175.0").map((each) => each.number)).toEqual([1])
    })
  })
})
