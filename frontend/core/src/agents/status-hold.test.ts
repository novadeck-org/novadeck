import { describe, expect, it } from "../test"
import type { AgentStatus, TerminalStatus } from "../types"
import { holdLeft, holdStatus, newReports, statusHoldMs } from "./status-hold"

type Running = Extract<TerminalStatus, { state: "running" }>

const running = (agent: Partial<AgentStatus> = {}): Running => ({
  state: "running",
  agent: { working: true, ...agent },
})
const asking = running({ attention: { kind: "permission", count: 1 } })
const ended = running({ working: false, lastTurn: { outcome: "completed", at: 20 } })

describe("newReports", () => {
  it("names a request, a turn's end, a done report and a held screen the shown status lacks", () => {
    expect(newReports(running(), asking)).toEqual(["attention:permission"])
    expect(newReports(running(), ended)).toEqual(["turn:20"])
    expect(newReports(running(), running({ reported: true }))).toEqual(["reported"])
    expect(newReports(running(), running({ startup: "sign-in" }))).toEqual(["startup:sign-in"])
  })

  it("names nothing already shown, as one more request of the same kind", () => {
    expect(newReports(asking, running({ attention: { kind: "permission", count: 2 } }))).toEqual([])
  })

  it("names a newer end in place of the one shown", () => {
    expect(newReports(ended, running({ lastTurn: { outcome: "failed", at: 30 } }))).toEqual([
      "turn:30",
    ])
  })

  it("names no end the person stopped, which marks nothing", () => {
    expect(newReports(ended, running({ lastTurn: { outcome: "interrupted", at: 30 } }))).toEqual([])
  })

  it("names nothing when a shown request is answered, whatever comes along", () => {
    const answered = running({ working: false, lastTurn: { outcome: "completed", at: 30 } })
    expect(newReports(asking, answered)).toEqual([])
  })

  it("names nothing when the terminal leaves its agent's run", () => {
    expect(newReports(running(), { state: "exited", exitCode: 0, signal: null })).toEqual([])
    expect(newReports({ state: "starting" }, asking)).toEqual([])
  })
})

describe("holdStatus", () => {
  it("holds a new report from when it first came", () => {
    const held = holdStatus(undefined, running(), asking, 100)!
    const later = holdStatus(held, running(), running({ ...asking.agent, wordsAt: 5 }), 400)!
    expect(holdLeft(later, 400)).toBe(statusHoldMs - 300)
  })

  it("lets go of a report taken back, so the status shows at once", () => {
    const held = holdStatus(undefined, running(), asking, 100)
    expect(holdStatus(held, running(), running(), 200)).toBeUndefined()
  })

  it("waits for the newest report to stand its time", () => {
    const held = holdStatus(undefined, running(), asking, 100)!
    const both = holdStatus(held, running(), running({ ...ended.agent, ...asking.agent }), 600)!
    expect(holdLeft(both, 1100)).toBe(statusHoldMs - 500)
  })
})
