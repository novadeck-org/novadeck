import { loadProbe } from "@novadeck/harness-core/testing/probes"
import { describe, expect, it } from "vitest"

import { accountAnswer, accountReading } from "./usage.js"

const { line, refused } = loadProbe(import.meta.dirname, "rate-limits.probe.json") as {
  line: string
  refused: string
}
type Answer = { id: number; result: Record<string, unknown> }
// The probe's answer with its result changed by `change`.
const answer = (change: (result: Record<string, unknown>) => Record<string, unknown>): string => {
  const parsed = JSON.parse(line) as Answer
  return JSON.stringify({ ...parsed, result: change(parsed.result) })
}

describe("Codex's account, asked of its app-server with no session running", () => {
  it("reads the account's windows from its answer to account/rateLimits/read", () => {
    expect(accountAnswer(line)).toEqual({
      limits: [{ minutes: 10_080, used: 0.56, resetsAt: 1_798_323_558_000 }],
    })
  })

  it("reads a model's own limit under its name, beside the account's", () => {
    const spark = {
      limitId: "codex_bengalfox",
      limitName: "GPT-5.3-Codex-Spark",
      primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1_798_000_000 },
      secondary: { usedPercent: 3, windowDurationMins: 10_080, resetsAt: null },
    }
    const both = answer((result) => ({
      ...result,
      rateLimitsByLimitId: { ...(result.rateLimitsByLimitId as object), spark },
    }))
    expect(accountAnswer(both)).toEqual({
      limits: [
        { minutes: 10_080, used: 0.56, resetsAt: 1_798_323_558_000 },
        { minutes: 300, used: 0.12, resetsAt: 1_798_000_000_000, scope: "GPT-5.3-Codex-Spark" },
        { minutes: 10_080, used: 0.03, resetsAt: null, scope: "GPT-5.3-Codex-Spark" },
      ],
    })
  })

  it("reads the one limit it names where it lists none by id", () => {
    const alone = answer(({ rateLimits }) => ({ rateLimits }))
    expect(accountAnswer(alone)).toEqual({
      limits: [{ minutes: 10_080, used: 0.56, resetsAt: 1_798_323_558_000 }],
    })
  })

  it("says an account that isn't signed in to ChatGPT has none to tell", () => {
    expect(accountAnswer(refused)).toBe("none")
  })

  it("says any other error couldn't tell, as a release without the method", () => {
    const unknown = { id: 2, error: { code: -32_601, message: "Method not found" } }
    expect(accountAnswer(JSON.stringify(unknown))).toBe("failed")
    expect(accountAnswer(JSON.stringify({ id: 2, result: null }))).toBe("failed")
  })

  it("reads past the lines that aren't its answer", () => {
    expect(accountAnswer(JSON.stringify({ id: 1, result: { userAgent: "codex" } }))).toBeUndefined()
    expect(accountAnswer(JSON.stringify({ method: "skills/changed" }))).toBeUndefined()
    expect(accountAnswer("not json")).toBeUndefined()
  })

  it("says who asks before it asks, and holds its input open for the answer", () => {
    const sent = accountReading.input
      .trimEnd()
      .split("\n")
      .map((each) => JSON.parse(each) as { id?: number; method: string })
    expect(sent.map(({ method }) => method)).toEqual([
      "initialize",
      "initialized",
      "account/rateLimits/read",
    ])
    expect(sent[2]?.id).toBe(2)
    expect(accountReading.args).toEqual(["app-server"])
    expect(accountReading.held).toBe(true)
  })
})
