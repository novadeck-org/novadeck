import { describe, expect, it } from "vitest"

import {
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
  available: true,
  checkedAt: 1,
  checkFailed: null,
  running: null,
  last: null,
}

const idle = { press: null, away: null, now: 0, name: "vps" }

describe("serverUpdateView", () => {
  it("offers a newer release on the server's channel, with what it runs", () => {
    expect(updateAvailable(behind)).toBe(true)
    expect(serverUpdateView(behind, idle)).toEqual({
      kind: "available",
      title: "Update available",
      text: "1.21.4 is out on stable. vps runs 1.21.2.",
    })
    expect(
      serverUpdateView(
        { ...behind, channel: "prerelease", version: "1.22.0-beta.3", newest: "1.22.0-beta.4" },
        idle,
      ).text,
    ).toBe("1.22.0-beta.4 is out on the prerelease channel. vps runs 1.22.0-beta.3.")
  })

  it("takes the server's word for whether a release is newer, never its own reading", () => {
    // The server's comparison is the one its update follows: nothing to offer where it says so.
    const same = { ...behind, newest: "1.22.0", version: "1.22.0-beta.3", available: false }
    expect(updateAvailable(same)).toBe(false)
    expect(serverUpdateView(same, idle).kind).toBe("current")
  })

  it("greys Update now on a row it can't reach, and says when it works", () => {
    expect(serverUpdateView(behind, { ...idle, away: 0 })).toEqual({
      kind: "available",
      title: "Update available",
      text: "1.21.4 is out on stable. vps runs 1.21.2. Update now works once vps is connected.",
    })
  })

  it("says what it runs when nothing is newer, and why a check didn't go through", () => {
    expect(serverUpdateView({ ...behind, version: "1.21.4", available: false }, idle).text).toBe(
      "Runs 1.21.4, the newest on stable.",
    )
    expect(serverUpdateView({ ...behind, newest: null, available: false }, idle).text).toBe(
      "Runs 1.21.2, on stable.",
    )
    expect(
      serverUpdateView(
        { ...behind, newest: null, available: false, checkFailed: "couldn't reach github.com" },
        idle,
      ).text,
    ).toBe("Runs 1.21.2. Couldn't check for a newer one. Couldn't reach github.com.")
  })

  it("offers no button on a server started by hand, and says how to update it there", () => {
    const view = serverUpdateView({ ...behind, blocked: true }, idle)
    expect(view.kind).toBe("blocked")
    expect(view.text).toBe(
      "1.21.4 is out on stable. vps runs 1.21.2 outside its service. Update it there with novadeck-server update.",
    )
  })

  it("follows an update's steps, whoever started it", () => {
    expect(
      serverUpdateView({ ...behind, running: { step: "verifying", to: "1.21.4" } }, idle),
    ).toEqual({ kind: "updating", title: "Updating to 1.21.4", text: "Checking the download." })
  })

  it("holds a pressed update through the server going away, until it's been away too long", () => {
    // Pressed long before it went: a slow download is no reason to call it gone.
    const press = { from: "1.21.2", at: 0, lastAt: null }
    const away = { press, away: 10 * serverUpdateGoneMs, name: "vps" }
    expect(serverUpdateView(behind, { ...away, now: 10 * serverUpdateGoneMs + 1_000 })).toEqual({
      kind: "updating",
      title: "Updating to 1.21.4",
      text: "Restarting. Novadeck reconnects on its own.",
    })
    expect(serverUpdateView(behind, { ...away, now: 11 * serverUpdateGoneMs })).toEqual({
      kind: "gone",
      title: "Not back yet",
      text: "vps hasn't answered since its update restarted it. Check its service there: journalctl --user -u novadeck-server.",
    })
  })

  it("doesn't spin for ever on an update another device started, once the server stays away", () => {
    const restarting = { ...behind, running: { step: "restarting" as const, to: "1.21.4" } }
    expect(serverUpdateView(restarting, { ...idle, away: 0, now: 1_000 }).kind).toBe("updating")
    expect(serverUpdateView(restarting, { ...idle, away: 0, now: serverUpdateGoneMs }).kind).toBe(
      "gone",
    )
  })

  it("keeps an ending told through a blip in the link", () => {
    const press = { from: "1.21.2", at: 1_000, lastAt: null }
    const updated = {
      ...behind,
      version: "1.21.4",
      available: false,
      last: { ok: true as const, from: "1.21.2", to: "1.21.4", at: 9 },
    }
    expect(serverUpdateView(updated, { press, away: 5_000, now: 6_000, name: "vps" }).title).toBe(
      "Updated to 1.21.4",
    )
  })

  it("says an update that found nothing newer, or failed before its version, without one", () => {
    const press = { from: "1.21.2", at: 1_000, lastAt: null }
    const back = { press, away: null, now: 5_000, name: "vps" }
    expect(
      serverUpdateView({ ...behind, running: { step: "starting", to: null } }, back).title,
    ).toBe("Updating")
    expect(
      serverUpdateView(
        { ...behind, available: false, last: { ok: true, from: "1.21.2", to: null, at: 9 } },
        back,
      ),
    ).toEqual({
      kind: "updated",
      title: "Nothing newer after all",
      text: "vps runs 1.21.2, the newest on stable.",
    })
    expect(
      serverUpdateView(
        {
          ...behind,
          last: { ok: false, from: "1.21.2", to: null, why: "GitHub answered 403", at: 9 },
        },
        back,
      ),
    ).toEqual({
      kind: "failed",
      title: "Couldn't update",
      text: "GitHub answered 403. vps still runs 1.21.2.",
    })
  })

  it("tells a pressed update's ending once the server is back, from its own `last`", () => {
    const press = { from: "1.21.2", at: 1_000, lastAt: null }
    const back = { press, away: null, now: 5_000, name: "vps" }
    expect(
      serverUpdateView(
        {
          ...behind,
          version: "1.21.4",
          available: false,
          last: { ok: true, from: "1.21.2", to: "1.21.4", at: 9 },
        },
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
    expect(serverUpdateView(failed, { press, away: null, now: 2_000, name: "vps" })).toEqual({
      kind: "updating",
      title: "Updating to 1.21.4",
      text: "Starting.",
    })
  })
})
