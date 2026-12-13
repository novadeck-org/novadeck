import { afterEach, beforeEach } from "vitest"

import { fake, type Fake, type FakeOptions } from "../computers/fake"
import { describe, expect, it } from "../test"
import { copy } from "./copy"
import { pasteSlot, type Platform } from "./render"
import { startShell, type Shell } from "./shell"

const pool = { id: "p", state: "paired" } as const

let root: HTMLElement
let shell: Shell | undefined

beforeEach(() => {
  root = document.createElement("main")
  document.body.append(root)
})

afterEach(async () => {
  await shell?.stop()
  shell = undefined
  root.remove()
})

const start = async (options: FakeOptions = {}, platform: Platform = "android"): Promise<Fake> => {
  const computers = fake(options)
  shell = await startShell({ root, computers, platform })
  return computers
}

/** Lets the promises a tap started run to their end: a timer fires after every one queued. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

const tap = async (label: string): Promise<void> => {
  const found = [...root.querySelectorAll("button")].find(
    (each) => each.textContent === label || each.getAttribute("aria-label") === label,
  )
  if (!found) throw new Error(`No button "${label}" in: ${root.textContent}`)
  found.click()
  await settle()
}

const texts = (selector: string): string[] =>
  [...root.querySelectorAll(selector)].map((each) => each.textContent ?? "")

describe("Pair", () => {
  it("opens on Scan and Paste and passes nothing to either native call", async () => {
    const phone = await start()
    expect(root.textContent).toContain(copy.title)
    expect(texts("button")).toEqual(["Scan", "Paste"])
    phone.endNextAdd({ outcome: "cancelled" })
    await tap("Scan")
    await tap("Paste")
    expect(phone.calls).toEqual(["list", "scan", "paste"])
    expect(root.dataset.screen).toBe("opening")
  })

  it("keeps a failure that arrives before Paste returns its new row id", async () => {
    const phone = await start()
    phone.paste = async () => {
      phone.raise("failed", { id: pool.id, kind: "load" })
      return { outcome: "opened", id: pool.id }
    }
    await tap("Paste")
    expect(root.textContent).toContain(copy.load)
  })

  it("uses the system Paste slot on iOS, removing it when the page opens", async () => {
    const phone = await start({}, "ios")
    expect(root.querySelector("[" + pasteSlot + "]")).not.toBeNull()
    expect(phone.pasteRect()).not.toBeNull()
    phone.raise("added", { outcome: "opened", id: pool.id })
    expect(phone.pasteRect()).toBeNull()
    expect(root.textContent).toBe("")
  })

  it("asks for another link if this one failed", async () => {
    const phone = await start()
    phone.endNextAdd({ outcome: "refused", why: "notALink" })
    await tap("Paste")
    expect(root.textContent).toContain("isn’t a pairing link")
    phone.endNextAdd({ outcome: "refused", why: "noCamera" })
    await tap("Scan")
    expect(root.textContent).toContain("camera")
    await tap("Paste")
    phone.raise("closed", { id: "demo-pool", why: "unpaired" })
    expect(root.textContent).toContain(copy.failed)
  })

  it("shows a refused host as text and never hands off a link on Android", async () => {
    const phone = await start()
    phone.endNextAdd({ outcome: "refused", why: "otherRelay", host: "<i>relay</i>" })
    await tap("Paste")
    expect(root.querySelector("i")).toBeNull()
    expect(root.textContent).toContain("<i>relay</i>")
    expect(texts("button")).not.toContain(copy.openInBrowser)
  })

  it("allows a different scan after a restored pool refused its fresh link", async () => {
    const phone = await start({ pool: { ...pool, state: "pairAgain" } })
    phone.endNextAdd({ outcome: "opened", id: pool.id })
    await tap("Scan")
    phone.raise("closed", { id: pool.id, why: "unpaired" })
    expect(root.textContent).toContain(copy.failed)
    await tap("Scan")
    expect(root.textContent).toContain(copy.replace)
    await tap("Cancel")
    expect(root.textContent).toContain(copy.restored)
    expect(texts("button")).toEqual(["Scan", "Paste"])
  })

  it("does not offer to open a restored store or a blocked WebView", async () => {
    const phone = await start({ pool: { ...pool, state: "pairAgain" } })
    expect(phone.calls).toEqual(["list"])
    expect(root.textContent).toContain(copy.restored)
    expect(texts("button")).toEqual(["Scan", "Paste"])
  })

  it.each(["locked", "updateWebView"] as const)(
    "shows only Retry when blocked by %s",
    async (blocked) => {
      const phone = await start({ pool, blocked })
      expect(texts("button")).toEqual([copy.retry])
      expect(phone.calls).toEqual(["list"])
      await tap(copy.retry)
      expect(root.dataset.screen).toBe("blocked")
    },
  )
})

describe("a paired phone", () => {
  it("goes straight to its page on launch and ignores events after stop", async () => {
    const phone = await start({ pool })
    expect(phone.calls).toEqual(["list", "open p"])
    expect(root.textContent).toBe("")
    await shell?.stop()
    phone.raise("failed", { id: pool.id, kind: "process" })
    expect(root.textContent).toBe("")
  })

  it.each(["load", "process"] as const)(
    "offers Retry, Pair and Unpair after a %s failure",
    async (kind) => {
      const phone = await start({ pool })
      phone.raise("failed", { id: pool.id, kind })
      expect(root.textContent).toContain(copy[kind])
      expect(texts("button")).toEqual([copy.retry, "Pair", "Unpair"])
      await tap(copy.retry)
      expect(phone.calls.at(-1)).toBe("open p")
    },
  )

  it.each(["moved", "revoked"] as const)(
    "returns to Pair after %s without another sign-out",
    async (why) => {
      const phone = await start({ pool })
      phone.raise("closed", { id: pool.id, why })
      expect(root.textContent).toContain(copy[why])
      expect(texts("button")).toEqual(["Scan", "Paste"])
      expect(phone.calls).toEqual(["list", "open p"])
    },
  )

  it("a link to this same pool needs no replacement", async () => {
    const phone = await start({ pool })
    phone.raise("closed", { id: pool.id, why: "pair" })
    phone.endNextAdd({ outcome: "opened", id: pool.id })
    await tap("Paste")
    expect(root.dataset.screen).toBe("opening")
    expect(phone.calls).toEqual(["list", "open p", "paste"])
  })

  it("cancelling a replacement discards the new link and reopens the original", async () => {
    const phone = await start({ pool })
    phone.raise("closed", { id: pool.id, why: "pair" })
    await tap("Paste")
    expect(root.textContent).toContain(copy.replace)
    expect(phone.backIsShells()).toBe(true)
    phone.raise("back", {})
    await settle()
    expect(phone.calls).toEqual(["list", "open p", "paste", "cancel", "list", "open p"])
    expect((await phone.list()).pool).toEqual(pool)
  })

  it("requests sign-out only once after confirmation and then opens the replacement", async () => {
    const phone = await start({ pool })
    phone.raise("closed", { id: pool.id, why: "pair" })
    await tap("Scan")
    const replace = root.querySelector<HTMLButtonElement>(".danger")!
    replace.click()
    replace.click()
    await settle()
    expect(phone.calls).toEqual(["list", "open p", "scan", "replace p", "finish"])
    expect(root.dataset.screen).toBe("opening")
  })

  it("a page asking to unpair cannot sign this phone out without confirmation", async () => {
    const phone = await start({ pool })
    phone.raise("closed", { id: pool.id, why: "unpair" })
    await tap("Cancel")
    expect((await phone.list()).pool).toEqual(pool)
    phone.raise("closed", { id: pool.id, why: "unpair" })
    await tap("Unpair")
    expect(phone.calls.slice(-2)).toEqual(["unpair p", "finish"])
    expect(texts("button")).toEqual(["Scan", "Paste"])
  })

  it("keeps an unconfirmed warning in front of a replacement until acknowledged", async () => {
    const phone = await start({ pool, told: false })
    phone.raise("failed", { id: pool.id, kind: "load" })
    await tap("Pair")
    await tap("Paste")
    await tap("Replace")
    expect(root.textContent).toContain(copy.unconfirmed)
    expect(phone.calls).not.toContain("finish")
    await tap("Continue")
    expect(root.dataset.screen).toBe("opening")
  })

  it("after a crash the warning leads to Pair, with no new link retained", async () => {
    await start({ unconfirmed: true })
    expect(root.textContent).toContain(copy.unconfirmed)
    await tap("Continue")
    expect(texts("button")).toEqual(["Scan", "Paste"])
  })
})
