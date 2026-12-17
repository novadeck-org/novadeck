import type {
  MachinePoolView,
  MachineTunnel,
  PoolForgetPlan,
  TunnelChange,
  TunnelView,
} from "@novadeck/core/machine-links"
import { createStore } from "@novadeck/core/store"
import { render, type Rendered } from "@novadeck/test-kit/render"
import { act, createElement } from "react"
import { afterEach, vi } from "vitest"

import { describe, eventually, expect, it } from "../test"
import { Tunnel, useTunnel } from "./Tunnel"
import {
  canPair,
  forgetDescription,
  forgotText,
  promiseText,
  leftText,
  relayChangeQuestion,
  relayProblem,
  sameRelay,
  secretProblem,
  tunnelStatusText,
  tunnelTrouble,
} from "./tunnel-words"
import { qrPath } from "./TunnelQr"

// Preferences > Machines > Connect a device: a phone reaching this computer through a relay.

vi.hoisted(() => {
  HTMLElement.prototype.scrollTo ??= () => {}
  HTMLElement.prototype.scrollIntoView ??= () => {}
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
})

const mounted: Rendered[] = []
afterEach(() => {
  mounted.splice(0).forEach((page) => page.unmount())
  vi.restoreAllMocks()
})

const off: TunnelView = {
  enabled: false,
  relay: null,
  relayAddress: "https://novadeck.link",
  secret: false,
  connected: false,
  relayState: "unknown",
  mode: null,
  binding: null,
  library: "present",
  phones: 0,
  origin: null,
}

const on: TunnelView = {
  ...off,
  enabled: true,
  connected: true,
  relayState: "ok",
  mode: "open",
  phones: 2,
  origin: "https://k3vq7mxd2pbn4ryt6wfh5jcg2a.novadeck.link",
}

const own: TunnelView = {
  ...on,
  relay: "https://relay.example.com",
  relayAddress: "https://relay.example.com",
  mode: "owner",
  binding: "this",
  secret: true,
  origin: "https://relay.example.com",
}

const link = "https://k3vq7mxd2pbn4ryt6wfh5jcg2a.novadeck.link/#t1.key.K7QM-2D9X-PR4T-HV8N"

// A tunnel that takes every change, or fails as `refused` says; its calls are kept.
const fakeTunnel = (first: TunnelView, refused?: string) => {
  const changes: TunnelChange[] = []
  const calls: string[] = []
  const view = createStore<TunnelView | "none" | null>(first)
  const current = (): TunnelView => view.getSnapshot() as TunnelView
  let follows = 0
  const holds: boolean[] = []
  const tunnel: MachineTunnel = {
    view,
    pairing: async (active) => {
      holds.push(active)
      const now = current()
      if (active && !now.enabled) view.update(() => ({ ...on, phones: now.phones }))
      if (!active && !now.phones) view.update(() => off)
    },
    follow: () => {
      follows += 1
      return () => (follows -= 1)
    },
    set: async (change) => {
      changes.push(change)
      if (refused) throw new Error(refused)
      const { reason: _reason, ...rest } = current()
      view.update(() => ({
        ...(change.rebind ? rest : current()),
        ...(change.enabled !== undefined && { enabled: change.enabled }),
        ...(change.relay !== undefined && {
          relay: change.relay,
          relayAddress: change.relay ?? "https://novadeck.link",
          phones: 0,
        }),
        ...(change.secret !== undefined && { secret: change.secret !== null }),
        ...(change.rebind && { binding: "this" as const }),
      }))
    },
    invite: async () => {
      calls.push("invite")
      if (refused) throw new Error(refused)
      return { url: link, expiresAt: Date.now() + 10 * 60_000 }
    },
    forget: async () => {
      calls.push("forget")
      const phones = current().phones
      view.update(() => ({ ...current(), phones: 0 }))
      return { phones }
    },
  }
  return { tunnel, view, changes, calls, holds, follows: () => follows }
}

// The section as Preferences shows it: following the tunnel while it shows.
const Host = ({
  tunnel,
  host,
}: {
  readonly tunnel: MachineTunnel
  readonly host: boolean
}): React.JSX.Element | null => {
  const view = useTunnel(tunnel)
  return view === null || view === "none" ? null : createElement(Tunnel, { tunnel, view, host })
}

const show = (tunnel: MachineTunnel, host = false): void => {
  mounted.push(render(createElement(Host, { tunnel, host })))
}

const text = (): string => document.body.textContent ?? ""
const button = (name: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (each) => each.textContent?.trim() === name,
  )
  if (!found) throw new Error(`No button "${name}" in: ${text()}`)
  return found
}
const hasButton = (name: string): boolean =>
  [...document.querySelectorAll("button")].some((each) => each.textContent?.trim() === name)
const press = (name: string): void => act(() => button(name).click())
const field = (label: string): HTMLInputElement =>
  document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
const type = (label: string, value: string): void =>
  act(() => {
    const input = field(label)
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value)
    input.dispatchEvent(new Event("input", { bubbles: true }))
  })
const picker = (): HTMLButtonElement | null => document.querySelector('[role="combobox"]')
const select = async (label: string): Promise<void> => {
  act(() => picker()!.click())
  const item = () =>
    [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(
      (el) => el.textContent?.trim() === label,
    )
  await eventually(() => expect(item()).toBeDefined())
  await act(async () => {
    item()!.click()
    await Promise.resolve()
  })
}
const pair = (): void => press("Show QR code and link")
const close = (): void =>
  act(() => document.querySelector<HTMLButtonElement>('[aria-label="Close pairing"]')!.click())

describe("Connect a device: its words", () => {
  it("says connected, through the relay in use", () => {
    expect(tunnelStatusText(on)).toBe("Connected through Novadeck's relay.")
    expect(tunnelStatusText(own)).toBe("Connected through relay.example.com.")
    expect(tunnelStatusText(off)).toBeNull()
    // With no phone yet, it claims none.
    expect(tunnelStatusText({ ...on, phones: 0 })).toBe("Connected through Novadeck's relay.")
  })

  it("says whose relay isn't set up", () => {
    expect(tunnelStatusText({ ...own, reason: "unconfigured" })).toBe(
      "Set the same secret on your relay and here.",
    )
    expect(tunnelStatusText({ ...on, reason: "unconfigured" })).toBe(
      "Novadeck's relay is unavailable. Try pairing later.",
    )
  })

  it("names the relay's host in the promise, and claims nothing of who runs it", () => {
    expect(promiseText(null)).toContain("You can run your own relay.")
    expect(promiseText("https://relay.example.com")).toContain(
      "relay.example.com serves the page you open.",
    )
  })

  it("lets a reason win over connected, and offers no pairing then", () => {
    for (const reason of [
      "paused",
      "full",
      "slot-full",
      "limits",
      "update-relay",
      "update-novadeck",
    ] as const) {
      const view = { ...on, reason }
      expect(tunnelStatusText(view)).not.toContain("Connected")
      expect(canPair(view)).toBe(false)
      expect(tunnelTrouble(view)).toBe(true)
    }
    expect(canPair(on)).toBe(true)
  })

  it("says a paused relay from a runner at 46 by its state alone", () => {
    const paused = { ...on, relayState: "paused" as const }
    expect(tunnelStatusText(paused)).toBe("The relay is paused. Paired devices can't connect.")
    expect(canPair(paused)).toBe(false)
  })

  it("distinguishes an address at its host limit from a relay taking no new addresses", () => {
    expect(tunnelStatusText({ ...on, reason: "full" })).toBe(
      "The relay is full. Novadeck tries again in an hour.",
    )
    expect(tunnelStatusText({ ...on, reason: "slot-full" })).toBe(
      "This address has no room for another computer. Novadeck tries again in an hour.",
    )
  })

  it("pairs through v1 and withholds pairing for an unknown relay protocol", () => {
    expect(canPair({ ...on, relayProtocol: "v1" })).toBe(true)
    const unknown = { ...on, relayProtocol: "unknown" as const }
    expect(canPair(unknown)).toBe(false)
    expect(tunnelStatusText(unknown)).toContain("relay needs an update")
    expect(tunnelTrouble(unknown)).toBe(true)
  })

  it("says the library is missing whether the tunnel is on or off", () => {
    const missing = { ...off, library: "missing" as const, reason: "no-library" as const }
    expect(tunnelStatusText(missing)).toContain("This build lacks the tunnel library")
    expect(tunnelStatusText({ ...missing, enabled: true })).toContain(
      "Install a release of Novadeck",
    )
    expect(tunnelTrouble(missing)).toBe(true)
  })

  it("says whose relay needs the update", () => {
    expect(tunnelStatusText({ ...on, reason: "update-relay" })).toContain("Novadeck's relay")
    expect(tunnelStatusText({ ...own, reason: "update-relay" })).toContain("Your relay")
    expect(tunnelStatusText({ ...on, reason: "update-novadeck" })).toBe(
      "Update Novadeck to pair devices through this relay.",
    )
  })

  it("keeps the runner's words for a refusal, and says connecting while none came", () => {
    expect(
      tunnelStatusText({ ...on, connected: false, reason: "refused", problem: "No (418)." }),
    ).toBe("No (418).")
    expect(tunnelStatusText({ ...on, connected: false })).toBe("Connecting to the relay.")
    expect(tunnelStatusText({ ...on, connected: false, problem: "Something." })).toBe("Something.")
    // Out of reach for now isn't trouble to fix.
    expect(tunnelTrouble({ ...on, connected: false, reason: "unreachable" })).toBe(false)
    expect(tunnelTrouble({ ...on, connected: false, reason: "reconnecting" })).toBe(false)
  })

  it("counts the phones a change signs out", () => {
    expect(relayChangeQuestion(1, "relay.example.com")).toBe(
      "1 device signs out once this computer connects to relay.example.com. Pair it again with a new code.",
    )
    expect(relayChangeQuestion(3, "Novadeck's relay")).toContain("3 devices sign out")
    expect(forgetDescription(0)).toContain("No devices paired")
    expect(forgetDescription(1)).toContain("1 device")
    expect(forgetDescription(4)).toContain("4 devices")
    expect(forgetDescription(4)).toContain("new keys and a new relay address")
    expect(forgetDescription(4, false)).toContain("move the relay to a new address")
    expect(forgetDescription(4)).not.toContain("move the relay")
  })

  it("describes shared Forget across all machines while preserving the standalone result", () => {
    expect(forgotText(2, true)).toBe(
      "2 devices signed out on all your machines. Pair them again with a new code.",
    )
    expect(forgotText(1, true)).toBe(
      "1 device signed out on all your machines. Pair it again with a new code.",
    )
    expect(forgotText(0, true)).toBe("Keys replaced on all your machines. No devices were paired.")
    expect(forgotText(2)).toBe("2 devices signed out. Pair them again with a new code.")
  })

  it("checks a relay's address and secret as the relay takes them", () => {
    expect(relayProblem("https://relay.example.com")).toBeNull()
    expect(relayProblem("http://relay.example.com")).toBe("Start the relay address with https://.")
    expect(relayProblem("relay")).toContain("isn't an address")
    expect(secretProblem("x".repeat(31))).toContain("at least 32")
    expect(secretProblem("x".repeat(32))).toBeNull()
    // Where it's set trims the end, so it could never match.
    expect(secretProblem(`${"x".repeat(32)} `)).toContain("can't end in a space or a new line")
    expect(secretProblem(`${"x".repeat(32)}\n`)).toContain("can't end in a space or a new line")
    expect(secretProblem("é".repeat(129))).toContain("at most 256")
  })

  it("says a new secret is on its way while the relay still admits this computer", () => {
    const pending = { ...own, reason: "secret" as const }
    expect(tunnelStatusText(pending)).toBe(
      "The new secret isn't active yet. This can take a few minutes.",
    )
    expect(tunnelTrouble(pending)).toBe(false)
    expect(canPair(pending)).toBe(false)
    const wrong = { ...pending, connected: false }
    expect(tunnelStatusText(wrong)).toContain("Check it's the one set on the relay")
    expect(tunnelTrouble(wrong)).toBe(true)
  })

  it("takes a relay as the runner keeps it, by its origin", () => {
    expect(sameRelay("https://Relay.example.com/", "https://relay.example.com")).toBe(true)
    expect(sameRelay(" https://relay.example.com ", "https://relay.example.com")).toBe(true)
    expect(sameRelay("https://other.example.com", "https://relay.example.com")).toBe(false)
    expect(sameRelay(null, "https://relay.example.com")).toBe(false)
    expect(sameRelay(null, null)).toBe(true)
  })

  it("counts down in minutes and seconds", () => {
    expect(leftText(10 * 60_000)).toBe("10:00")
    expect(leftText(61_500)).toBe("1:02")
    expect(leftText(-5)).toBe("0:00")
  })

  it("draws each dark module of a QR code once", () => {
    expect(
      qrPath([
        [true, false],
        [false, true],
      ]),
    ).toBe("M0 0h1v1h-1zM1 1h1v1h-1z")
  })
})

describe("Connect a device", () => {
  it("follows the tunnel while it shows, and stops after", () => {
    const { tunnel, follows } = fakeTunnel(off)
    show(tunnel)
    expect(follows()).toBe(1)
    mounted.splice(0).forEach((page) => page.unmount())
    expect(follows()).toBe(0)
  })

  it("opens without a switch or relay, and releases a temporary connection on dismissal", async () => {
    const { tunnel, holds, view } = fakeTunnel(off)
    show(tunnel, true)
    expect(text()).toContain("Pair a phone or laptop")
    expect(picker()).toBeNull()
    expect(document.querySelector('[role="switch"]')).toBeNull()
    expect(holds).toEqual([])
    pair()
    await eventually(() => expect(text()).toContain(link))
    expect(holds).toEqual([true])
    expect(text()).toContain("Keep Novadeck open")
    expect(hasButton("Use my own relay")).toBe(true)
    close()
    await eventually(() => expect(holds).toEqual([true, false]))
    expect(view.getSnapshot()).toEqual(off)
    expect(picker()).toBeNull()
  })

  it("waits for admission before generating a code and releases it on unmount", async () => {
    const { tunnel, view, calls } = fakeTunnel({ ...on, phones: 0, connected: false })
    const pairing = vi.fn<MachineTunnel["pairing"]>(tunnel.pairing)
    show({ ...tunnel, pairing })
    pair()
    await eventually(() => expect(pairing).toHaveBeenCalledWith(true))
    expect(calls).toEqual([])
    act(() => view.update(() => ({ ...on, phones: 0 })))
    await eventually(() => expect(text()).toContain(link))
    mounted.pop()!.unmount()
    expect(pairing).toHaveBeenLastCalledWith(false)
  })

  it("offers a relay inline only while a device is paired", async () => {
    const { tunnel, view, holds } = fakeTunnel(off)
    show(tunnel)
    pair()
    await eventually(() => expect(text()).toContain(link))
    act(() => view.update(() => ({ ...on, phones: 1 })))
    await eventually(() => expect(text()).not.toContain(link))
    expect(holds).toEqual([true, false])
    expect(picker()?.closest(".settings-row")?.textContent).toContain("1 device paired via")
    expect(picker()?.textContent).toContain("Novadeck's relay")
    expect(document.querySelectorAll(".settings-row")).toHaveLength(1)
    act(() => view.update(() => off))
    expect(picker()).toBeNull()
  })

  it("can't be turned on by a build with no library, and says why", () => {
    show(fakeTunnel({ ...off, library: "missing", reason: "no-library" }).tunnel)
    expect(button("Show QR code and link").disabled).toBe(true)
    expect(text()).toContain("lacks the tunnel library")
    expect(picker()).toBeNull()
  })

  it("keeps the relay privacy details available in the pairing dialog", async () => {
    show(fakeTunnel(off).tunnel)
    pair()
    await eventually(() => expect(text()).toContain(link))
    const details = document.querySelector("details")!
    expect(details.open).toBe(false)
    act(() => details.querySelector("summary")!.click())
    expect(details.open).toBe(true)
    expect(details.textContent).toContain("IP addresses, traffic sizes and timing")
    expect(details.textContent).toContain("even when they're offline")
    expect(details.textContent).toContain("which machines share access")
  })

  it("removes a shown code when this address fills, and preserves the capacity warning", async () => {
    const { tunnel, view } = fakeTunnel(on)
    show(tunnel)
    pair()
    await eventually(() => expect(text()).toContain(link))
    act(() => view.update(() => ({ ...on, reason: "slot-full" })))
    await eventually(() => expect(text()).not.toContain(link))
    expect(text()).not.toContain(link)
    expect(text()).toContain("This address has no room for another computer")
  })

  it("pairs a phone: a QR code, its link, its time left, the promise; gone once a phone pairs", async () => {
    const now = Date.now()
    const clock = vi.spyOn(Date, "now").mockReturnValue(now)
    const { tunnel, view, calls } = fakeTunnel(on)
    show(tunnel)
    expect(text()).toContain("2 devices paired via")
    pair()
    await eventually(() => expect(text()).toContain("One use. Expires in 10:00"))
    expect(calls).toEqual(["invite"])
    expect(text()).toContain(link)
    // The link is read whole: broken anywhere, not scrolled.
    expect(document.querySelector('[aria-label="Pairing link"]')!.hasAttribute("data-wrap")).toBe(
      true,
    )
    expect(text()).toContain("Its operator could change that page")
    expect(text()).toContain("access to your machines and terminals")
    expect(text()).toContain("You can run your own relay.")
    expect(text()).toContain("Keep this link private.")
    await eventually(() =>
      expect(
        document.querySelector('[role="img"][aria-label="QR code to pair a device"]'),
      ).not.toBeNull(),
    )
    clock.mockReturnValue(now + 61_000)
    await eventually(() => expect(text()).toContain("One use. Expires in 8:59"))
    // The ticking line isn't announced each second.
    expect(
      [...document.querySelectorAll('[role="status"]')].some((each) =>
        each.textContent?.includes("One use"),
      ),
    ).toBe(false)
    act(() => view.update(() => ({ ...on, phones: 3 })))
    await eventually(() => expect(text()).toContain("3 devices paired via"))
    expect(text()).not.toContain(link)
  })

  it("replaces a revoked pairing code on readmission at the same address", async () => {
    const { tunnel, view, holds } = fakeTunnel(on)
    const invite = vi.fn<MachineTunnel["invite"]>(tunnel.invite).mockResolvedValueOnce({
      url: "https://relay.example/old-code",
      expiresAt: Date.now() + 600_000,
    })
    show({ ...tunnel, invite })
    pair()
    await eventually(() => expect(text()).toContain("old-code"))
    act(() => view.update(() => ({ ...on, connected: false, reason: "reconnecting" })))
    expect(text()).not.toContain("old-code")
    act(() => view.update(() => on))
    await eventually(() => expect(text()).toContain(link))
    expect(invite).toHaveBeenCalledTimes(2)
    expect(holds).toEqual([true])
  })

  it("puts a code away once this computer has a new address", async () => {
    const { tunnel, view } = fakeTunnel(on)
    show(tunnel)
    pair()
    await eventually(() => expect(text()).toContain(link))
    act(() =>
      view.update(() => ({
        ...on,
        phones: 0,
        origin: "https://u7zt2nqe4xkd6mbr3vfa5hyp4c.novadeck.link",
      })),
    )
    await eventually(() => expect(text()).not.toContain(link))
    expect(hasButton("Show QR code and link")).toBe(true)
  })

  it("keeps the same relay connection while replacing an unused code", async () => {
    const { tunnel, calls, holds } = fakeTunnel(off)
    show(tunnel)
    pair()
    await eventually(() => expect(text()).toContain(link))
    press("New code")
    await eventually(() => expect(calls).toEqual(["invite", "invite"]))
    expect(holds).toEqual([true])
    close()
    expect(holds).toEqual([true, false])
  })

  it("says a code ran out, and makes a new one", async () => {
    const now = Date.now()
    const clock = vi.spyOn(Date, "now").mockReturnValue(now)
    const { tunnel, calls } = fakeTunnel(on)
    show(tunnel)
    pair()
    await eventually(() => expect(text()).toContain("One use"))
    clock.mockReturnValue(now + 601_000)
    await eventually(() => expect(text()).toContain("This code expired."))
    expect(text()).not.toContain(link)
    press("New code")
    await eventually(() => expect(calls).toEqual(["invite", "invite"]))
    await eventually(() => expect(text()).toContain("One use. Expires in 10:00"))
  })

  it("names the custom relay beside the pairing code", async () => {
    const { tunnel } = fakeTunnel(own)
    show(tunnel)
    pair()
    await eventually(() => expect(text()).toContain("relay.example.com serves the page you open."))
    expect(text()).not.toContain("run your own relay")
  })

  it("offers no pairing while the relay is paused", () => {
    const { tunnel } = fakeTunnel({ ...on, relayState: "paused", reason: "paused" })
    show(tunnel)
    expect(text()).not.toContain(link)
    expect(text()).toContain("The relay is paused")
  })

  it("asks before a relay change signs devices out, and keeps the relay on cancel", async () => {
    const { tunnel, changes } = fakeTunnel(own)
    show(tunnel)
    await select("Novadeck's relay")
    await eventually(() => expect(text()).toContain("Switch relays?"))
    expect(text()).toContain("2 devices sign out once this computer connects to Novadeck's relay")
    press("Cancel")
    await eventually(() => expect(text()).not.toContain("Switch relays?"))
    expect(changes).toEqual([])
    await select("Novadeck's relay")
    await eventually(() => expect(text()).toContain("Switch relays?"))
    press("Switch")
    // Your relay's secret goes with it: Novadeck's relay never gets it.
    await eventually(() => expect(changes).toEqual([{ relay: null, secret: null }]))
  })

  it("leaves the previous relay selected if switching fails", async () => {
    const { tunnel, changes } = fakeTunnel(own, "Novadeck can't reach the relay.")
    show(tunnel)
    await select("Novadeck's relay")
    await eventually(() => expect(hasButton("Switch")).toBe(true))
    press("Switch")
    await eventually(() => expect(text()).toContain("Novadeck can't reach the relay."))
    expect(picker()?.textContent).toContain("relay.example.com")
    expect(changes).toHaveLength(1)
  })

  it("asks nothing where the address typed is the relay kept, written otherwise", async () => {
    const { tunnel, changes } = fakeTunnel(own)
    show(tunnel)
    await select("Edit relay")
    type("Your relay's address", "https://Relay.example.com/")
    expect(hasButton("Save")).toBe(false)
    expect(changes).toEqual([])
  })

  it("sets your own relay with its secret, and asks nothing where no phone is paired", async () => {
    const { tunnel, changes } = fakeTunnel({ ...on, phones: 0 })
    show(tunnel)
    pair()
    await eventually(() => expect(hasButton("Use my own relay")).toBe(true))
    press("Use my own relay")
    await eventually(() => expect(field("Your relay's address")).not.toBeNull())
    // Nothing typed yet, nothing to save.
    expect(hasButton("Save")).toBe(false)
    type("Your relay's address", "https://relay.example.com")
    type("Your relay's secret", "short")
    press("Save")
    expect(text()).toContain("at least 32 bytes")
    expect(changes).toEqual([])
    type("Your relay's secret", "s".repeat(40))
    press("Save")
    await eventually(() =>
      expect(changes).toEqual([{ relay: "https://relay.example.com", secret: "s".repeat(40) }]),
    )
    expect(text()).not.toContain("Switch relays?")
  })

  it("keeps a kept secret where only the address is the same, and never shows it", async () => {
    const { tunnel, changes } = fakeTunnel(own)
    show(tunnel)
    await select("Edit relay")
    expect(field("Your relay's secret").value).toBe("")
    expect(field("Your relay's secret").type).toBe("password")
    expect(field("Your relay's secret").placeholder).toContain("Saved")
    type("Your relay's secret", "n".repeat(33))
    press("Save")
    await eventually(() => expect(changes).toEqual([{ secret: "n".repeat(33) }]))
  })

  it("forgets every phone after asking, with how many, and says what it did", async () => {
    const { tunnel, calls } = fakeTunnel(on)
    show(tunnel)
    await select("Forget paired devices")
    await eventually(() => expect(text()).toContain("Forget paired devices?"))
    expect(text()).toContain("This signs out 2 devices. Pairing codes expire")
    expect(text()).not.toContain("hacked")
    const confirm = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button'),
    ].findLast((each) => each.textContent === "Forget paired devices")!
    act(() => confirm.click())
    await eventually(() => expect(calls).toEqual(["forget"]))
    await eventually(() => expect(text()).toContain("2 devices signed out."))
  })

  it("says, on a one-computer relay only, that a hacked computer calls for a new address too", async () => {
    show(fakeTunnel(own).tunnel)
    await select("Forget paired devices")
    await eventually(() => expect(text()).toContain("Forget paired devices?"))
    expect(text()).toContain("This signs out 2 devices. Pairing codes expire")
    expect(text()).toContain("move the relay to a new address")
  })

  it("offers no forgetting before the tunnel was ever on", () => {
    show(fakeTunnel(off).tunnel)
    expect(hasButton("Forget paired devices")).toBe(false)
  })

  it("takes a relay over from another computer after asking, with no phone count", async () => {
    const { tunnel, changes } = fakeTunnel({
      ...own,
      connected: false,
      binding: "other",
      reason: "other-computer",
    })
    show(tunnel)
    expect(text()).toContain("This relay serves another computer")
    press("Take over")
    await eventually(() => expect(text()).toContain("Take this relay over?"))
    expect(text()).toContain("Paired devices lose access to the other computer")
    expect(text()).toContain("change the relay secret and address before taking over")
    expect(document.querySelector('[role="alertdialog"]')?.textContent).not.toMatch(/\d devices?/)
    const confirm = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button'),
    ].findLast((each) => each.textContent === "Take over")!
    act(() => confirm.click())
    await eventually(() => expect(changes).toEqual([{ rebind: true }]))
  })

  it("says what failed, in the runner's words", async () => {
    const { tunnel } = fakeTunnel(on, "Novadeck can't reach the relay.")
    show(tunnel)
    pair()
    await eventually(() => expect(text()).toContain("Novadeck can't reach the relay."))
    expect(document.querySelector('[role="alert"]')).not.toBeNull()
  })
})

const refs = ["laptop", "server", "vps", "home-pc"].map((name, index) => ({
  id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
  name,
}))
const machines: MachinePoolView = {
  self: refs[0]!,
  members: refs.map((runner) => ({
    runner,
    direct: runner.id !== refs[3]!.id,
    pool: "ready",
    ...(runner.id === refs[3]!.id && { through: refs[1]!.id }),
  })),
  confirmations: [],
}
const groupTunnel = () => {
  const legacy = fakeTunnel(on)
  const pool = createStore<MachinePoolView | null>(machines)
  const preview = (exclude: readonly string[], tx = "shown-preview"): PoolForgetPlan => ({
    tx,
    keep: refs.slice(0, 3).filter((runner) => !exclude.includes(runner.id)),
    excluded: refs.filter((runner) => exclude.includes(runner.id)),
    away: refs.slice(3).filter((runner) => !exclude.includes(runner.id)),
  })
  const forgetPlan = vi.fn<(exclude: readonly string[]) => Promise<PoolForgetPlan>>(
    async (exclude) => preview(exclude),
  )
  const forgetPool = vi.fn<(tx: string) => Promise<{ phones: number }>>(async () => ({ phones: 2 }))
  const tunnel: MachineTunnel = { ...legacy.tunnel, pool, forgetPlan, forgetPool }
  return { ...legacy, tunnel, pool, forgetPlan, forgetPool, preview }
}
const leaveOut = (name: string): HTMLInputElement =>
  document.querySelector<HTMLInputElement>(
    `input[type="checkbox"][aria-label^="Leave out ${name} ("]`,
  )!

describe("Forget paired devices on the shared machines", () => {
  it("previews every affected machine, keeps away machines visible and submits only the displayed transaction", async () => {
    const app = groupTunnel()
    const stop = vi.fn<() => void>()
    const follow = vi.fn<() => () => void>(() => stop)
    show({ ...app.tunnel, pool: { ...app.pool, follow } })
    expect(follow).not.toHaveBeenCalled()
    await select("Forget paired devices")
    expect(follow).toHaveBeenCalledOnce()
    await eventually(() => expect(button("Forget").disabled).toBe(false))
    expect(app.forgetPlan).toHaveBeenCalledWith([])
    expect(text()).toContain("Your machines get a new relay address")
    expect(text()).toContain("This computer")
    expect(text()).toContain("Away · gets unlinked")
    expect(text()).toContain("home-pc")
    expect(leaveOut("home-pc")).toBeNull()
    expect(leaveOut("laptop")).toBeNull()
    expect(text()).toContain("You can link them again later.")
    expect(text()).not.toContain("Paired devices can stay signed in on machines left out")
    act(() => leaveOut("vps").click())
    await eventually(() => expect(app.forgetPlan).toHaveBeenLastCalledWith([refs[2]!.id]))
    await eventually(() => expect(button("Forget").disabled).toBe(false))
    expect(text()).toContain("Gets unlinked")
    press("Forget")
    await eventually(() => expect(app.forgetPool).toHaveBeenCalledWith("shown-preview"))
    expect(app.calls).toEqual([])
    await eventually(() => expect(text()).toContain("2 devices signed out on all your machines"))
    expect(stop).toHaveBeenCalledOnce()
  })

  it("ignores out-of-order previews and cannot confirm the previous selection", async () => {
    const app = groupTunnel()
    const waiting: { exclude: readonly string[]; resolve: (plan: PoolForgetPlan) => void }[] = []
    app.forgetPlan.mockImplementation(
      (exclude) => new Promise((resolve) => waiting.push({ exclude, resolve })),
    )
    show(app.tunnel)
    await select("Forget paired devices")
    await eventually(() => expect(waiting).toHaveLength(1))
    await act(async () => waiting[0]!.resolve(app.preview([], "initial")))
    act(() => leaveOut("vps").click())
    expect(button("Forget").disabled).toBe(true)
    await eventually(() => expect(waiting).toHaveLength(2))
    act(() => leaveOut("server").click())
    await eventually(() => expect(waiting).toHaveLength(3))
    const selection = [refs[1]!.id, refs[2]!.id]
    await act(async () => waiting[2]!.resolve(app.preview(selection, "newest")))
    await act(async () => waiting[1]!.resolve(app.preview([refs[2]!.id], "superseded")))
    press("Forget")
    await eventually(() => expect(app.forgetPool).toHaveBeenCalledWith("newest"))
    expect(app.forgetPool).toHaveBeenCalledOnce()
  })

  it("cancels without a change and ignores a preview that arrives after closing", async () => {
    const app = groupTunnel()
    let finish!: (plan: PoolForgetPlan) => void
    app.forgetPlan.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    show(app.tunnel)
    await select("Forget paired devices")
    await eventually(() => expect(app.forgetPlan).toHaveBeenCalledOnce())
    press("Cancel")
    await act(async () => finish(app.preview([])))
    expect(app.forgetPool).not.toHaveBeenCalled()
    expect(app.calls).toEqual([])
    expect(document.querySelector('[role="alertdialog"]')).toBeNull()
  })

  it("fails closed when the group action is unavailable or its preview is refused", async () => {
    const app = groupTunnel()
    app.forgetPlan.mockRejectedValueOnce(new Error("The route changed. Review it again."))
    show(app.tunnel)
    await select("Forget paired devices")
    await eventually(() => expect(text()).toContain("The route changed. Review it again."))
    expect(button("Forget").disabled).toBe(true)
    expect(app.calls).toEqual([])
    press("Try again")
    await eventually(() => expect(button("Forget").disabled).toBe(false))
    press("Cancel")
    mounted.splice(0).forEach((page) => page.unmount())
    const { forgetPool: _forgetPool, ...unsupported } = app.tunnel
    show(unsupported)
    await select("Forget paired devices")
    await eventually(() => expect(text()).toContain("Update Novadeck here"))
    expect(button("Forget").disabled).toBe(true)
    expect(app.calls).toEqual([])
  })

  it("requires a fresh preview and another explicit confirmation after a stale plan fails", async () => {
    const app = groupTunnel()
    app.forgetPool.mockRejectedValueOnce(new Error("This preview expired."))
    show(app.tunnel)
    await select("Forget paired devices")
    await eventually(() => expect(button("Forget").disabled).toBe(false))
    press("Forget")
    await eventually(() => expect(text()).toContain("This preview expired."))
    expect(button("Forget").disabled).toBe(true)
    expect(app.forgetPool).toHaveBeenCalledOnce()
    press("Try again")
    await eventually(() => expect(button("Forget").disabled).toBe(false))
    expect(app.forgetPool).toHaveBeenCalledOnce()
    press("Forget")
    await eventually(() => expect(app.forgetPool).toHaveBeenCalledTimes(2))
    expect(app.calls).toEqual([])
  })

  it("keeps the old Forget available when the pool stream has no view", async () => {
    const app = groupTunnel()
    app.pool.update(() => null)
    show({
      ...app.tunnel,
      forget: async () => ({ ...(await app.tunnel.forget()), shared: true as const }),
    })
    expect(picker()?.disabled).toBe(false)
    await select("Forget paired devices")
    await eventually(() => expect(text()).toContain("This signs out 2 devices"))
    const confirm = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button'),
    ].findLast((each) => each.textContent === "Forget paired devices")!
    act(() => confirm.click())
    await eventually(() => expect(app.calls).toEqual(["forget"]))
    await eventually(() => expect(text()).toContain("2 devices signed out on all your machines."))
    expect(app.forgetPlan).not.toHaveBeenCalled()
    expect(app.forgetPool).not.toHaveBeenCalled()
  })

  it("distinguishes an omitted old machine from one that is away", async () => {
    const app = groupTunnel()
    app.pool.update(() => ({
      ...machines,
      members: machines.members.map((member) =>
        member.runner.id === refs[3]!.id
          ? { ...member, pool: "outdated", blocking: member.runner }
          : member,
      ),
    }))
    show(app.tunnel)
    await select("Forget paired devices")
    await eventually(() => expect(text()).toContain("Needs an update · gets unlinked"))
    expect(text()).not.toContain("Away · gets unlinked")
    expect(leaveOut("home-pc")).toBeNull()
    expect(button("Forget").disabled).toBe(false)
  })

  it("does not call an indirectly blocked machine itself too old", async () => {
    const app = groupTunnel()
    app.pool.update(() => ({
      ...machines,
      members: machines.members.map((member) =>
        member.runner.id === refs[3]!.id
          ? { ...member, pool: "outdated", blocking: refs[1]! }
          : member,
      ),
    }))
    show(app.tunnel)
    await select("Forget paired devices")
    await eventually(() => expect(text()).toContain("Away · gets unlinked"))
    expect(text()).not.toContain("Needs an update · gets unlinked")
  })

  it("rechecks a legacy confirmation when a shared group appears", async () => {
    const app = groupTunnel()
    app.pool.update(() => null)
    show(app.tunnel)
    expect(picker()?.disabled).toBe(false)
    await select("Forget paired devices")
    await eventually(() => expect(text()).toContain("This signs out 2 devices"))
    act(() => app.pool.update(() => machines))
    const confirm = [
      ...document.querySelectorAll<HTMLButtonElement>('[role="alertdialog"] button'),
    ].findLast((each) => each.textContent === "Forget paired devices")!
    act(() => confirm.click())
    await eventually(() => expect(button("Forget").disabled).toBe(false))
    expect(app.calls).toEqual([])
    expect(app.forgetPool).not.toHaveBeenCalled()
  })
})
