import type { EventEmitter } from "node:events"

import { machinePortMessage, runnerPortMessage, type DesktopApp } from "@novadeck/protocol/bridge"
import { pageSignInChannel, pageSignInMessage } from "@novadeck/viewers/browser/sign-in"
import { pageRequestChannel, pageRequestMessage } from "@novadeck/viewers/browser/trouble"
import { afterEach, beforeEach, vi } from "vitest"

import {
  apiUrlArgumentPrefix,
  openInFileManagerChannel,
  feedbackAboutChannel,
  extraWindowArgumentPrefix,
  windowKeyArgumentPrefix,
  feedbackArgumentPrefix,
  feedbackSendChannel,
  webglContextsArgumentPrefix,
  appearanceChannel,
  scaleChannel,
  keepAwakeChannel,
  keepAwakeHoldingChannel,
  keepAwakeHoldingRequestChannel,
  installAppChannel,
  badgeChannel,
  noticeChannel,
  noticeClickChannel,
  notificationsQuietChannel,
  windowKeysChannel,
  noticeCloseChannel,
  dismissWhatsNewChannel,
  whatsNewChannel,
  openUpdatePageChannel,
  restartToUpdateChannel,
  pageLookChannel,
  pagePictureChannel,
  panePictureChannel,
  pagePhoneChannel,
  pageZoomChannel,
  portableChannel,
  portableStateChannel,
  quitAppChannel,
  openPortableDownloadChannel,
  showDataFolderChannel,
  updateNewsChannel,
  machineAccessChannel,
  machineAccessRequestChannel,
  machinePortChannel,
  machineSignInChannel,
  runnerPortChannel,
  sandboxChannel,
  saveBeforeQuitChannel,
  setUpdateChannelChannel,
  uninstallAppChannel,
  uninstallPlanChannel,
  updateChannelChannel,
  updateOfferChannel,
  updateRequestChannel,
  versionChannel,
  windowControlsChannel,
  windowControlsPlaceChannel,
  windowFocusChannel,
  windowFocusRequestChannel,
  projectWindowHandOffChannel,
  projectWindowNavigateChannel,
  projectWindowOpenChannel,
  projectWindowShowChannel,
  projectWindowsChannel,
  projectWindowsRequestChannel,
} from "../bridge.js"
import { context, describe, expect, it } from "../test"

// Electron as the preload sees it: what it exposes to the page, and what it sends.
const electron = vi.hoisted(() => ({
  renderer: undefined as unknown as EventEmitter,
  exposed: undefined as unknown as DesktopApp,
  sent: [] as string[],
  messages: [] as [string, ...unknown[]][],
  // What the main process answers a request with.
  answer: undefined as unknown,
}))

vi.mock("electron", async () => {
  const { EventEmitter } = await import("node:events")
  const renderer = new EventEmitter()
  electron.renderer = renderer
  return {
    contextBridge: {
      exposeInMainWorld: (_key: string, api: DesktopApp) => {
        electron.exposed = api
      },
    },
    // A file is one on this machine when it names its path; other files have none.
    webUtils: {
      getPathForFile: (file: { path?: string }) => {
        if (file.path === undefined) throw new TypeError("not a File")
        return file.path
      },
    },
    ipcRenderer: Object.assign(renderer, {
      send: (channel: string, ...values: unknown[]) => {
        electron.sent.push(channel)
        if (values.length) electron.messages.push([channel, values[0]])
      },
      invoke: async (channel: string, ...values: unknown[]) => {
        electron.sent.push(channel)
        if (values.length) electron.messages.push([channel, ...values])
        return electron.answer
      },
    }),
  }
})

const argument = `${apiUrlArgumentPrefix}http://127.0.0.1:4000/api/`

beforeEach(async () => {
  vi.resetModules()
  // Each test loads a fresh preload onto the same mocked ipcRenderer.
  electron.renderer?.removeAllListeners()
  electron.sent.length = 0
  electron.messages.length = 0
  electron.answer = undefined
  process.argv.push(argument)
  await import("./index")
})
afterEach(() => {
  process.argv.splice(process.argv.indexOf(argument), 1)
})

// The main process asks the page to save before quitting, and counts the answers it got.
const askToSave = async (): Promise<number> => {
  electron.renderer.emit(saveBeforeQuitChannel)
  await new Promise((resolve) => setTimeout(resolve, 0))
  return electron.sent.filter((channel) => channel === saveBeforeQuitChannel).length
}

describe("saving before quit, in the page", () => {
  it("answers once the page's save has finished", async () => {
    let finish!: () => void
    electron.exposed.beforeQuit(() => new Promise<void>((resolve) => (finish = resolve)))
    expect(await askToSave()).toBe(0)
    finish()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(electron.sent).toEqual([saveBeforeQuitChannel])
  })

  it("answers even when the save fails", async () => {
    electron.exposed.beforeQuit(() => Promise.reject(new Error("runner gone")))
    expect(await askToSave()).toBe(1)
  })

  context("when the page registered nothing", () => {
    it("answers at once", async () => {
      expect(await askToSave()).toBe(1)
    })
  })

  context("when a page unregisters", () => {
    it("clears only its own save, not one registered after it", async () => {
      const saves: string[] = []
      const unregisterFirst = electron.exposed.beforeQuit(async () => void saves.push("first"))
      const unregisterSecond = electron.exposed.beforeQuit(async () => void saves.push("second"))
      unregisterFirst()
      expect(await askToSave()).toBe(1)
      expect(saves).toEqual(["second"])
      unregisterSecond()
      expect(await askToSave()).toBe(2)
      expect(saves).toEqual(["second"])
    })
  })
})

describe("a port to the runner", () => {
  it("is asked for under the page's id, and reaches the page as a window message", () => {
    const posted = vi.fn<(message: unknown, origin: string, transfer: unknown[]) => void>()
    vi.stubGlobal("window", { postMessage: posted })
    try {
      electron.exposed.requestRunner("request-1")
      expect(electron.messages).toEqual([[runnerPortChannel, "request-1"]])
      const port = {}
      electron.renderer.emit(runnerPortChannel, { ports: [port] }, "request-1")
      expect(posted).toHaveBeenCalledWith({ type: runnerPortMessage, id: "request-1" }, "*", [port])
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe("a page view's sign-in windows", () => {
  const told = (...args: unknown[]) => {
    const posted = vi.fn<(message: unknown, origin: string) => void>()
    vi.stubGlobal("window", { postMessage: posted })
    try {
      electron.renderer.emit(pageSignInChannel, {}, ...args)
    } finally {
      vi.unstubAllGlobals()
    }
    return posted
  }

  it("reach the page as a window message naming its view and how many are open", () => {
    expect(told(7, 1)).toHaveBeenCalledExactlyOnceWith(
      { type: pageSignInMessage, contentsId: 7, open: 1 },
      "*",
    )
  })

  it("are dropped when the word is malformed", () => {
    expect(told("7", 1)).not.toHaveBeenCalled()
    expect(told(7, -1)).not.toHaveBeenCalled()
  })
})

describe("a request a page view failed", () => {
  const told = (...args: unknown[]) => {
    const posted = vi.fn<(message: unknown, origin: string) => void>()
    vi.stubGlobal("window", { postMessage: posted })
    try {
      electron.renderer.emit(pageRequestChannel, {}, ...args)
    } finally {
      vi.unstubAllGlobals()
    }
    return posted
  }

  it("reaches the page as a window message naming its view", () => {
    const posted = told(7, { url: "http://localhost/a.js", status: 404, what: "script", extra: 1 })
    expect(posted).toHaveBeenCalledExactlyOnceWith(
      {
        type: pageRequestMessage,
        contentsId: 7,
        url: "http://localhost/a.js",
        status: 404,
        what: "script",
      },
      "*",
    )
  })

  it("is clipped to what the runner takes, not refused", () => {
    const posted = told(7, {
      url: `http://x/${"u".repeat(3000)}`,
      status: 404,
      what: "w".repeat(40),
    })
    const [message] = posted.mock.calls[0]!
    expect(message).toMatchObject({ status: 404, what: "w".repeat(32) })
    expect((message as { url: string }).url).toHaveLength(2048)
  })

  it("reaches it only if it is what the viewer reads", () => {
    const failure = { url: "http://localhost/a.js", status: 404, what: "script" }
    for (const bad of [
      told("7", failure),
      told(7, null),
      told(7, "text"),
      told(7, { ...failure, status: "404" }),
      told(7, { ...failure, status: 1000 }),
      told(7, { ...failure, status: 4.5 }),
      told(7, { url: failure.url, status: 404 }),
    ])
      expect(bad).not.toHaveBeenCalled()
  })
})

describe("the page's appearance", () => {
  it("goes to the main process as its scheme, ground and ink only", () => {
    const appearance = {
      scheme: "dark",
      ground: "#0f1114",
      ink: "#e6e8eb",
      extra: "dropped",
    } as const
    electron.exposed.showAppearance(appearance)
    expect(electron.messages).toEqual([
      [appearanceChannel, { scheme: "dark", ground: "#0f1114", ink: "#e6e8eb" }],
    ])
  })
})

describe("the app's scale", () => {
  it("goes to the main process as a number, and nothing else does", () => {
    electron.exposed.showScale?.(1.5)
    electron.exposed.showScale?.("2" as unknown as number)
    expect(electron.messages).toEqual([
      [scaleChannel, 1.5],
      [scaleChannel, undefined],
    ])
  })
})

describe("keeping the computer awake", () => {
  it("goes to the main process as a boolean, anything else as off", () => {
    electron.exposed.keepAwake?.(true)
    electron.exposed.keepAwake?.(false)
    electron.exposed.keepAwake?.("yes" as unknown as boolean)
    expect(electron.messages).toEqual([
      [keepAwakeChannel, true],
      [keepAwakeChannel, false],
      [keepAwakeChannel, false],
    ])
  })

  it("sends a wish as it is, and drops one that breaks the contract", () => {
    const wish = { on: true, always: true, until: 1_700_000_000_000 }
    electron.exposed.keepAwakeFor?.(wish)
    electron.exposed.keepAwakeFor?.({ ...wish, until: "soon" } as never)
    electron.exposed.keepAwakeFor?.("on" as never)
    expect(electron.messages).toEqual([[keepAwakeChannel, wish]])
  })

  it("asks whether it is kept awake once the page listens", () => {
    electron.exposed.onKeepAwake!(() => {})
    expect(electron.sent).toEqual([keepAwakeHoldingRequestChannel])
  })

  it("hears a boolean, and only that, until the page stops", () => {
    const states: boolean[] = []
    const stop = electron.exposed.onKeepAwake!((holding) => states.push(holding))
    electron.renderer.emit(keepAwakeHoldingChannel, {}, true)
    electron.renderer.emit(keepAwakeHoldingChannel, {}, "yes")
    electron.renderer.emit(keepAwakeHoldingChannel, {}, false)
    stop()
    electron.renderer.emit(keepAwakeHoldingChannel, {}, true)
    expect(states).toEqual([true, false])
  })
})

describe("a pasted file's path", () => {
  it("is its path on this machine", () => {
    const file = { path: "/home/me/my shot.png" } as unknown as File
    expect(electron.exposed.pathForFile?.(file)).toBe("/home/me/my shot.png")
  })

  it("is empty for a file that has none", () => {
    expect(electron.exposed.pathForFile?.({ path: "" } as unknown as File)).toBe("")
  })

  it("is empty for anything Electron can't take as a file", () => {
    expect(electron.exposed.pathForFile?.({} as unknown as File)).toBe("")
  })
})

describe("opening a location in the file manager", () => {
  it("passes the path and kind and accepts only a boolean success", async () => {
    electron.answer = true
    expect(await electron.exposed.openInFileManager?.("/tmp/image.png", "file")).toBe(true)
    expect(electron.messages).toEqual([[openInFileManagerChannel, "/tmp/image.png", "file"]])
    electron.answer = "true"
    expect(await electron.exposed.openInFileManager?.("/tmp/render", "folder")).toBe(false)
  })

  it("passes no malformed request to main", async () => {
    expect(await electron.exposed.openInFileManager?.(42 as never, "file")).toBe(false)
    expect(await electron.exposed.openInFileManager?.("/tmp/file", "page" as never)).toBe(false)
    expect(electron.messages).toEqual([])
  })
})

describe("a picture of a live page", () => {
  it("is asked for by the page's view id, and comes back as a JPEG address", async () => {
    electron.answer = "data:image/jpeg;base64,AAAA"
    expect(await electron.exposed.pagePicture?.(7, 800)).toBe("data:image/jpeg;base64,AAAA")
    expect(electron.messages).toEqual([[pagePictureChannel, 7, 800, false]])
  })

  it("says when it is for an agent's look, so the main process can refuse a framed page", async () => {
    electron.answer = "data:image/jpeg;base64,AAAA"
    await electron.exposed.pagePicture?.(7, 800, true)
    expect(electron.messages).toEqual([[pagePictureChannel, 7, 800, true]])
  })

  it("is nothing for anything else the main process answers", async () => {
    const answers = [undefined, "data:text/html,<script>", "https://example.com/a.jpg", 7]
    const pictures = answers.map((answer) => {
      electron.answer = answer
      return electron.exposed.pagePicture?.(7)
    })
    expect(await Promise.all(pictures)).toEqual(answers.map(() => undefined))
  })
})

describe("a picture of one of the page's panes", () => {
  it("is asked for by its rectangle alone, and comes back as a JPEG address", async () => {
    electron.answer = "data:image/jpeg;base64,AAAA"
    const rect = { x: 10, y: 20, width: 300, height: 200, extra: "dropped" }
    expect(await electron.exposed.panePicture?.(rect)).toBe("data:image/jpeg;base64,AAAA")
    expect(electron.messages).toEqual([
      [panePictureChannel, { x: 10, y: 20, width: 300, height: 200 }],
    ])
  })

  it("is nothing for anything else the main process answers", async () => {
    const answers = [undefined, "data:text/html,<script>", "https://example.com/a.jpg", 7]
    const pictures = answers.map((answer) => {
      electron.answer = answer
      return electron.exposed.panePicture?.({ x: 0, y: 0, width: 1, height: 1 })
    })
    expect(await Promise.all(pictures)).toEqual(answers.map(() => undefined))
  })
})

describe("a look at a page loaded afresh", () => {
  const picture = "data:image/jpeg;base64,AAAA"
  const look = {
    picture,
    url: "http://localhost:5173/",
    title: "Home",
    size: { width: 1280, height: 800 },
    troubles: [{ kind: "load", text: "ERR_CONNECTION_REFUSED" }],
  }

  it("is asked for by its address and layout only, and comes back as the main process answered", async () => {
    electron.answer = look
    expect(
      await electron.exposed.lookAtPage?.({
        url: "http://localhost:5173/",
        layout: "phone",
        before: 5,
        extra: "dropped",
      } as never),
    ).toEqual(look)
    expect(electron.messages).toEqual([
      [pageLookChannel, { url: "http://localhost:5173/", layout: "phone", before: 5 }],
    ])
  })

  it("is a reason, and no picture, for anything else the main process answers", async () => {
    const answers = [
      undefined,
      "data:image/jpeg;base64,AAAA",
      { ...look, picture: "data:text/html,<script>" },
      { ...look, size: undefined },
      { reason: "Busy." },
    ]
    const looks = answers.map((answer) => {
      electron.answer = answer
      return electron.exposed.lookAtPage?.({
        url: "http://localhost:5173/",
        layout: "desktop",
        before: 5,
      })
    })
    expect(await Promise.all(looks)).toEqual([
      { reason: "The page could not be pictured." },
      { reason: "The page could not be pictured." },
      { reason: "The page could not be pictured." },
      { reason: "The page could not be pictured." },
      { reason: "Busy." },
    ])
  })
})

describe("a live page made a phone's", () => {
  it("is asked for by the page's view id, and did only when the main process says so", async () => {
    electron.answer = true
    expect(await electron.exposed.pagePhone?.(7, true)).toBe(true)
    expect(electron.messages).toEqual([[pagePhoneChannel, 7, true]])
    const answers = [false, undefined, "true", 1]
    const phones = answers.map((answer) => {
      electron.answer = answer
      return electron.exposed.pagePhone?.(7, false)
    })
    expect(await Promise.all(phones)).toEqual(answers.map(() => false))
  })
})

describe("a live page zoomed out to fit", () => {
  it("is asked for by the page's view id, and did only when the main process says so", async () => {
    electron.answer = true
    expect(await electron.exposed.pageZoom?.(7, 0.5)).toBe(true)
    expect(electron.messages).toEqual([[pageZoomChannel, 7, 0.5]])
    electron.answer = "true"
    expect(await electron.exposed.pageZoom?.(7, 0.5)).toBe(false)
  })
})

describe("a notice about a terminal", () => {
  it("goes to the main process as its id, title and body only", () => {
    const notice = {
      id: "01",
      title: "t1 is done: Tests",
      body: "All green.",
      icon: "x",
    }
    electron.exposed.showNotice?.(notice)
    expect(electron.messages).toEqual([
      [noticeChannel, { id: "01", title: "t1 is done: Tests", body: "All green." }],
    ])
  })

  it("comes back once clicked as the terminal's id, and only that, until the page stops", () => {
    const clicks: string[] = []
    const stop = electron.exposed.onNoticeClick!((id) => clicks.push(id))
    electron.renderer.emit(noticeClickChannel, {}, "01")
    electron.renderer.emit(noticeClickChannel, {}, { id: "02" })
    stop()
    electron.renderer.emit(noticeClickChannel, {}, "03")
    expect(clicks).toEqual(["01"])
  })
})

describe("closing a notice and the icon's badge", () => {
  it("send the terminal id, and only a valid badge", () => {
    electron.exposed.closeNotice?.("01")
    electron.exposed.setBadge?.({ count: 3, image: null, extra: 1 } as never)
    electron.exposed.setBadge?.({ count: 1000, image: null })
    expect(electron.messages).toEqual([
      [noticeCloseChannel, "01"],
      [badgeChannel, { count: 3, image: null }],
    ])
  })
})

describe("notifications that play the sound", () => {
  it("is only macOS, the platform the test runs on", () => {
    expect(electron.exposed.notificationsSound).toBe(process.platform === "darwin")
  })

  it("sends the person's silent choice with a notice", () => {
    electron.exposed.showNotice?.({ id: "01", title: "t", body: "", silent: true })
    expect(electron.messages.at(-1)).toEqual([
      noticeChannel,
      { id: "01", title: "t", body: "", silent: true },
    ])
  })
})

describe("the sound a notice names", () => {
  it("is sent with the notice for the main process to check", () => {
    electron.exposed.showNotice?.({ id: "01", title: "t", body: "", sound: "afterglow" })
    expect(electron.messages.at(-1)).toEqual([
      noticeChannel,
      { id: "01", title: "t", body: "", silent: undefined, sound: "afterglow" },
    ])
  })
})

describe("asking for the keys of the app's windows", () => {
  const key = "0b0f6a5e-1c3d-4e8f-9a7b-2d4c6e8f0a1b"

  it("passes the keys that are keys, and no answer for anything but a list", async () => {
    electron.answer = [key, "not a key", 7]
    expect(await electron.exposed.windowKeys?.()).toEqual([key])
    electron.answer = null
    expect(await electron.exposed.windowKeys?.()).toBeUndefined()
    expect(electron.sent.filter((channel) => channel === windowKeysChannel)).toHaveLength(2)
  })
})

describe("asking whether notifications are held back", () => {
  it("passes a boolean answer, and anything else is false", async () => {
    electron.answer = true
    expect(await electron.exposed.notificationsQuiet?.()).toBe(true)
    electron.answer = "yes"
    expect(await electron.exposed.notificationsQuiet?.()).toBe(false)
    expect(electron.sent.filter((channel) => channel === notificationsQuietChannel)).toHaveLength(2)
  })
})

describe("the window's focus", () => {
  it("is asked for once the page listens", () => {
    electron.exposed.onWindowFocus!(() => {})
    expect(electron.sent).toEqual([windowFocusRequestChannel])
  })

  it("comes back as a boolean, and only that, until the page stops", () => {
    const states: boolean[] = []
    const stop = electron.exposed.onWindowFocus!((focused) => states.push(focused))
    electron.renderer.emit(windowFocusChannel, {}, true)
    electron.renderer.emit(windowFocusChannel, {}, "yes")
    electron.renderer.emit(windowFocusChannel, {}, false)
    stop()
    electron.renderer.emit(windowFocusChannel, {}, true)
    expect(states).toEqual([true, false])
  })
})

describe("the project windows", () => {
  it("asks for what the other windows show once the page listens", () => {
    electron.exposed.onProjectWindows!(() => {})
    expect(electron.sent).toEqual([projectWindowsRequestChannel])
  })

  it("hears a valid state, and only that, until the page stops", () => {
    const states: unknown[] = []
    const stop = electron.exposed.onProjectWindows!((state) => states.push(state))
    electron.renderer.emit(projectWindowsChannel, {}, { elsewhere: ["p1"], voice: false })
    electron.renderer.emit(projectWindowsChannel, {}, { elsewhere: "p1", voice: false })
    electron.renderer.emit(projectWindowsChannel, {}, { elsewhere: [], voice: true })
    stop()
    electron.renderer.emit(projectWindowsChannel, {}, { elsewhere: [], voice: false })
    expect(states).toEqual([
      { elsewhere: ["p1"], voice: false },
      { elsewhere: [], voice: true },
    ])
  })

  it("sends what the page asks for, once it is what the contract allows", () => {
    const bridge = electron.exposed
    bridge.showProjectWindow!("p1", ["p1", "p2"])
    bridge.showProjectWindow!(null)
    bridge.openProjectWindow!("p2")
    bridge.handOffToProjectWindow!({ projectId: "p4", terminalId: "t1" })
    expect(electron.messages).toEqual([
      [projectWindowShowChannel, { projectId: "p1", known: ["p1", "p2"] }],
      [projectWindowShowChannel, { projectId: null, known: [] }],
      [projectWindowOpenChannel, "p2"],
      [projectWindowHandOffChannel, { projectId: "p4", terminalId: "t1" }],
    ])
  })

  it("sends nothing for what is not", () => {
    const bridge = electron.exposed
    bridge.showProjectWindow!("")
    bridge.openProjectWindow!("a\nb")
    bridge.handOffToProjectWindow!({ terminalId: "t" } as never)
    expect(electron.sent).toEqual([])
  })

  it("hears a valid place to go, and only that, until the page stops", () => {
    const places: unknown[] = []
    const stop = electron.exposed.onProjectWindowNavigate!((place) => places.push(place))
    electron.renderer.emit(projectWindowNavigateChannel, {}, { projectId: "p1", terminalId: "t" })
    electron.renderer.emit(projectWindowNavigateChannel, {}, { terminalId: "t" })
    stop()
    electron.renderer.emit(projectWindowNavigateChannel, {}, { projectId: "p2" })
    expect(places).toEqual([{ projectId: "p1", terminalId: "t" }])
  })

  it("marks a window that is not the app's first, from the argument it opened with", async () => {
    expect(electron.exposed.extraWindow).toBeUndefined()
    vi.resetModules()
    const extra = `${extraWindowArgumentPrefix}1`
    process.argv.push(extra)
    try {
      await import("./index")
      expect(electron.exposed.extraWindow).toBe(true)
    } finally {
      process.argv.splice(process.argv.indexOf(extra), 1)
    }
  })

  it.each([
    ["a UUID", "0b0f6a5e-1c3d-4e8f-9a7b-2d4c6e8f0a1b", "0b0f6a5e-1c3d-4e8f-9a7b-2d4c6e8f0a1b"],
    ["anything else", "not-a-key", undefined],
  ])(
    "gives the page the window's key from its argument, when it is %s",
    async (_name, given, key) => {
      expect(electron.exposed.windowKey).toBeUndefined()
      vi.resetModules()
      const keyArgument = `${windowKeyArgumentPrefix}${given}`
      process.argv.push(keyArgument)
      try {
        await import("./index")
        expect(electron.exposed.windowKey).toBe(key)
      } finally {
        process.argv.splice(process.argv.indexOf(keyArgument), 1)
      }
    },
  )
})

const ready = { kind: "ready", version: "1.2.3" }

describe("an update offer", () => {
  it("asks the main process for the last one once the page listens", () => {
    electron.exposed.onUpdate!(() => {})
    expect(electron.sent).toEqual([updateRequestChannel])
  })

  it("comes back as an offer until the page stops", () => {
    const offers: unknown[] = []
    const stop = electron.exposed.onUpdate!((offer) => offers.push(offer))
    electron.renderer.emit(updateOfferChannel, {}, ready)
    electron.renderer.emit(updateOfferChannel, {}, { ...ready, kind: "available" })
    stop()
    electron.renderer.emit(updateOfferChannel, {}, ready)
    expect(offers).toEqual([ready, { ...ready, kind: "available" }])
  })

  it("carries a download's percent, and only a download's", () => {
    const offers: unknown[] = []
    electron.exposed.onUpdate!((offer) => offers.push(offer))
    const downloading = { ...ready, kind: "downloading" }
    electron.renderer.emit(updateOfferChannel, {}, { ...downloading, percent: 42 })
    electron.renderer.emit(updateOfferChannel, {}, { ...ready, percent: 42 })
    expect(offers).toEqual([{ ...downloading, percent: 42 }, ready])
  })

  it("drops a download whose percent is not a whole number from 0 to 100", () => {
    const offers: unknown[] = []
    electron.exposed.onUpdate!((offer) => offers.push(offer))
    for (const percent of [undefined, -1, 101, 4.5, NaN, "42", null])
      electron.renderer.emit(updateOfferChannel, {}, { ...ready, kind: "downloading", percent })
    expect(offers).toEqual([])
  })

  it("is dropped unless its kind and version are valid", () => {
    const offers: unknown[] = []
    electron.exposed.onUpdate!((offer) => offers.push(offer))
    for (const value of [
      undefined,
      "1.2.3",
      null,
      { ...ready, kind: "install" },
      { ...ready, kind: undefined },
      { ...ready, version: "1.2.3 <b>" },
      { ...ready, version: "v1.2.3" },
      { ...ready, version: 123 },
      { kind: "ready", notes: [] },
    ])
      electron.renderer.emit(updateOfferChannel, {}, value)
    expect(offers).toEqual([])
  })

  it("passes on every kind of offer, and drops what the main process sent beyond the contract", () => {
    const offers: unknown[] = []
    electron.exposed.onUpdate!((offer) => offers.push(offer))
    for (const kind of ["ready", "retrying", "available"])
      electron.renderer.emit(updateOfferChannel, {}, { ...ready, kind, notes: ["Gone."] })
    expect(offers).toEqual(
      ["ready", "retrying", "available"].map((kind) => ({ kind, version: "1.2.3" })),
    )
  })

  it("has its release page opened by asking the main process, naming nothing", () => {
    electron.exposed.openUpdatePage!()
    expect(electron.sent).toEqual([openUpdatePageChannel])
    expect(electron.messages).toEqual([])
  })

  it("asks the main process to restart into the update", () => {
    electron.exposed.restartToUpdate!()
    expect(electron.sent).toEqual([restartToUpdateChannel])
  })
})

describe("the update channel", () => {
  it("is what the main process answers, when it is a channel", async () => {
    electron.answer = "experimental"
    expect(await electron.exposed.updateChannel!()).toBe("experimental")
    expect(electron.sent).toEqual([updateChannelChannel])
  })

  it("is stable when the main process answers anything else", async () => {
    const answers = [undefined, "nightly", { channel: "experimental" }, 3]
    const channels = answers.map((answer) => {
      electron.answer = answer
      return electron.exposed.updateChannel!()
    })
    expect(await Promise.all(channels)).toEqual(answers.map(() => "stable"))
  })

  it("is switched by telling the main process a known channel", () => {
    electron.exposed.setUpdateChannel!("experimental")
    expect(electron.messages).toEqual([[setUpdateChannelChannel, "experimental"]])
  })

  it("sends nothing for anything else", () => {
    for (const value of ["nightly", undefined, {}, 3, "Early"])
      electron.exposed.setUpdateChannel!(value as never)
    expect(electron.sent).toEqual([])
  })
})

describe("what is new", () => {
  it("is what the main process answers, when the contract allows it", async () => {
    electron.answer = {
      version: "0.5.0",
      highlights: [{ title: "Faster", line: "Grid is quick." }],
    }
    expect(await electron.exposed.whatsNew!()).toEqual(electron.answer)
    expect(electron.sent).toEqual([whatsNewChannel])
  })

  it("is nothing when the main process answers anything else, dropping the highlights that break it", async () => {
    const answers = [
      undefined,
      "0.5.0",
      { version: "latest", highlights: [{ title: "T", line: "L" }] },
      { version: "0.5.0", highlights: [] },
      { version: "0.5.0", highlights: [{ title: "", line: "L" }, { title: "T" }] },
    ]
    const results = answers.map((answer) => {
      electron.answer = answer
      return electron.exposed.whatsNew!()
    })
    expect(await Promise.all(results)).toEqual(answers.map(() => undefined))
    electron.answer = {
      version: "0.5.0",
      highlights: [
        { title: "", line: "L" },
        { title: "Kept", line: "Line", prs: [1] },
      ],
    }
    expect(await electron.exposed.whatsNew!()).toEqual({
      version: "0.5.0",
      highlights: [{ title: "Kept", line: "Line" }],
    })
  })

  it("tells the main process of a dismissal, naming nothing", () => {
    electron.exposed.dismissWhatsNew!()
    expect(electron.sent).toEqual([dismissWhatsNewChannel])
    expect(electron.messages).toEqual([])
  })
})

describe("the version", () => {
  it("is what the main process answers, when it looks like a release's", async () => {
    electron.answer = "0.4.2"
    expect(await electron.exposed.version!()).toBe("0.4.2")
    expect(electron.sent).toEqual([versionChannel])
  })

  it("is refused when the main process answers anything else", async () => {
    const answers = [undefined, "", "latest", "0.4.2\n<b>", { version: "0.4.2" }, 3]
    const asked = answers.map((answer) => {
      electron.answer = answer
      return electron.exposed.version!()
    })
    await Promise.all(asked.map((each) => expect(each).rejects.toThrow("Unknown version")))
  })
})

describe("the sandbox", () => {
  it("is what the main process answers, asked for without naming anything", async () => {
    electron.answer = { sandboxed: false, fix: "curl -fsSL x | sh" }
    expect(await electron.exposed.sandbox!()).toEqual({
      sandboxed: false,
      fix: "curl -fsSL x | sh",
    })
    expect(electron.sent).toEqual([sandboxChannel])
  })

  it("is on when the main process answers anything else", async () => {
    const answers = [undefined, "off", 3, { sandboxed: "no" }, { fix: "x" }]
    const states = answers.map((answer) => {
      electron.answer = answer
      return electron.exposed.sandbox!()
    })
    expect(await Promise.all(states)).toEqual(answers.map(() => ({ sandboxed: true })))
  })

  it("is off without a command when the command is not one line of reasonable length", async () => {
    const fixes = [undefined, 3, "a\nb", "a".repeat(301)]
    const states = fixes.map((fix) => {
      electron.answer = { sandboxed: false, fix }
      return electron.exposed.sandbox!()
    })
    expect(await Promise.all(states)).toEqual(fixes.map(() => ({ sandboxed: false, fix: "" })))
  })
})

const portableState = (install: unknown) => ({
  portable: true,
  version: "1.2.3",
  run: "0a1b-2c3d",
  install,
})

describe("whether this copy is portable", () => {
  it("is what the main process answers when it is a portable copy of a release version", async () => {
    electron.answer = { ...portableState({ phase: "installing" }), extra: "dropped" }
    expect(await electron.exposed.portable!()).toEqual(portableState({ phase: "installing" }))
    expect(electron.sent).toEqual([portableChannel])
  })

  it("carries each phase of the install the contract allows", async () => {
    const installs = [
      { phase: "idle" },
      { phase: "downloading", percent: 42 },
      { phase: "installing" },
      { phase: "installed" },
      { phase: "newer", version: "1.2.4" },
      { phase: "failed", reason: "There is no space left on the disk." },
    ]
    const states = installs.map((install) => {
      electron.answer = portableState({ ...install, extra: 1 })
      return electron.exposed.portable!()
    })
    expect(await Promise.all(states)).toEqual(installs.map(portableState))
  })

  it("carries where the workspace is, leaving out a data folder that is no path", async () => {
    electron.answer = { ...portableState({ phase: "idle" }), dataFolder: "~/.config/novadeck" }
    expect(await electron.exposed.portable!()).toEqual(electron.answer)
    electron.answer = { ...portableState({ phase: "idle" }), dataFolder: "bell\u0007" }
    expect(await electron.exposed.portable!()).toEqual(portableState({ phase: "idle" }))
  })

  it("cleans a failure's reason into one short plain line, or shows an unknown one", async () => {
    const reasons = [undefined, "", "  \n ", "bell\u0007 ring\nagain", "x".repeat(400)]
    const states = reasons.map((reason) => {
      electron.answer = portableState({ phase: "failed", reason })
      return electron.exposed.portable!()
    })
    const reasonsSeen = (await Promise.all(states)).map((state) =>
      state.portable && state.install.phase === "failed" ? state.install.reason : undefined,
    )
    expect(reasonsSeen).toEqual([
      "Something went wrong.",
      "Something went wrong.",
      "Something went wrong.",
      "bell ring again",
      `${"x".repeat(299)}…`,
    ])
  })

  it("is not portable when the main process answers anything else", async () => {
    const answers = [
      undefined,
      "portable",
      { portable: true },
      { portable: true, version: "1.2.3", install: { phase: "idle" } },
      { ...portableState({ phase: "idle" }), run: "not a run!" },
      { ...portableState({ phase: "idle" }), version: "v1" },
      { ...portableState({ phase: "idle" }), portable: "true" },
      { ...portableState({ phase: "idle" }), install: undefined },
      portableState({ phase: "done" }),
      portableState({ phase: "downloading" }),
      portableState({ phase: "downloading", percent: 40.5 }),
      portableState({ phase: "downloading", percent: 101 }),
      portableState({ phase: "newer", version: "latest" }),
    ]
    const states = answers.map((answer) => {
      electron.answer = answer
      return electron.exposed.portable!()
    })
    expect(await Promise.all(states)).toEqual(answers.map(() => ({ portable: false })))
  })
})

describe("installing the app from a portable copy", () => {
  it("tells the main process, naming nothing, and expects no answer", () => {
    expect(electron.exposed.installApp!()).toBeUndefined()
    expect(electron.sent).toEqual([installAppChannel])
    expect(electron.messages).toEqual([])
  })
})

describe("the portable copy's links", () => {
  it("tells the main process, naming nothing, for each of its requests, and expects no answer", () => {
    expect(electron.exposed.openPortableDownload!()).toBeUndefined()
    expect(electron.exposed.showDataFolder!()).toBeUndefined()
    expect(electron.sent).toEqual([openPortableDownloadChannel, showDataFolderChannel])
    expect(electron.messages).toEqual([])
  })
})

describe("what is new in the offered version", () => {
  it("is what the main process answers, when the contract allows it", async () => {
    electron.answer = {
      version: "0.6.0",
      from: "0.5.0",
      highlights: [{ title: "Faster", line: "Grid is quick." }],
    }
    expect(await electron.exposed.updateNews!()).toEqual(electron.answer)
    expect(electron.sent).toEqual([updateNewsChannel])
  })

  it("is nothing when the main process answers anything else", async () => {
    const answers = [
      undefined,
      "0.6.0",
      { version: "latest", highlights: [] },
      { version: "0.6.0" },
    ]
    const results = answers.map((answer) => {
      electron.answer = answer
      return electron.exposed.updateNews!()
    })
    expect(await Promise.all(results)).toEqual(answers.map(() => undefined))
  })
})

describe("the portable state, pushed", () => {
  it("passes on a valid state until the page stops, and drops a broken one", () => {
    const seen: unknown[] = []
    const stop = electron.exposed.onPortableState!((state) => seen.push(state))
    const downloading = portableState({ phase: "downloading", percent: 40 })
    const installed = portableState({ phase: "installed" })
    electron.renderer.emit(portableStateChannel, {}, { ...downloading, extra: 1 })
    electron.renderer.emit(portableStateChannel, {}, installed)
    electron.renderer.emit(portableStateChannel, {}, { portable: true, version: "v1" })
    electron.renderer.emit(portableStateChannel, {}, portableState({ phase: "downloading" }))
    stop()
    electron.renderer.emit(portableStateChannel, {}, installed)
    expect(seen).toEqual([downloading, installed])
  })
})

describe("uninstalling the app", () => {
  it("passes on the plan the contract allows", async () => {
    const answers = [
      { kind: "unavailable" },
      { kind: "manual", command: "brew uninstall --cask novadeck" },
      { kind: "ready", dataFolders: ["/home/me/.config/novadeck"], handoff: "app" },
      { kind: "ready", dataFolders: [], handoff: "uninstaller" },
    ]
    const plans = answers.map((answer) => {
      electron.answer = answer
      return electron.exposed.uninstallPlan!()
    })
    expect(await Promise.all(plans)).toEqual(answers)
    expect(electron.sent).toEqual(answers.map(() => uninstallPlanChannel))
  })

  it("counts any other plan as unavailable", async () => {
    const answers = [
      undefined,
      "ready",
      { kind: "manual" },
      { kind: "manual", command: "rm -rf /\u0007" },
      { kind: "ready", dataFolders: ["/a"], handoff: "root" },
      { kind: "ready", dataFolders: "/a", handoff: "app" },
      { kind: "ready", dataFolders: [1], handoff: "app" },
      { kind: "ready", dataFolders: ["bell\u0007"], handoff: "app" },
      { kind: "ready", dataFolders: Array.from({ length: 9 }, () => "/a"), handoff: "app" },
    ]
    const plans = answers.map((answer) => {
      electron.answer = answer
      return electron.exposed.uninstallPlan!()
    })
    expect(await Promise.all(plans)).toEqual(answers.map(() => ({ kind: "unavailable" })))
  })

  it("asks the main process to keep the data unless the page says exactly not to", async () => {
    electron.answer = { kind: "removed" }
    await electron.exposed.uninstallApp!({ keepData: false })
    await electron.exposed.uninstallApp!({ keepData: true })
    await electron.exposed.uninstallApp!({} as { keepData: boolean })
    expect(electron.messages).toEqual([
      [uninstallAppChannel, { keepData: false }],
      [uninstallAppChannel, { keepData: true }],
      [uninstallAppChannel, { keepData: true }],
    ])
  })

  it("passes on the result the contract allows, less a leftover that is not a line", async () => {
    const answers = [
      { kind: "uninstalling" },
      { kind: "removed" },
      { kind: "removed", leftover: "sudo rm -f /etc/apparmor.d/novadeck-appimage-1000" },
      { kind: "failed", reason: "The folder is read-only." },
    ]
    const results = answers.map((answer) => {
      electron.answer = answer
      return electron.exposed.uninstallApp!({ keepData: true })
    })
    expect(await Promise.all(results)).toEqual(answers)
    electron.answer = { kind: "removed", leftover: "a\nb" }
    expect(await electron.exposed.uninstallApp!({ keepData: true })).toEqual({ kind: "removed" })
  })

  it("is a failure when the main process answers anything else", async () => {
    const failed = { kind: "failed", reason: "Something went wrong." }
    const answers = [
      undefined,
      "removed",
      { kind: "gone" },
      { kind: "failed" },
      { kind: "failed", reason: "x".repeat(301) },
    ]
    const results = answers.map((answer) => {
      electron.answer = answer
      return electron.exposed.uninstallApp!({ keepData: true })
    })
    expect(await Promise.all(results)).toEqual(answers.map(() => failed))
  })

  it("quits by asking the main process, naming nothing", () => {
    electron.exposed.quitApp!()
    expect(electron.sent).toEqual([quitAppChannel])
    expect(electron.messages).toEqual([])
  })
})

describe("the WebGL context limit", () => {
  const loadWith = async (value: string | undefined): Promise<DesktopApp> => {
    const given = value === undefined ? [] : [`${webglContextsArgumentPrefix}${value}`]
    process.argv.push(...given)
    vi.resetModules()
    await import("./index")
    process.argv.splice(process.argv.length - given.length, given.length)
    return electron.exposed
  }

  it("is told to the page when the main process gives a valid one", async () => {
    expect((await loadWith("64")).webglContexts).toBe(64)
  })

  it.each([undefined, "", "2", "9999", "64.5", "lots"])("is left out for %j", async (value) => {
    expect(await loadWith(value)).not.toHaveProperty("webglContexts")
  })
})

describe("feedback", () => {
  const loadWith = async (given: string[]): Promise<DesktopApp> => {
    process.argv.push(...given)
    vi.resetModules()
    await import("./index")
    process.argv.splice(process.argv.length - given.length, given.length)
    return electron.exposed
  }

  it("is offered only when the main process says it sends notes", async () => {
    expect((await loadWith([`${feedbackArgumentPrefix}1`])).feedback).toBe(true)
    expect(await loadWith([])).not.toHaveProperty("feedback")
    expect(await loadWith([`${feedbackArgumentPrefix}0`])).not.toHaveProperty("feedback")
  })

  it("hands a note to the main process as its kind and text alone", async () => {
    electron.messages.length = 0
    await electron.exposed.sendFeedback!({ kind: "bug", text: "x", extra: 1 } as never)
    expect(electron.sent).toEqual([feedbackSendChannel])
    expect(electron.messages).toEqual([[feedbackSendChannel, { kind: "bug", text: "x" }]])
  })

  it("asks the main process what goes along with a note", async () => {
    const about = { version: "1.0.0", os: "linux", arch: "x64" }
    electron.answer = about
    expect(await electron.exposed.feedbackAbout!()).toEqual(about)
    expect(electron.sent).toEqual([feedbackAboutChannel])
  })
})

// Loads the preload again as it loads on `platform`.
const loadOn = async (platform: NodeJS.Platform): Promise<void> => {
  const actual = Object.getOwnPropertyDescriptor(process, "platform")!
  Object.defineProperty(process, "platform", { value: platform })
  try {
    vi.resetModules()
    electron.renderer.removeAllListeners()
    await import("./index")
  } finally {
    Object.defineProperty(process, "platform", actual)
  }
}

describe("the window's own controls", () => {
  it("are none of the page's on Linux, whose window keeps the system's title bar", async () => {
    await loadOn("linux")
    expect(electron.exposed.windowControlsSide).toBeUndefined()
    expect(electron.exposed.onWindowControls).toBeUndefined()
    expect(electron.exposed.placeWindowControls).toBeUndefined()
  })

  context("on Windows", () => {
    it("sit at the end of the page's top", async () => {
      await loadOn("win32")
      expect(electron.exposed.windowControlsSide).toBe("end")
    })

    // The page's window as the preload measures it: 1000 wide, its overlay's title bar area
    // ending `room` short of its right edge, or no overlay.
    const stubPage = (overlay: boolean, room = 160): void => {
      const geometry = Object.assign(new EventTarget(), {
        visible: true,
        getTitlebarAreaRect: () => ({ x: 0, width: 1000 - room }),
      })
      vi.stubGlobal("window", {
        innerWidth: 1000,
        navigator: overlay ? { windowControlsOverlay: geometry } : {},
      })
    }

    it("pass the app's room on, measured by the page where it can", async () => {
      await loadOn("win32")
      stubPage(true)
      try {
        const insets: number[] = []
        const stop = electron.exposed.onWindowControls!((inset) => insets.push(inset))
        electron.renderer.emit(windowControlsChannel, {}, 138)
        electron.renderer.emit(windowControlsChannel, {}, 0)
        stop()
        electron.renderer.emit(windowControlsChannel, {}, 138)
        expect(insets).toEqual([160, 0])
      } finally {
        vi.unstubAllGlobals()
      }
    })

    it("keep the app's own room where the page measures less, so the header never runs under them", async () => {
      await loadOn("win32")
      stubPage(true, 110)
      try {
        const insets: number[] = []
        const stop = electron.exposed.onWindowControls!((inset) => insets.push(inset))
        electron.renderer.emit(windowControlsChannel, {}, 138)
        stop()
        expect(insets).toEqual([138])
      } finally {
        vi.unstubAllGlobals()
      }
    })

    it("pass the app's own room on where the page can't measure", async () => {
      await loadOn("win32")
      stubPage(false)
      try {
        const insets: number[] = []
        const stop = electron.exposed.onWindowControls!((inset) => insets.push(inset))
        electron.renderer.emit(windowControlsChannel, {}, 138)
        stop()
        expect(insets).toEqual([138])
      } finally {
        vi.unstubAllGlobals()
      }
    })
  })

  context("on macOS", () => {
    it("sit at the start of the page's top", async () => {
      await loadOn("darwin")
      expect(electron.exposed.windowControlsSide).toBe("start")
    })

    it("pass the page's placing on, a number or none and nothing else", async () => {
      await loadOn("darwin")
      electron.exposed.placeWindowControls?.(32)
      electron.exposed.placeWindowControls?.(null)
      electron.exposed.placeWindowControls?.(Number.NaN)
      electron.exposed.placeWindowControls?.("32" as never)
      expect(electron.messages).toEqual([
        [windowControlsPlaceChannel, 32],
        [windowControlsPlaceChannel, null],
      ])
    })

    it("pass the app's room on to the page, a finite number only, until it stops", async () => {
      await loadOn("darwin")
      const insets: number[] = []
      const stop = electron.exposed.onWindowControls!((inset) => insets.push(inset))
      electron.renderer.emit(windowControlsChannel, {}, 74)
      electron.renderer.emit(windowControlsChannel, {}, "74")
      electron.renderer.emit(windowControlsChannel, {}, Number.POSITIVE_INFINITY)
      stop()
      electron.renderer.emit(windowControlsChannel, {}, 0)
      expect(insets).toEqual([74])
    })
  })
})

describe("following other machines, in the page", () => {
  const machine = "6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f"

  it("asks for a port to a machine by its id, and the port reaches the page as a window message", () => {
    const posted = vi.fn<(message: unknown, origin: string, transfer: unknown[]) => void>()
    vi.stubGlobal("window", { postMessage: posted })
    try {
      electron.exposed.requestMachine?.("request-1", machine)
      electron.exposed.requestMachine?.("request-2", 7 as unknown as string)
      expect(electron.messages).toEqual([[machinePortChannel, { id: "request-1", machine }]])
      const port = {}
      electron.renderer.emit(machinePortChannel, { ports: [port] }, "request-1")
      expect(posted).toHaveBeenCalledWith({ type: machinePortMessage, id: "request-1" }, "*", [
        port,
      ])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("asks to be told the access on listening, and passes on only a valid one", () => {
    const heard: unknown[] = []
    const stop = electron.exposed.watchMachineAccess!((access) => heard.push(access))
    expect(electron.sent).toEqual([machineAccessRequestChannel])
    electron.renderer.emit(machineAccessChannel, {}, { [machine]: "signed-out" })
    electron.renderer.emit(machineAccessChannel, {}, { [machine]: "banned" })
    electron.renderer.emit(machineAccessChannel, {}, "nope")
    stop()
    electron.renderer.emit(machineAccessChannel, {}, {})
    expect(heard).toEqual([{ [machine]: "signed-out" }])
  })

  it("signs in on a machine, and resolves whether main got a credential", async () => {
    electron.answer = true
    expect(await electron.exposed.signInMachine!(machine)).toBe(true)
    expect(electron.messages).toEqual([[machineSignInChannel, machine]])
    electron.answer = "yes"
    expect(await electron.exposed.signInMachine!(machine)).toBe(false)
    expect(await electron.exposed.signInMachine!(7 as unknown as string)).toBe(false)
  })
})
