import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "../test.js"
import { WorkspaceStore } from "../workspaces/store.js"
import { defaultRelay, newKeys, slotKeyOf, slotOf, slotPlace } from "./keys.js"

describe("the tunnel's local slot and relay binding", () => {
  it("drops a stale secret requirement on open relays and keeps that recovery across restart", ({
    resources,
  }) => {
    const folder = mkdtempSync(join(tmpdir(), "novadeck-open-rotation-"))
    resources.defer(() => rmSync(folder, { recursive: true, force: true }))
    const path = join(folder, "workspace.sqlite")
    const store = new WorkspaceStore(path)
    try {
      store.tunnel.keys(newKeys(), 100)
      store.tunnel.set({ secret: "s".repeat(32), secretRelay: "https://relay.example" })
      store.tunnel.rotate(false, "A".repeat(22))
      expect(store.tunnel.rotation()).toBe("pending")
      expect(store.tunnel.get()).toMatchObject({ secret: null, secretRelay: null })
      expect(
        store.queries.get`SELECT value FROM settings WHERE key='tunnel.rotated'`,
      ).toBeUndefined()
    } finally {
      store.close()
    }
    const reopened = new WorkspaceStore(path)
    resources.defer(() => reopened.close())
    expect(reopened.tunnel.rotation()).toBe("pending")
    expect(reopened.tunnel.metadata()?.nextEpoch).toBe("A".repeat(22))
    reopened.tunnel.finishRotation()
    expect(reopened.tunnel.rotation()).toBeUndefined()
  })

  it("records first enable separately from an earlier edit while off", ({ resources }) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    const runner = store.settings.runnerId()
    const head = () => store["database"].prepare("SELECT born, founder FROM tunnel").get()
    store.tunnel.keys(newKeys(), 100)
    store.tunnel.set({ relay: "https://relay.example" })
    store.tunnel.started(runner)
    expect(head()).toEqual({ born: null, founder: null })
    store.tunnel.set({ enabled: true }, { at: 200, runner })
    store.tunnel.set({ enabled: false })
    store.tunnel.set({ enabled: true }, { at: 300, runner })
    expect(head()).toEqual({ born: 200, founder: runner })
    store.tunnel.keys(newKeys(), 400, runner)
    expect(head()).toEqual({ born: 400, founder: runner })
  })

  it("only dates an off legacy slot from a live pairing on its own hostname", ({ resources }) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    const runner = store.settings.runnerId()
    const keys = newKeys()
    store.tunnel.keys(keys, 100)
    const slot = slotOf(slotKeyOf(keys.slotKey).publicKey)
    const origin = slotPlace(defaultRelay, slot)!.origin
    store.devices.add({
      id: "p".repeat(22),
      name: "Phone",
      publicKey: new Uint8Array(65),
      createdAt: 110,
      origin,
    })
    const database = store["database"]
    const born = () => database.prepare("SELECT born FROM tunnel").get()?.born
    store.tunnel.started(runner, origin)
    expect(born()).toBeNull()
    database.prepare("UPDATE tunnel SET legacy_issuer = ?").run(runner)
    store.tunnel.started(runner, defaultRelay)
    expect(born()).toBeNull()
    store.tunnel.started(runner, origin)
    expect(born()).toBe(100)
    expect(database.prepare("SELECT paired_by FROM devices").get()?.paired_by).toBeNull()
  })

  it("can start an enabled legacy row with a fractional creation time", ({ resources }) => {
    const store = new WorkspaceStore()
    resources.defer(() => store.close())
    store.tunnel.keys(newKeys(), 123.5)
    store.tunnel.set({ enabled: true })
    store.tunnel.started(store.settings.runnerId())
    expect(store["database"].prepare("SELECT born FROM tunnel").get()?.born).toBe(123)
  })

  it("keeps a binding across restart and replaces it on a new origin or slot", ({ resources }) => {
    const folder = mkdtempSync(join(tmpdir(), "novadeck-binding-"))
    resources.defer(() => rmSync(folder, { recursive: true, force: true }))
    const path = join(folder, "workspace.sqlite")
    const store = new WorkspaceStore(path)
    const runner = store.settings.runnerId()
    const origin = "https://relay.example"
    const first = (() => {
      try {
        store.tunnel.keys(newKeys(), 100)
        store.tunnel.set({ enabled: true })
        return store.tunnel.admitted(origin)
      } finally {
        store.close()
      }
    })()
    const reopened = new WorkspaceStore(path)
    resources.defer(() => reopened.close())
    const { tunnel } = reopened
    tunnel.started(runner)
    expect(reopened["database"].prepare("SELECT born, founder FROM tunnel").get()).toEqual({
      born: 100,
      founder: runner,
    })
    expect(tunnel.admitted(origin)).toBe(first)
    const other = tunnel.admitted("https://relay.example:4433")
    const back = tunnel.admitted(origin)
    tunnel.keys(newKeys(), 200, runner)
    const next = tunnel.admitted(origin)
    expect(new Set([first, other, back, next]).size).toBe(4)
    expect(Buffer.from(next, "base64url")).toHaveLength(16)
  })
})
