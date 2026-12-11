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

    it("asks for a fresh link when the row must pair again, since it has nothing to open", async () => {
      const computers = await start({ computers: [computer(3, { state: "pairAgain" })] })
      expect(texts(".row-state")).toEqual(["Pair again"])
      root.querySelector<HTMLButtonElement>(".row-open")?.click()
      await settle()
      expect(root.dataset.screen).toBe("add")
      expect(computers.calls.filter((call) => call.startsWith("open"))).toEqual([])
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

describe("the phone's Back", () => {
  it("is the shell's while a screen is over the list, and the phone's own on the list", async () => {
    const computers = await start({ computers: [studio] })
    expect(computers.backIsShells()).toBe(false)
    await tap(copy.add)
    expect(computers.backIsShells()).toBe(true)
    await tap(copy.back)
    expect(computers.backIsShells()).toBe(false)
    await tap(copy.edit("Studio"))
    expect(computers.backIsShells()).toBe(true)
    await tap(copy.remove)
    expect(computers.backIsShells()).toBe(true)
  })

  it("returns to the list from Add and from a computer's screen", async () => {
    const computers = await start({ computers: [studio] })
    await tap(copy.add)
    computers.raise("back", {})
    await settle()
    expect(root.dataset.screen).toBe("computers")
    expect(computers.backIsShells()).toBe(false)
    await tap(copy.edit("Studio"))
    await tap(copy.remove)
    computers.raise("back", {})
    await settle()
    expect(root.dataset.screen).toBe("computers")
    expect(texts(".row-name")).toEqual(["Studio"])
  })

  it("says the list is shown once a computer was added or the screen left by itself", async () => {
    const computers = await start()
    await tap(copy.pair)
    expect(computers.backIsShells()).toBe(true)
    await tap(copy.paste)
    expect(root.dataset.screen).toBe("computers")
    expect(computers.backIsShells()).toBe(false)
  })

  it("leaves the page's own history alone", async () => {
    const before = history.length
    const computers = await start({ computers: [studio] })
    await tap(copy.add)
    await tap(copy.back)
    await tap(copy.edit("Studio"))
    computers.raise("back", {})
    await settle()
    expect(history.length).toBe(before)
  })

  it("hands Back to the phone when the shell stops", async () => {
    const computers = await start({ computers: [studio] })
    await tap(copy.add)
    expect(computers.backIsShells()).toBe(true)
    await shell?.stop()
    expect(computers.backIsShells()).toBe(false)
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
    expect(computers.calls.filter((call) => /^(scan|paste)/.test(call))).toEqual(["paste", "scan"])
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
      "That isn't a Novadeck pairing link. Use the code or the link your computer shows.",
    ])
    computers.endNextAdd({ outcome: "refused", why: "noCamera" })
    await tap(copy.scan)
    expect(texts(".note")[0]).toContain("Novadeck can't use the camera.")
  })

  it("offers the browser for a link to another relay", async () => {
    const computers = await start({}, "web")
    await tap(copy.pair)
    computers.endNextAdd({ outcome: "refused", why: "otherRelay", host: "relay.example" })
    await tap(copy.paste)
    expect(texts(".note")[0]).toContain("That link is for relay.example.")
    await tap(copy.openInBrowser)
    expect(computers.calls).toContain("openInBrowser")
  })

  it("hands a link to nothing on Android, where the system may log it: the person opens it", async () => {
    const computers = await start({}, "android")
    await tap(copy.pair)
    computers.endNextAdd({ outcome: "refused", why: "otherRelay", host: "relay.example" })
    await tap(copy.paste)
    expect(texts(".note")).toEqual([
      "That link is for relay.example. This app opens computers on novadeck.link. Open the link in your phone's browser yourself.",
    ])
    expect(texts("button")).not.toContain(copy.openInBrowser)
    expect(computers.calls).not.toContain("openInBrowser")
  })

  it("starts one Add for a double tap", async () => {
    const computers = await start()
    await tap(copy.pair)
    const scan = [...root.querySelectorAll("button")].find((each) => each.textContent === copy.scan)
    scan?.click()
    scan?.click()
    await settle()
    expect(computers.calls.filter((call) => call === "scan")).toEqual(["scan"])
    expect(texts(".row-name")).toEqual(["Computer 1"])
  })

  it("keeps the newer screen when the list comes back late", async () => {
    const computers = await start({ computers: [studio] })
    await tap(copy.add)
    const list = computers.list
    const held: (() => void)[] = []
    computers.list = async () => {
      await new Promise<void>((resolve) => held.push(resolve))
      return list()
    }
    await tap(copy.paste)
    // The loader refuses the link before the list the Add asked for has come back.
    computers.raise("closed", { id: "computer-2", why: "unpaired" })
    expect(held.length).toBe(2)
    for (const answer of held) answer()
    await settle()
    expect(root.dataset.screen).toBe("add")
    expect(texts(".note")).toEqual(["That link didn't work. Get a new one from your computer."])
  })

  it("adds nothing while no computer may open", async () => {
    const computers = await start({ blocked: "locked" })
    computers.raise("closed", { id: "computer-9", why: "unpaired" })
    await settle()
    expect(root.dataset.screen).toBe("add")
    expect(root.textContent).toContain("Unlock your phone")
    expect(
      [...root.querySelectorAll("button")]
        .filter((each) => each.textContent === copy.scan || each.textContent === copy.paste)
        .map((each) => each.disabled),
    ).toEqual([true, true])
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

    it("sends the slot again when the layout moves it, and not when it stays", async () => {
      const computers = await start({}, "ios")
      await tap(copy.pair)
      const before = computers.calls.length
      window.dispatchEvent(new Event("scroll"))
      expect(computers.calls.slice(before)).toEqual([])
      const slot = root.querySelector(`[${pasteSlot}]`)!
      slot.getBoundingClientRect = () => new DOMRect(16, 300, 160, 44)
      window.dispatchEvent(new Event("resize"))
      expect(computers.calls.slice(before)).toEqual(["pasteControl"])
      expect(computers.pasteRect()).toEqual({ x: 16, y: 300, width: 160, height: 44 })
    })

    it("draws no button while no computer may open, and takes it away when the shell stops", async () => {
      const computers = await start({ computers: [studio] }, "ios")
      await tap(copy.add)
      expect(computers.pasteRect()).not.toBeNull()
      await shell?.stop()
      shell = undefined
      expect(computers.pasteRect()).toBeNull()
      const blocked = await start({ blocked: "locked" }, "ios")
      blocked.raise("closed", { id: "computer-9", why: "unpaired" })
      await settle()
      expect(root.dataset.screen).toBe("add")
      expect(root.querySelector(`[${pasteSlot}]`)).toBeNull()
      expect(blocked.pasteRect()).toBeNull()
    })

    it("takes the button's result as an event, since there is no call to resolve", async () => {
      const computers = await start({ computers: [studio] }, "ios")
      await tap(copy.add)
      computers.raise("added", { outcome: "refused", why: "notALink" })
      await settle()
      expect(texts(".note")[0]).toContain("That isn't a Novadeck pairing link.")
    })

    it("says so when the phone couldn't keep the computer, over the list as it now is", async () => {
      const computers = await start({ computers: [studio] }, "ios")
      await tap(copy.add)
      computers.put({ ...laptop, state: "notFinished" })
      computers.raise("added", { outcome: "failed" })
      await settle()
      expect(root.dataset.screen).toBe("computers")
      expect(texts(".note")).toEqual(["That didn't work. Try again."])
      expect(texts(".row-name")).toEqual(["Studio", "Laptop"])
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

  it("keeps what the person is typing, and the cursor, when the list comes again", async () => {
    const computers = await start({ computers: [studio, laptop] })
    await tap(copy.edit("Studio"))
    const field = root.querySelector<HTMLInputElement>("input[name=name]")!
    field.focus()
    field.value = "Studio at home"
    field.setSelectionRange(6, 6)
    // Nothing changed: nothing is drawn again.
    document.dispatchEvent(new Event("visibilitychange"))
    await settle()
    expect(root.querySelector("input[name=name]")).toBe(field)
    // Another computer finished pairing, and the person asks to remove this one.
    computers.put({ ...laptop, state: "paired" })
    computers.raise("paired", { id: laptop.id })
    await settle()
    await tap(copy.remove)
    const after = root.querySelector<HTMLInputElement>("input[name=name]")!
    expect(after.value).toBe("Studio at home")
    expect(document.activeElement).toBe(after)
    expect([after.selectionStart, after.selectionEnd]).toEqual([6, 6])
  })

  it("starts with the other computer's name on the other computer's screen", async () => {
    await start({ computers: [studio, laptop] })
    await tap(copy.edit("Studio"))
    root.querySelector<HTMLInputElement>("input[name=name]")!.value = "Typed and left"
    await tap(copy.back)
    await tap(copy.edit("Laptop"))
    expect(root.querySelector<HTMLInputElement>("input[name=name]")!.value).toBe("Laptop")
    await tap(copy.back)
    await tap(copy.edit("Studio"))
    expect(root.querySelector<HTMLInputElement>("input[name=name]")!.value).toBe("Studio")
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

describe("removing, while the list comes again", () => {
  it("still says which computer went, and that its data goes later", async () => {
    const computers = await start({ computers: [studio], gone: false })
    await tap(copy.edit("Studio"))
    await tap(copy.remove)
    const clear = computers.clear
    let answer = (): void => undefined
    computers.clear = async (which) => {
      const result = await clear(which)
      await new Promise<void>((resolve) => (answer = resolve))
      return result
    }
    await tap(copy.remove)
    // Its view closes, and the list, asked again, no longer has it.
    computers.raise("closed", { id: studio.id, why: "removed" })
    await settle()
    answer()
    await settle()
    expect(texts(".note")).toEqual([
      "Studio is removed. Its data goes the next time Novadeck starts.",
    ])
  })

  it("removes once for a double tap", async () => {
    const computers = await start({ computers: [studio, laptop] })
    await tap(copy.edit("Studio"))
    await tap(copy.remove)
    const confirm = [...root.querySelectorAll("button")].find(
      (each) => each.textContent === copy.remove,
    )
    confirm?.click()
    confirm?.click()
    await settle()
    expect(computers.calls.filter((call) => call.startsWith("clear"))).toEqual([
      `clear ${studio.id}`,
    ])
    expect(texts(".note")).toEqual(["Studio is removed."])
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

  it("doesn't call a list it couldn't load empty, and loads it on Try again", async () => {
    const computers = fake({ computers: [studio] })
    const list = computers.list
    computers.list = () => Promise.reject(new Error("no answer"))
    shell = await startShell({ root, computers, platform: "android" })
    expect(root.textContent).not.toContain(copy.empty)
    expect(texts(".note")).toEqual(["Couldn't load your computers."])
    expect(texts("button")).toEqual([copy.retry])
    computers.list = list
    await tap(copy.retry)
    expect(texts(".note")).toEqual([])
    expect(texts(".row-name")).toEqual(["Studio"])
  })

  it("draws the list even when native code never answers a listener's registration", async () => {
    const computers = fake({ computers: [studio] })
    computers.addListener = () => new Promise(() => undefined)
    shell = await startShell({ root, computers, platform: "android" })
    expect(texts(".row-name")).toEqual(["Studio"])
    shell = undefined
  })
})
