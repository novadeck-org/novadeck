import { describe, expect, it } from "../test.js"
import { failureWords, newer, readCheck, readStatus, writeStatus } from "./status.js"

describe("readStatus", () => {
  it("reads an update's step, its versions and words, `at` in seconds", () => {
    expect(
      readStatus("phase=failed\nat=1700000000\nfrom=1.2.3\nto=1.3.0\nwords=no = good\n"),
    ).toEqual({
      phase: "failed",
      at: 1_700_000_000_000,
      from: "1.2.3",
      to: "1.3.0",
      words: "no = good",
    })
  })

  it("reads nothing from a file that isn't a status", () => {
    expect(readStatus("")).toBeUndefined()
    expect(readStatus("phase=dancing\nat=1\n")).toBeUndefined()
    expect(readStatus("phase=done\n")).toBeUndefined()
  })

  it("drops a version that isn't one", () => {
    expect(readStatus("phase=done\nat=1\nto=$(rm -rf)\n")).toEqual({ phase: "done", at: 1000 })
  })

  it("reads what it writes", () => {
    const status = { phase: "starting", at: 1_700_000_000_000, from: "1.2.3", to: "1.3.0" } as const

    expect(readStatus(writeStatus(status))).toEqual(status)
  })
})

describe("readCheck", () => {
  it("reads the newest version and the channel", () => {
    expect(
      readCheck(
        { code: 0, stdout: "installed=1.2.3\nchannel=prerelease\nnewest=1.3.0-1\n", stderr: "" },
        5,
      ),
    ).toEqual({ channel: "prerelease", newest: { version: "1.3.0-1", checkedAt: 5 } })
  })

  it("reads a failure's reason, and an unknown one as other", () => {
    const failed = (stdout: string) =>
      readCheck({ code: 1, stdout, stderr: "✗ flatlined — it broke." }, 5).newest.failed

    expect(failed("failed=no-server\n")).toEqual({ reason: "no-server", words: "It broke." })
    expect(failed("failed=sunspots\n")).toEqual({ reason: "other", words: "It broke." })
    expect(failed("")).toEqual({ reason: "other", words: "It broke." })
  })

  it("says the check failed where the command said nothing", () => {
    expect(readCheck({ code: -1, stdout: "", stderr: "" }, 5).newest.failed?.words).toBe(
      "The check for a newer release failed.",
    )
  })
})

describe("failureWords", () => {
  it("takes the installer's last line, without its colours or mark", () => {
    expect(
      failureWords("\n    \u001b[91m✗ flatlined\u001b[0m — the server did not answer.\n\n"),
    ).toBe("The server did not answer.")
  })
})

describe("newer", () => {
  it("compares releases by their numbers", () => {
    expect(newer("1.10.0", "1.9.9")).toBe(true)
    expect(newer("1.9.9", "1.10.0")).toBe(false)
    expect(newer("1.2.3", "1.2.3")).toBe(false)
    expect(newer("2.0.0", "1.99.99")).toBe(true)
  })
})
