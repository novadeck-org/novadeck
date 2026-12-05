import type { Door } from "@novadeck/core/page"
import { vi } from "vitest"

import { context, describe, expect, it } from "../test"
import { machineBrowsers, type BrowserCalls, type DeviceRow } from "./browsers"

// The browsers signed in through the machines followed, listed once each, and each machine's
// door and sign-in links.

const vps = "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a"
const gpu = "0c9e0bb5-2a4f-4a0e-9b8a-5f1d7e3c2b10"
const phone = "p".repeat(22)
const laptop = "l".repeat(22)
const page = "https://vps.example.com"

const row = (id: string, name: string, more: Partial<DeviceRow> = {}): DeviceRow => ({
  id,
  name,
  createdAt: 1,
  lastSeenAt: 2,
  connected: false,
  ...more,
})

const machine = (rows: DeviceRow[], door: Door = { url: `${page}/` }) => {
  let listed = rows
  const calls = {
    list: vi.fn<BrowserCalls["list"]>(async () => listed),
    door: vi.fn<BrowserCalls["door"]>(async () => door),
    invite: vi.fn<BrowserCalls["invite"]>(async () => ({
      url: `${page}/#sign-in=K7QM-2D9X-PR4T-HV8N`,
      code: "K7QM-2D9X-PR4T-HV8N",
      expiresAt: 9,
    })),
    rename: vi.fn<BrowserCalls["rename"]>(async (id, name) => {
      listed = listed.map((each) => (each.id === id ? { ...each, name } : each))
    }),
    revoke: vi.fn<BrowserCalls["revoke"]>(async (id) => {
      listed = listed.filter((each) => each.id !== id)
    }),
  } satisfies BrowserCalls
  return calls
}

describe("the browsers signed in", () => {
  it("lists each once, by the row on the machine it signed in through, this one marked", async () => {
    const own = machine([
      row(phone, "Firefox on Android", { origin: page, connected: true, createdAt: 2 }),
      row(laptop, "Laptop"),
    ])
    const other = machine([
      // Its pass on gpu, asked for by vps: the same browser, not listed again.
      row("q".repeat(22), "Firefox on Android", { origin: page, from: vps }),
      row("c".repeat(22), "Chrome on Windows", { origin: "https://gpu.example.com", createdAt: 1 }),
    ])
    const browsers = machineBrowsers({
      machines: () => [vps, gpu],
      callsOf: (id) => (id === vps ? own : other),
      thisOne: () => ({ machine: vps, device: phone }),
    })
    expect(browsers.list.getSnapshot()).toBeNull()
    const stop = browsers.list.subscribe(() => {})
    await vi.waitFor(() => expect(browsers.list.getSnapshot()).toHaveLength(2))
    expect(
      browsers.list.getSnapshot()!.map(({ name, through, thisOne, connected }) => ({
        name,
        through,
        thisOne,
        connected,
      })),
    ).toEqual([
      { name: "Chrome on Windows", through: gpu, thisOne: false, connected: false },
      { name: "Firefox on Android", through: vps, thisOne: true, connected: true },
    ])
    stop()
    browsers.close()
  })

  it("renames and signs out on the machine each came through, then reads again", async () => {
    const own = machine([row(phone, "Phone", { origin: page })])
    const browsers = machineBrowsers({ machines: () => [vps], callsOf: () => own })
    const stop = browsers.list.subscribe(() => {})
    await vi.waitFor(() => expect(browsers.list.getSnapshot()).toHaveLength(1))
    await browsers.list.getSnapshot()![0]!.rename("My phone")
    expect(own.rename).toHaveBeenCalledWith(phone, "My phone")
    expect(browsers.list.getSnapshot()![0]!.name).toBe("My phone")
    await browsers.list.getSnapshot()![0]!.signOut()
    expect(own.revoke).toHaveBeenCalledWith(phone)
    expect(browsers.list.getSnapshot()).toEqual([])
    stop()
    browsers.close()
  })

  it("reads again after a change, past a read that started before it", async () => {
    const own = machine([row(phone, "Phone", { origin: page })])
    const browsers = machineBrowsers({ machines: () => [vps], callsOf: () => own, everyMs: 10 })
    const stop = browsers.list.subscribe(() => {})
    await vi.waitFor(() => expect(browsers.list.getSnapshot()).toHaveLength(1))
    // The next read, from before the rename, is slow to answer the old name.
    let answer: (rows: DeviceRow[]) => void = () => {}
    const before = own.list.mock.calls.length
    own.list.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    await vi.waitFor(() => expect(own.list.mock.calls.length).toBeGreaterThan(before))
    const renaming = browsers.list.getSnapshot()![0]!.rename("My phone")
    answer([row(phone, "Phone", { origin: page })])
    await renaming
    expect(browsers.list.getSnapshot()![0]!.name).toBe("My phone")
    stop()
    browsers.close()
  })

  it("signs this browser out as the page does: its cookie goes too", async () => {
    const own = machine([row(phone, "Phone", { origin: page })])
    const signOutHere = vi.fn<() => Promise<void>>(async () => {})
    const browsers = machineBrowsers({
      machines: () => [vps],
      callsOf: () => own,
      thisOne: () => ({ machine: vps, device: phone }),
      signOutHere,
    })
    const stop = browsers.list.subscribe(() => {})
    await vi.waitFor(() => expect(browsers.list.getSnapshot()).toHaveLength(1))
    await browsers.list.getSnapshot()![0]!.signOut()
    expect(signOutHere).toHaveBeenCalled()
    expect(own.revoke).not.toHaveBeenCalled()
    stop()
    browsers.close()
  })
})

describe("each machine's door", () => {
  it("is what the machine says, and can't be reached where none reaches it", async () => {
    const own = machine([], { url: `${page}/` })
    const browsers = machineBrowsers({
      machines: () => [vps, gpu],
      callsOf: (id) => (id === vps ? own : undefined),
    })
    const stop = browsers.doors.subscribe(() => {})
    await vi.waitFor(() =>
      expect(browsers.doors.getSnapshot()).toEqual({
        [vps]: { url: `${page}/` },
        [gpu]: { reason: "unreachable" },
      }),
    )
    stop()
    browsers.close()
  })

  it("makes a sign-in link there", async () => {
    const own = machine([])
    const browsers = machineBrowsers({ machines: () => [vps], callsOf: () => own })
    expect((await browsers.signInLink(vps)).code).toBe("K7QM-2D9X-PR4T-HV8N")
  })

  context("on a machine this frontend doesn't reach", () => {
    it("refuses a link", async () => {
      const browsers = machineBrowsers({ machines: () => [vps], callsOf: () => undefined })
      await expect(browsers.signInLink(vps)).rejects.toThrow("can't reach")
    })
  })
})
