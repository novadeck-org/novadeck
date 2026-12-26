import { newer } from "@novadeck/protocol"
import { WireError } from "@novadeck/wire"

import { describe, expect, it } from "./test"
import { scripted } from "./testing/scripted"

const settled = () => new Promise((resolve) => setTimeout(resolve, 0))

describe("the accounts' limits", () => {
  it("are the runner's list as each comes, leaving out an agent this build doesn't know", async () => {
    const app = scripted({ shown: [], follows: true })
    const readings = app.backend.accountLimits!
    app.limitChanges.push([
      { agent: "codex", at: 1, limits: [{ minutes: 300, used: 0.4, resetsAt: 9_000 }] },
      { agent: newer, at: 1, limits: [] },
    ])
    await settled()
    expect(readings.getSnapshot()).toEqual([
      { program: "codex", at: 1, limits: [{ minutes: 300, used: 0.4, resetsAt: 9_000 }] },
    ])
    app.limitChanges.push([])
    await settled()
    expect(readings.getSnapshot()).toEqual([])
    app.stop()
  })

  it("stay through a lost connection, and take the list the reopened stream brings", async () => {
    const app = scripted({ shown: [], follows: true })
    const readings = app.backend.accountLimits!
    app.limitChanges.push([{ agent: "claude", at: 1, limits: [] }])
    await settled()
    app.statuses.push({ state: "reconnecting", error: new WireError("DISCONNECTED") })
    await settled()
    expect(readings.getSnapshot()).toHaveLength(1)
    app.statuses.push({ state: "connected", epoch: "runner-2" })
    app.limitChanges.push([{ agent: "claude", at: 2, limits: [] }])
    await settled()
    expect(readings.getSnapshot()).toEqual([{ program: "claude", at: 2, limits: [] }])
    app.stop()
  })

  it("are never asked of a runner that can't read them", async () => {
    const app = scripted({ shown: [] })
    app.limitChanges.push([{ agent: "claude", at: 1, limits: [] }])
    await settled()
    expect(app.backend.accountLimits!.getSnapshot()).toEqual([])
    app.stop()
  })
})
