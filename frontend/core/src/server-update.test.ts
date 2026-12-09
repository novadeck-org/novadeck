import { describe, expect, it } from "vitest"

import {
  newer,
  serverUpdateGoneMs,
  serverUpdateView,
  updateAvailable,
  type ServerUpdate,
} from "./server-update"

const behind: ServerUpdate = {
  version: "1.21.2",
  channel: "stable",
  blocked: false,
  newest: "1.21.4",
  checkedAt: 1,
  checkFailed: null,
  running: null,
  last: null,
}

const idle = { press: null, reachable: true, now: 0, name: "vps" }

describe("newer", () => {
  it("compares versions part by part as numbers", () => {
    expect(newer("1.21.10", "1.21.9")).toBe(true)
    expect(newer("1.21.4", "1.21.4")).toBe(false)
    expect(newer("1.3.0", "1.21.0")).toBe(false)
  })

  it("puts a release after its own prereleases, and those in order", () => {
    expect(newer("1.22.0", "1.22.0-beta.3")).toBe(true)
    expect(newer("1.22.0-beta.10", "1.22.0-beta.9")).toBe(true)
    expect(newer("1.22.0-beta.3", "1.21.4")).toBe(true)
  })
})

describe("serverUpdateView", () => {
  it("offers a newer release on the server's channel, with what it runs", () => {
    expect(updateAvailable(behind)).toBe(true)
    expect(serverUpdateView(behind, idle)).toEqual({
      kind: "available",
      title: "Update available",
      text: "1.21.4 is out on stable. vps runs 1.21.2.",
    })
  })

  it("says what it runs when nothing is newer, and why a check didn't go through", () => {
    expect(serverUpdateView({ ...behind, version: "1.21.4" }, idle).text).toBe(
      "Runs 1.21.4, the newest on stable.",
    )
    expect(serverUpdateView({ ...behind, newest: null }, idle).text).toBe("Runs 1.21.2, on stable.")
    expect(
      serverUpdateView(
        { ...behind, newest: "1.21.2", checkFailed: "couldn't reach github.com" },
        idle,
      ).text,
    ).toBe("Runs 1.21.2. Couldn't check for a newer one. Couldn't reach github.com.")
  })

  it("offers no button on a server started by hand, and says how to update it there", () => {
    const view = serverUpdateView({ ...behind, blocked: true }, idle)
    expect(view.kind).toBe("blocked")
    expect(view.text).toContain("novadeck-server update")
  })

  it("follows an update's steps, whoever started it", () => {
    expect(
      serverUpdateView({ ...behind, running: { step: "verifying", to: "1.21.4" } }, idle),
    ).toEqual({ kind: "updating", title: "Updating to 1.21.4", text: "Checking the download." })
  })

  it("holds a pressed update through the server going away, until it's been away too long", () => {
    const press = { from: "1.21.2", at: 1_000, lastAt: null }
    const away = { press, reachable: false, name: "vps" }
    expect(serverUpdateView(behind, { ...away, now: 2_000 })).toEqual({
      kind: "updating",
      title: "Updating to 1.21.4",
      text: "Restarting. Novadeck reconnects on its own.",
    })
    expect(serverUpdateView(behind, { ...away, now: 1_000 + serverUpdateGoneMs }).kind).toBe("gone")
  })

  it("tells a pressed update's ending once the server is back, from its own `last`", () => {
    const press = { from: "1.21.2", at: 1_000, lastAt: null }
    const back = { press, reachable: true, now: 5_000, name: "vps" }
    expect(
      serverUpdateView(
        { ...behind, version: "1.21.4", last: { ok: true, from: "1.21.2", to: "1.21.4", at: 9 } },
        back,
      ),
    ).toEqual({ kind: "updated", title: "Updated to 1.21.4", text: "" })
    expect(
      serverUpdateView(
        {
          ...behind,
          last: {
            ok: false,
            from: "1.21.2",
            to: "1.21.4",
            why: "the checksum didn't match",
            at: 9,
          },
        },
        back,
      ),
    ).toEqual({
      kind: "failed",
      title: "Couldn't update to 1.21.4",
      text: "The checksum didn't match. vps still runs 1.21.2.",
    })
  })

  it("doesn't take an older ending for a new press's: a Try again starts afresh", () => {
    const failed = {
      ...behind,
      last: { ok: false as const, from: "1.21.2", to: "1.21.4", why: "no", at: 9 },
    }
    const press = { from: "1.21.2", at: 1_000, lastAt: 9 }
    expect(serverUpdateView(failed, { press, reachable: true, now: 2_000, name: "vps" })).toEqual({
      kind: "updating",
      title: "Updating to 1.21.4",
      text: "Starting.",
    })
  })
})
