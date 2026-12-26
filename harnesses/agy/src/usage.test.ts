import { loadProbe } from "@novadeck/harness-core/testing/probes"
import { describe, expect, it } from "vitest"

import { accountAnswer, accountReading } from "./usage.js"

const { line } = loadProbe(import.meta.dirname, "usage.probe.json") as { line: string }
type Printed = { status: string; command: { name: string; data: { groups: unknown[] } } }
const printed = JSON.parse(line) as Printed
// What it printed, with its quota groups replaced.
const withGroups = (groups: unknown[]): string =>
  JSON.stringify({ ...printed, command: { ...printed.command, data: { groups } } })

describe("Antigravity's account, asked with its usage command and no session running", () => {
  it("reads each quota bucket as the status line reads its quotas", () => {
    expect(accountAnswer(line)).toEqual({
      limits: [
        {
          minutes: 10_080,
          used: 0,
          resetsAt: Date.parse("2027-01-01T10:25:03Z"),
          scope: "Gemini",
        },
      ],
    })
  })

  it("reads every group's buckets, and leaves out one with no fraction or no id", () => {
    const groups = [
      {
        buckets: [
          { id: "gemini-weekly", remaining_fraction: 0.25, reset_time: "2027-01-01T10:25:03Z" },
          { id: "gemini-daily", reset_time: "2027-01-01T10:25:03Z" },
        ],
      },
      { buckets: [{ id: "3p-daily", remaining_fraction: 1 }, { remaining_fraction: 0.5 }] },
      { name: "A group that only informs" },
    ]
    expect(accountAnswer(withGroups(groups))).toEqual({
      limits: [
        expect.objectContaining({ minutes: 10_080, used: 0.75, scope: "Gemini" }),
        { minutes: 1440, used: 0, resetsAt: null, scope: "Third-party" },
      ],
    })
  })

  it("says a run that didn't succeed couldn't tell", () => {
    expect(accountAnswer(JSON.stringify({ ...printed, status: "ERROR" }))).toBe("failed")
  })

  it("reads past what isn't its answer, as the error it prints with no network", () => {
    expect(accountAnswer("Error: retrieving quota summary: connection refused")).toBeUndefined()
    expect(accountAnswer(JSON.stringify({ status: "SUCCESS", response: "hi" }))).toBeUndefined()
  })

  it("asks only a release whose usage command runs headless", () => {
    expect(accountReading.args).toEqual(["usage", "--json"])
    expect(accountReading.since).toBe("1.6.1")
  })
})
