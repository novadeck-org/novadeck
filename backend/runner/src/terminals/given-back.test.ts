import { firedFacts } from "@novadeck/harness-core/decode"
import type { HarnessEvent } from "@novadeck/harness-core/events"
import type { Report } from "@novadeck/harness-core/report"
import { afterEach, describe, expect, it, vi } from "vitest"

import { harnesses } from "../harnesses/registry.js"
import { GivenBack } from "./given-back.js"

const started = (
  startedAt: number,
  more: { cause: "prompt"; prompt: string } | { cause: "doorbell"; nonce: string },
  firedAt?: number,
): HarnessEvent => ({
  type: "turn-started",
  agent: "claude",
  sessionId: "s",
  instance: "1",
  startedAt,
  ...(firedAt !== undefined && { firedAt }),
  ...more,
})

const prompt = (at: number, text: string, firedAt?: number) =>
  started(at, { cause: "prompt", prompt: text }, firedAt)

/** A Stop from 100 to 200, which gave back `words`. */
const stopped = (words: string | null) => {
  vi.useFakeTimers({ now: 100 })
  const given = new GivenBack()
  const end = given.begin("t", 100)
  vi.setSystemTime(200)
  end(words)
  return given
}

afterEach(() => vi.useRealTimers())

describe("given-back messages", () => {
  // Claude Code 2.1.346 on Windows. The shell fired before Escape, the
  // relay started after it, and the report waited for Stop to return the paste.
  const words = "Queued beta\nsecond line\nthird line\nfourth line\nfifth line"
  const pasted = (text: string) => {
    const report: Report = {
      terminalId: "t",
      token: "x",
      agent: "claude",
      event: "UserPromptSubmit",
      seq: 150,
      firedAt: 50,
      instance: "1",
      env: { cursor: false },
      payload: {
        session_id: "00000000-0000-4000-8000-000000000001",
        prompt: `<pasted_content id="2207">\n${text}\n</pasted_content id="2207">`,
      },
    }
    return firedFacts(harnesses.claude.decode(report), report)
  }

  it("drops the late hook for a queued paste after Stop returns the five lines", async () => {
    vi.useFakeTimers({ now: 100 })
    const given = new GivenBack()
    const end = given.begin("t", 100)
    vi.setSystemTime(150)
    const late = given.late("t", pasted(words))
    vi.setSystemTime(200)
    end(words)
    expect(await late).toBe(true)
    expect(await given.late("t", [prompt(210, words)])).toBe(false)
  })

  it("keeps a different paste and a fresh send of the same words", async () => {
    const given = stopped(words)
    expect(await given.late("t", pasted(words + " more"))).toBe(false)
    given.sent("t", words)
    expect(await given.late("t", pasted(words))).toBe(false)
  })

  it("leaves literal paste tags intact and requires a complete matching wrapper", async () => {
    const literal = '<pasted_content id="1">\nhello\n</pasted_content id="1">'
    const given = stopped(literal)
    expect(await given.late("t", [prompt(150, literal)])).toBe(true)
    const plain = stopped("hello")
    expect(
      await plain.late("t", [
        prompt(150, literal.replace('/pasted_content id="1"', '/pasted_content id="2"')),
      ]),
    ).toBe(false)
  })

  it("drops the turn a hook fires for a message the Stop gave back, as the Stop ends", async () => {
    const given = stopped("Queued beta\n[Novadeck: automatic notice, abc123]")
    expect(await given.late("t", [prompt(150, "Queued beta")])).toBe(true)
    expect(await given.late("t", [started(260, { cause: "doorbell", nonce: "abc123" })])).toBe(true)
  })

  it("tells of a message once", async () => {
    const given = stopped("Queued beta")
    expect(await given.late("t", [prompt(150, "Queued beta")])).toBe(true)
    expect(await given.late("t", [prompt(160, "Queued beta")])).toBe(false)
  })

  it("keeps the same words the person sends after the Stop ended", async () => {
    const given = stopped("fix the tests")
    expect(await given.late("t", [prompt(5_000, "fix the tests")])).toBe(false)
    // Started late, but fired before the Stop ended: still the message the Stop took.
    expect(await given.late("t", [prompt(5_000, "fix the tests", 150)])).toBe(true)
  })

  it("drops a hook its shell fired before the Stop, as the message was queued, reported during it", async () => {
    const given = stopped("Queued beta")
    expect(await given.late("t", [prompt(150, "Queued beta", 50)])).toBe(true)
  })

  it("keeps a resend fired after the Stop ended, though its prompt matches", async () => {
    const given = stopped("fix the tests")
    expect(await given.late("t", [prompt(1_900, "fix the tests", 1_850)])).toBe(false)
  })

  it("keeps what Novadeck sent after the Stop, fired at once", async () => {
    const given = stopped("fix the tests")
    given.sent("t", "fix the tests")
    expect(await given.late("t", [prompt(210, "fix the tests")])).toBe(false)
  })

  it("matches a message the box wrapped over rows, whole", async () => {
    const given = stopped("look into the\nbuild and push\nCarry on")
    expect(await given.late("t", [prompt(150, "look into the build and push")])).toBe(true)
    expect(await given.late("t", [prompt(150, "and push")])).toBe(false)
    expect(await given.late("t", [prompt(150, "Carry on")])).toBe(true)
  })

  it("keeps a hook reported before the Stop, other words, a part of a line, or another terminal", async () => {
    const given = stopped("look into the build and push")
    expect(await given.late("t", [prompt(99, "look into the build and push")])).toBe(false)
    expect(await given.late("t", [prompt(150, "Carry on")])).toBe(false)
    expect(await given.late("t", [prompt(150, "push")])).toBe(false)
    expect(await given.late("u", [prompt(150, "look into the build and push")])).toBe(false)
  })

  it("matches a many-line message by its lines in a row", async () => {
    const given = stopped("one\ntwo\nthree")
    expect(await given.late("t", [prompt(150, "two\nthree")])).toBe(true)
    expect(await given.late("t", [prompt(150, "one\nthree")])).toBe(false)
  })

  it("keeps all where the Stop gave nothing back", async () => {
    const given = stopped(null)
    expect(await given.late("t", [prompt(150, "Queued beta")])).toBe(false)
  })

  it("waits for a Stop under way before it judges a hook fired after it began", async () => {
    vi.useFakeTimers({ now: 100 })
    const given = new GivenBack()
    const end = given.begin("t", 100)
    const judged = vi.fn<(late: boolean) => void>()
    void given.late("t", [prompt(150, "Queued beta")]).then(judged)
    await vi.advanceTimersByTimeAsync(50)
    expect(judged).not.toHaveBeenCalled()
    end("Queued beta")
    await vi.advanceTimersByTimeAsync(0)
    expect(judged).toHaveBeenCalledWith(true)
  })

  it("forgets what was given back after a minute, or with its terminal", async () => {
    const given = stopped("Queued beta")
    given.forget("t")
    expect(await given.late("t", [prompt(150, "Queued beta")])).toBe(false)
    const later = stopped("Queued beta")
    vi.setSystemTime(61_000)
    expect(await later.late("t", [prompt(60_900, "Queued beta", 150)])).toBe(false)
  })
})
