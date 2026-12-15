import type { Runner } from "@novadeck/runner-client"
import { WireError } from "@novadeck/wire"
import { vi } from "vitest"

import { computerInput } from "./computer-input"
import { describe, expect, it } from "./test"
import { scripted } from "./testing/scripted"

describe("an agent using the desktop", () => {
  it("keeps the protected switches unchanged, leaves ordinary settings and Stop usable", async () => {
    let acting = true
    const refused = vi.fn<(reason: string) => void>()
    const app = scripted({ shown: [], computerUse: false })
    const gate = computerInput({ computerActing: () => acting, computerRefused: refused })
    const backend = gate.protect(app.backend)
    const change = () => {
      backend.computerUse!.set(true)
      backend.agentMode!.set("solo")
      backend.shippingGate!.set(true)
    }
    change()
    expect(backend.computerUse!.enabled.getSnapshot()).toBe(false)
    expect(backend.shippingGate!.enabled.getSnapshot()).toBe(false)
    expect(backend.agentMode!.mode.getSnapshot()).toBe("herd")
    expect(refused).toHaveBeenCalledTimes(3)
    expect(refused).toHaveBeenCalledWith("Only the person can do this.")
    backend.worktrees!.set(false)
    await backend.computer!.stop()
    await app.idle()
    expect(app.of("settings")).toEqual([{ worktrees: false }])
    expect(app.of("stop computer")).toHaveLength(1)
    acting = false
    change()
    await app.idle()
    expect(app.of("settings")).toHaveLength(4)
    app.stop()
  })

  it("protects the listener, pairing links and machine credentials on each runner", async () => {
    let acting = true
    const gate = computerInput({ computerActing: () => acting })
    const change = vi.fn<() => Promise<void>>(async () => {})
    const list = vi.fn<() => Promise<never[]>>(async () => [])
    const runner = gate.access({
      machines: { invite: change, join: change, approve: change, credential: change, list },
      listener: { set: change },
      devices: { mint: change, invite: change },
      tunnel: { invite: change, set: change },
    } as unknown as Runner)
    const calls = [
      runner.listener.set(null),
      runner.devices.mint("phone"),
      runner.devices.invite(),
      runner.tunnel.invite(),
      runner.tunnel.set({ enabled: true }),
      runner.machines.invite(),
      runner.machines.join("url", "token"),
      runner.machines.approve("tx", "digest", true),
      runner.machines.credential("other"),
    ]
    await Promise.all(calls.map(async (call) => expect(call).rejects.toThrow("An agent is using")))
    expect(change).not.toHaveBeenCalled()
    await runner.machines.list()
    expect(list).toHaveBeenCalledOnce()
    acting = false
    await runner.machines.invite()
    expect(change).toHaveBeenCalledOnce()
  })

  it("reports a runner refusal of a marked write, leaving disconnections and closed terminals alone", async () => {
    const refused = vi.fn<(reason: string) => void>()
    const pending: Promise<void>[] = []
    const gate = computerInput({
      computerRefused: refused,
      trackComputer: (work) => pending.push(work),
    })
    const write = (agent: boolean, error: WireError) =>
      gate.input({ supports: () => true }, agent, async () => {
        throw error
      })
    const conflict = new WireError("CONFLICT", "Only the person can answer.")
    await expect(write(true, conflict)).rejects.toBe(conflict)
    await expect(write(false, conflict)).rejects.toBe(conflict)
    await expect(write(true, new WireError("DISCONNECTED"))).rejects.toThrow()
    await expect(write(true, new WireError("TERMINAL_NOT_FOUND"))).rejects.toThrow()
    await expect(write(true, new WireError("CLOSED"))).rejects.toThrow()
    await Promise.all(pending)
    expect(pending).toHaveLength(4)
    expect(refused).toHaveBeenCalledExactlyOnceWith(conflict.message)
  })

  it("holds the notice between actions without holding back a person's answer", () => {
    vi.useFakeTimers()
    try {
      let acting = false
      let notify!: (value: boolean) => void
      const gate = computerInput({
        computerActing: () => acting,
        onComputerActing: (callback) => {
          notify = callback
          return () => {}
        },
      })
      const stop = gate.drain(() => [])
      const set = (on: boolean) => {
        acting = on
        notify(on)
      }
      set(true)
      set(false)
      expect(gate.person()).toBeUndefined()
      vi.advanceTimersByTime(200)
      expect(gate.display.getSnapshot()).toBe(true)
      set(true)
      vi.advanceTimersByTime(100)
      expect(gate.display.getSnapshot()).toBe(true)
      set(false)
      vi.advanceTimersByTime(250)
      expect(gate.display.getSnapshot()).toBe(false)
      stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it("drains connected runners concurrently, ignoring a runner only while it is down", async () => {
    let drain!: () => Promise<void>
    const gate = computerInput({
      onComputerDrain: (callback) => {
        drain = callback
        return () => {}
      },
    })
    const connected = { state: "connected", epoch: "one" } as const
    const dropped = new WireError("DISCONNECTED")
    let drop!: (error: Error) => void
    const slow = new Promise<void>((_, reject) => {
      drop = reject
    })
    const first = { status: connected, settings: { get: vi.fn<() => Promise<void>>(() => slow) } }
    const second: { status: Runner["status"]; settings: { get: () => Promise<void> } } = {
      status: connected,
      settings: { get: vi.fn<() => Promise<void>>(async () => {}) },
    }
    const offline = {
      status: { state: "closed" } as const,
      settings: { get: vi.fn<() => Promise<void>>(async () => {}) },
    }
    const stop = gate.drain(() => [first, offline, second])
    const done = drain()
    expect(first.settings.get).toHaveBeenCalledOnce()
    expect(second.settings.get).toHaveBeenCalledOnce()
    expect(offline.settings.get).not.toHaveBeenCalled()
    const disconnected = { state: "reconnecting", error: dropped } as const
    Object.assign(first, { status: disconnected })
    drop(dropped)
    await done
    second.settings.get = async () => {
      throw dropped
    }
    await expect(drain()).rejects.toBe(dropped)
    stop()
  })
})
