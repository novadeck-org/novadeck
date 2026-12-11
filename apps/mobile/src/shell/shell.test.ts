import { afterEach, beforeEach } from "vitest"

import { computer, fake, type Fake, type FakeOptions } from "../computers/fake"
import { context, describe, expect, it } from "../test"
import { copy } from "./copy"
import { pasteSlot, type Platform } from "./render"
import { startShell, type Shell } from "./shell"

const studio = computer(1, { name: "Studio" })
const laptop = computer(2, { name: "Laptop", state: "notFinished" })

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

describe("the Computers screen", () => {
  context("with no computer", () => {
    it("says to pair one", async () => {
      await start()
      expect(root.dataset.screen).toBe("computers")
      expect(root.textContent).toContain(copy.empty)
      await tap(copy.pair)
      expect(root.dataset.screen).toBe("add")
    })
  })

  context("with computers", () => {
    it("lists each by its name and host, and marks one whose pairing isn't finished", async () => {
      await start({ computers: [studio, laptop] })
      expect(texts(".row-name")).toEqual(["Studio", "Laptop"])
      expect(texts(".row-host")).toEqual([new URL(studio.origin).host, new URL(laptop.origin).host])
      expect(texts(".row-state")).toEqual(["Not finished"])
    })

    it("opens the computer a row names", async () => {
      const computers = await start({ computers: [studio, laptop] })
      root.querySelectorAll<HTMLButtonElement>(".row-open")[1]?.click()
      await settle()
      expect(computers.calls).toContain(`open ${laptop.id}`)
    })

    it("draws a name as text, whatever it holds", async () => {
      await start({ computers: [computer(1, { name: "<img src=x onerror=alert(1)>" })] })
      expect(root.querySelector("img")).toBeNull()
      expect(texts(".row-name")).toEqual(["<img src=x onerror=alert(1)>"])
    })
  })

  context("when no computer may open", () => {
    it("says why and opens none", async () => {
      const computers = await start({ computers: [studio], blocked: "updateWebView" })
      expect(root.textContent).toContain("Android System WebView is too old")
      expect(root.querySelector<HTMLButtonElement>(".row-open")?.disabled).toBe(true)
      root.querySelector<HTMLButtonElement>(".row-open")?.click()
      await settle()
      expect(computers.calls.filter((call) => call.startsWith("open"))).toEqual([])
    })
  })

  context("when the app comes back", () => {
    it("asks for the list again", async () => {
      const computers = await start({ computers: [studio] })
      computers.put(laptop)
      document.dispatchEvent(new Event("visibilitychange"))
      await settle()
      expect(texts(".row-name")).toEqual(["Studio", "Laptop"])
    })
  })
})

describe("the Add screen", () => {
  it("warns against adding someone else's computer", async () => {
    await start()
    await tap(copy.pair)
    expect(root.textContent).toContain(
      "Only add your own computer. If someone sent you this code, don't add it.",
    )
  })

  it("hands native code no link: it reads the camera or the clipboard itself", async () => {
    const computers = await start()
    await tap(copy.pair)
    await tap(copy.paste)
    await tap(copy.add)
    await tap(copy.scan)
    expect(computers.calls.filter((call) => call === "scan" || call === "paste")).toEqual([
      "paste",
      "scan",
    ])
    expect(texts(".row-name")).toEqual(["Computer 1", "Computer 2"])
  })

  it("says a computer was added already, and lists it once", async () => {
    const computers = await start({ computers: [studio] })
    computers.endNextAdd({ outcome: "opened", id: studio.id, origin: studio.origin, already: true })
    await tap(copy.add)
    await tap(copy.paste)
    expect(root.textContent).toContain("Studio is already added.")
    expect(texts(".row-name")).toEqual(["Studio"])
  })

  it("stays put on a cancel", async () => {
    const computers = await start()
    computers.endNextAdd({ outcome: "cancelled" })
    await tap(copy.pair)
    await tap(copy.scan)
    expect(root.dataset.screen).toBe("add")
    expect(root.querySelector(".note")).toBeNull()
  })

  it("says what was wrong with a link, or with the camera", async () => {
    const computers = await start()
    await tap(copy.pair)
    computers.endNextAdd({ outcome: "refused", why: "notALink" })
    await tap(copy.paste)
    expect(texts(".note")).toEqual([
      "That isn't a Novadeck pairing link. Copy the link from your computer and paste again.",
    ])
    computers.endNextAdd({ outcome: "refused", why: "noCamera" })
    await tap(copy.scan)
    expect(texts(".note")[0]).toContain("No camera to scan with.")
  })

  it("offers the browser for a link to another relay", async () => {
    const computers = await start()
    await tap(copy.pair)
    computers.endNextAdd({ outcome: "refused", why: "otherRelay", host: "relay.example" })
    await tap(copy.paste)
    expect(texts(".note")[0]).toContain("That link is for relay.example.")
    await tap(copy.openInBrowser)
    expect(computers.calls).toContain("openInBrowser")
  })

  it("comes back with a note when a computer's loader refuses its link for good", async () => {
    const computers = await start({ computers: [studio] })
    await tap(copy.add)
    await tap(copy.paste)
    expect(texts(".row-name")).toEqual(["Studio", "Computer 2"])
    await computers.clear({ id: "computer-2" })
    computers.raise("closed", { id: "computer-2", why: "unpaired" })
    await settle()
    expect(root.dataset.screen).toBe("add")
    expect(texts(".note")).toEqual(["That link didn't work. Get a new one from your computer."])
  })

  context("on iOS", () => {
    it("leaves a slot for the system's Paste button, and removes the button with the screen", async () => {
      const computers = await start({}, "ios")
      expect(computers.calls).not.toContain("pasteControl")
      await tap(copy.pair)
      expect(root.querySelector(`[${pasteSlot}]`)).not.toBeNull()
      expect(texts("button")).not.toContain(copy.paste)
      expect(computers.pasteRect()).toEqual({ x: 0, y: 0, width: 0, height: 0 })
      await tap(copy.back)
      expect(computers.pasteRect()).toBeNull()
    })

    it("sends the slot again when the layout moves", async () => {
      const computers = await start({}, "ios")
      await tap(copy.pair)
      const before = computers.calls.length
      window.dispatchEvent(new Event("resize"))
      expect(computers.calls.slice(before)).toEqual(["pasteControl"])
    })

    it("takes the button's result as an event, since there is no call to resolve", async () => {
      const computers = await start({ computers: [studio] }, "ios")
      await tap(copy.add)
      computers.raise("added", { outcome: "refused", why: "notALink" })
      await settle()
      expect(texts(".note")[0]).toContain("That isn't a Novadeck pairing link.")
    })
  })
})

describe("the Remove screen", () => {
  it("renames the computer", async () => {
    const computers = await start({ computers: [studio] })
    await tap(copy.edit("Studio"))
    const field = root.querySelector<HTMLInputElement>("input[name=name]")!
    expect(field.value).toBe("Studio")
    field.value = "  Desk  "
    root.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }))
    await settle()
    expect(computers.calls).toContain(`rename ${studio.id}`)
    expect(root.querySelector("h1")?.textContent).toBe("Desk")
  })

  it("keeps the name when the new one is empty", async () => {
    const computers = await start({ computers: [studio] })
    await tap(copy.edit("Studio"))
    root.querySelector<HTMLInputElement>("input[name=name]")!.value = "   "
    root.querySelector("form")?.dispatchEvent(new Event("submit", { cancelable: true }))
    await settle()
    expect(computers.calls).not.toContain(`rename ${studio.id}`)
    expect(root.querySelector("h1")?.textContent).toBe("Studio")
  })

  it("asks first, and says the phone stays signed in on the computer", async () => {
    const computers = await start({ computers: [studio] })
    await tap(copy.edit("Studio"))
    await tap(copy.remove)
    expect(root.textContent).toContain("Remove Studio?")
    expect(root.textContent).toContain("That doesn't sign the phone out on the computer.")
    expect(root.textContent).toContain("Preferences > About")
    expect(computers.calls).not.toContain(`clear ${studio.id}`)
    await tap(copy.keep)
    expect(root.textContent).not.toContain("Remove Studio?")
  })

  it("removes the computer once the person confirms", async () => {
    const computers = await start({ computers: [studio, laptop] })
    await tap(copy.edit("Studio"))
    await tap(copy.remove)
    await tap(copy.remove)
    expect(computers.calls).toContain(`clear ${studio.id}`)
    expect(root.dataset.screen).toBe("computers")
    expect(texts(".row-name")).toEqual(["Laptop"])
    expect(texts(".note")).toEqual(["Studio is removed."])
  })

  it("says the data goes at the next start when the phone couldn't delete it yet", async () => {
    await start({ computers: [studio], gone: false })
    await tap(copy.edit("Studio"))
    await tap(copy.remove)
    await tap(copy.remove)
    expect(texts(".note")).toEqual([
      "Studio is removed. Its data goes the next time Novadeck starts.",
    ])
  })
})

describe("a computer's view", () => {
  it("shows a finished pairing on its row", async () => {
    const computers = await start({ computers: [laptop] })
    expect(texts(".row-state")).toEqual(["Not finished"])
    computers.put({ ...laptop, state: "paired" })
    computers.raise("paired", { id: laptop.id })
    await settle()
    expect(texts(".row-state")).toEqual([])
  })

  it("is named on the list when it couldn't load", async () => {
    const computers = await start({ computers: [studio] })
    computers.raise("failed", { id: studio.id, kind: "load" })
    await settle()
    expect(texts(".note")).toEqual([
      "Couldn't load Studio. Check your connection, and that the computer is on.",
    ])
  })
})

describe("a call native code fails", () => {
  it("says so, over the list as it is", async () => {
    const computers = await start({ computers: [studio] })
    computers.open = () => Promise.reject(new Error("no such view"))
    root.querySelector<HTMLButtonElement>(".row-open")?.click()
    await settle()
    expect(texts(".note")).toEqual(["That didn't work. Try again."])
    expect(texts(".row-name")).toEqual(["Studio"])
  })
})
