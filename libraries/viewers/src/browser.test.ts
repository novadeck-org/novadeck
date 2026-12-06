import "./browser.css"
import { afterEach, describe as context, describe, expect, it, vi } from "vitest"

import {
  fadeMs,
  freshenMs,
  keepMs,
  minZoom,
  mountBrowser,
  scrollWaitMs,
  uncoverMs,
  type BrowserContent,
  type BrowserOptions,
  type Load,
  type PageMenu,
  type Place,
  type Trouble,
} from "./browser.js"
import { desktopWidth, framingOf, phoneBezel, phoneMargin, zoomedShare } from "./browser/framing.js"
import { chromeMajorOf, phoneScreen, phoneUserAgent } from "./browser/phone.js"
import { tiltMaxDeg, tiltPerPx, tiltStartPx, tiltToward } from "./browser/tilt.js"
import type { ViewerState } from "./index.js"

const panes: HTMLElement[] = []
afterEach(() => {
  for (const pane of panes.splice(0)) pane.remove()
})

const paneIn = (): HTMLElement => {
  const pane = document.createElement("div")
  pane.style.cssText = "display: flex; flex-direction: column; height: 300px; width: 400px"
  document.body.append(pane)
  panes.push(pane)
  return pane
}

const pageOf = (pane: HTMLElement): HTMLElement => pane.querySelector("webview")!

// A <webview> as Electron makes it once attached: its methods work, here at a place.
const attach = (page: HTMLElement, at: Place, calls: string[] = []): void => {
  Object.assign(page, {
    getURL: () => at.url,
    canGoBack: () => at.back,
    canGoForward: () => at.forward,
    goBack: () => calls.push("back"),
    goForward: () => calls.push("forward"),
    reload: () => calls.push("reload"),
    setAudioMuted: (muted: boolean) => calls.push(`muted ${muted}`),
  })
}

const event = (type: string, fields: Record<string, unknown> = {}): Event =>
  Object.assign(new Event(type), fields)

const live = (pane: HTMLElement, on: BrowserOptions["on"] = {}, url = "http://localhost:5173/") =>
  mountBrowser(pane, {
    content: { url },
    label: url,
    live: true,
    partition: "pages",
    on,
  })

describe("the browser viewer", () => {
  context("with live pages", () => {
    it("makes its page with the pages' session and allowpopups, before it attaches", () => {
      const pane = paneIn()
      live(pane)
      const page = pageOf(pane)
      expect(page.getAttribute("partition")).toBe("pages")
      // Electron reads it only as an attribute, as the view attaches.
      expect(page.getAttribute("allowpopups")).toBe("")
      expect(page.getAttribute("src")).toBe("http://localhost:5173/")
    })

    it("reports where the page goes, once it's attached", () => {
      const pane = paneIn()
      const places: Place[] = []
      live(pane, { navigate: (place) => places.push(place) })
      const page = pageOf(pane)
      // Not attached yet: nothing to read.
      page.dispatchEvent(event("did-navigate"))
      expect(places).toEqual([])
      attach(page, { url: "http://localhost:5173/about", back: true, forward: false })
      page.dispatchEvent(event("did-navigate"))
      expect(places).toEqual([{ url: "http://localhost:5173/about", back: true, forward: false }])
    })

    it("reports its load as it starts, ends and fails, a replaced load not failing", () => {
      const pane = paneIn()
      const loads: Load[] = []
      live(pane, { load: (load) => loads.push(load) })
      const page = pageOf(pane)
      attach(page, { url: "http://localhost:5173/", back: false, forward: false })
      expect(pane.querySelector(".browser-viewer")!.getAttribute("data-load")).toBe("loading")
      page.dispatchEvent(event("did-stop-loading"))
      page.dispatchEvent(event("did-start-loading"))
      page.dispatchEvent(event("did-fail-load", { errorCode: -3, isMainFrame: true }))
      page.dispatchEvent(event("did-fail-load", { errorCode: -105, isMainFrame: false }))
      expect(loads).toEqual(["loading", "ready", "loading"])
      page.dispatchEvent(event("did-fail-load", { errorCode: -105, isMainFrame: true }))
      page.dispatchEvent(event("did-stop-loading"))
      expect(loads).toEqual(["loading", "ready", "loading", "failed"])
      expect(pane.querySelector(".browser-viewer")!.getAttribute("data-load")).toBe("failed")
      page.dispatchEvent(event("did-start-loading"))
      page.dispatchEvent(event("render-process-gone"))
      expect(loads.at(-1)).toBe("failed")
    })

    it("keeps its ground under the page only until it paints, not through later loads", () => {
      const pane = paneIn()
      pane.style.setProperty("--browser-page-bg", "rgb(255, 255, 255)")
      live(pane)
      const page = pageOf(pane)
      attach(page, { url: "http://localhost:5173/", back: false, forward: false })
      const ground = (): string => getComputedStyle(page).backgroundColor
      page.dispatchEvent(event("did-start-loading"))
      expect(ground()).toBe("rgb(255, 255, 255)")
      // Painting its own, nothing is under it: a page drawn a device pixel short shows no
      // line, though what it waits on hasn't loaded.
      page.dispatchEvent(event("dom-ready"))
      expect(ground()).toBe("rgba(0, 0, 0, 0)")
      page.dispatchEvent(event("did-stop-loading"))
      // A later load keeps the last frame over it.
      page.dispatchEvent(event("did-start-loading"))
      expect(ground()).toBe("rgba(0, 0, 0, 0)")
    })

    it("goes back, forward and reloads when asked, and stays quiet when told", () => {
      const pane = paneIn()
      const calls: string[] = []
      const viewer = live(pane)
      // Before it's attached, asking does nothing, and muting waits for it.
      viewer.muted(true)
      viewer.back()
      attach(pageOf(pane), { url: "http://localhost:5173/", back: true, forward: true }, calls)
      pageOf(pane).dispatchEvent(event("dom-ready"))
      viewer.back()
      viewer.forward()
      viewer.reload()
      viewer.muted(false)
      expect(calls).toEqual(["muted true", "back", "forward", "reload", "muted false"])
    })

    context("shown again", () => {
      const url = "http://localhost:5173/"
      // A page shown at `url`, attached where `at` says, recording what is asked of it.
      const shownAt = (content: BrowserContent, saved?: ViewerState) => {
        const pane = paneIn()
        const loads: Load[] = []
        const viewer = mountBrowser(pane, {
          content,
          label: "page",
          live: true,
          partition: "pages",
          on: { load: (load) => loads.push(load) },
          ...(saved && { saved }),
        })
        const page = pageOf(pane)
        const at = { url, back: false, forward: false }
        const calls: string[] = []
        attach(page, at, calls)
        Object.assign(page, {
          setAudioMuted: () => undefined,
          reloadIgnoringCache: () => calls.push("reload fresh"),
          loadURL: (address: string) => {
            calls.push(`load ${address}`)
            return Promise.resolve()
          },
          executeJavaScript: (code: string) => {
            calls.push(`run ${code}`)
            return Promise.resolve(true)
          },
        })
        const fire = (type: string, fields?: Record<string, unknown>) =>
          page.dispatchEvent(event(type, fields))
        return { viewer, page, at, calls, loads, fire }
      }
      const scrolled = (calls: readonly string[]) =>
        calls.filter((call) => call.startsWith("run ")).map((call) => call.slice(4))

      it("reloads, or goes back where it was shown if the person went elsewhere", () => {
        const { viewer, at, calls, loads, fire } = shownAt({ url, shown: 1 })
        at.url = `${url}work`
        fire("did-stop-loading")
        viewer.update({ url, shown: 2 })
        expect(calls).toEqual([`load ${url}`])
        expect(loads).toEqual(["loading", "ready", "loading"])
        at.url = url
        fire("did-stop-loading")
        viewer.update({ url, shown: 3 })
        expect(calls).toEqual([`load ${url}`, "reload fresh"])
        // The same show, or an older one, loads nothing.
        fire("did-stop-loading")
        viewer.update({ url, shown: 3 })
        viewer.update({ url, shown: 2 })
        expect(calls).toEqual([`load ${url}`, "reload fresh"])
        // An older show arriving late takes nothing back: the latest, read again, is done.
        viewer.update({ url, shown: 3 })
        expect(calls).toEqual([`load ${url}`, "reload fresh"])
      })

      it("reloads the document the person moved within, then goes to the shown fragment", () => {
        const at = `${url}#pricing`
        const { viewer, at: where, calls, loads, fire } = shownAt({ url: at, shown: 1 })
        where.url = `${url}#faq`
        fire("did-stop-loading")
        // Its first load is done, its fragment brought into view.
        calls.splice(0)
        viewer.update({ url: at, shown: 2, scroll: "#plans" })
        // Loading another fragment would only move within what the page held before.
        expect(calls).toEqual(["reload fresh"])
        expect(loads.at(-1)).toBe("loading")
        // Not carried out until it's at the fragment and scrolled.
        expect(viewer.state()).toMatchObject({ browser: { shown: 1 } })
        fire("did-stop-loading")
        expect(calls).toEqual(["reload fresh", `load ${at}`])
        expect(scrolled(calls)).toEqual([])
        where.url = at
        fire("did-navigate-in-page")
        expect(scrolled(calls)).toHaveLength(1)
        expect(viewer.state()).toMatchObject({ browser: { shown: 2 } })
      })

      it("reloads at the fragment it was shown at, going nowhere after", () => {
        const at = `${url}#pricing`
        const { viewer, at: where, calls, fire } = shownAt({ url: at, shown: 1 })
        where.url = at
        fire("did-stop-loading")
        // Its first load is done, its fragment brought into view.
        calls.splice(0)
        viewer.update({ url: at, shown: 2, scroll: "#plans" })
        fire("did-stop-loading")
        expect(calls.filter((call) => !call.startsWith("run "))).toEqual(["reload fresh"])
        expect(scrolled(calls)).toHaveLength(1)
      })

      it("brings the fragment it was shown at into view as it reloads, given no scroll", () => {
        const at = `${url}#pricing`
        const { viewer, at: where, calls, fire } = shownAt({ url: at, shown: 1 })
        where.url = at
        fire("did-stop-loading")
        expect(scrolled(calls)).toHaveLength(1)
        viewer.update({ url: at, shown: 2 })
        fire("did-stop-loading")
        // A reload keeps where the person had scrolled; the show is at its fragment.
        expect(scrolled(calls)).toHaveLength(2)
        expect(scrolled(calls)[1]).toContain(JSON.stringify(`[id=${JSON.stringify("pricing")}]`))
        // An address without one scrolls nowhere, nor does a route or a text directive.
        for (const [shown, address] of [
          [3, url],
          [4, `${url}#/settings`],
          [5, `${url}#!/settings`],
          [6, `${url}#:~:text=Pricing`],
        ] as const) {
          viewer.update({ url: address, shown })
          where.url = address
          fire("did-stop-loading")
        }
        expect(scrolled(calls)).toHaveLength(2)
        // A text directive after an id, or a % that encodes nothing, leaves the id.
        for (const [shown, address, id] of [
          [7, `${url}#plans:~:text=Pro`, "plans"],
          [8, `${url}#100%`, "100%"],
          [9, `${url}#caf%C3%A9`, "café"],
        ] as const) {
          viewer.update({ url: address, shown })
          where.url = address
          fire("did-stop-loading")
          expect(scrolled(calls).at(-1)).toContain(JSON.stringify(`[id=${JSON.stringify(id)}]`))
        }
      })

      it("starts a show over when another comes while its fragment is on the way", () => {
        const at = `${url}#pricing`
        const { viewer, at: where, calls, fire } = shownAt({ url: at, shown: 1 })
        where.url = `${url}#faq`
        fire("did-stop-loading")
        calls.splice(0)
        viewer.update({ url: at, shown: 2, scroll: "#plans" })
        fire("did-stop-loading")
        expect(calls).toEqual(["reload fresh", `load ${at}`])
        // Before the page reached it, a later show: the move waits for nothing now.
        viewer.update({ url: at, shown: 3, scroll: "#team" })
        fire("did-navigate-in-page")
        expect(scrolled(calls)).toEqual([])
        // The later show reloads and goes to its fragment, then scrolls there.
        fire("did-stop-loading")
        expect(calls).toEqual(["reload fresh", `load ${at}`, "reload fresh", `load ${at}`])
        expect(scrolled(calls)).toEqual([])
        where.url = at
        fire("did-navigate-in-page")
        expect(scrolled(calls)).toHaveLength(1)
        expect(scrolled(calls)[0]).toContain(JSON.stringify("#team"))
      })

      it("loads a fragment shown in another document afresh, and scrolls once it has loaded", () => {
        const at = `${url}#pricing`
        const { viewer, at: where, calls, loads, fire } = shownAt({ url: at, shown: 1 })
        where.url = `${url}other`
        fire("did-stop-loading")
        // Its first load is done, its fragment brought into view.
        calls.splice(0)
        viewer.update({ url: at, shown: 2, scroll: "#plans" })
        expect(calls).toEqual([`load ${at}`])
        expect(loads.at(-1)).toBe("loading")
        where.url = at
        fire("did-stop-loading")
        expect(scrolled(calls)).toHaveLength(1)
      })

      it("loads the page again for an address without the fragment the person went to", () => {
        const { viewer, at: where, calls, loads, fire } = shownAt({ url, shown: 1 })
        where.url = `${url}#install`
        fire("did-stop-loading")
        viewer.update({ url, shown: 2, scroll: "#pricing" })
        expect(calls).toEqual([`load ${url}`])
        expect(loads.at(-1)).toBe("loading")
        // Not on the page being replaced: on the one that loads.
        expect(scrolled(calls)).toEqual([])
        where.url = url
        fire("did-stop-loading")
        expect(scrolled(calls)).toHaveLength(1)
      })

      it("loads the shown address again when shown before its last show's load got there", () => {
        const { viewer, at: where, calls, fire } = shownAt({ url, shown: 1 })
        where.url = `${url}other`
        fire("did-stop-loading")
        viewer.update({ url, shown: 2 })
        fire("did-start-loading")
        // Still where the person went: a reload would go back there.
        viewer.update({ url, shown: 3, scroll: "#a" })
        expect(calls).toEqual([`load ${url}`, `load ${url}`])
      })

      it("lets a fragment go when the person leaves its document while it reloads", () => {
        const at = `${url}#pricing`
        const { viewer, at: where, calls, fire } = shownAt({ url: at, shown: 1 })
        where.url = `${url}#faq`
        fire("did-stop-loading")
        // Its first load is done, its fragment brought into view.
        calls.splice(0)
        viewer.update({ url: at, shown: 2, scroll: "#plans" })
        where.url = `${url}docs`
        fire("did-stop-loading")
        expect(calls).toEqual(["reload fresh"])
        expect(viewer.state()).toMatchObject({ browser: { shown: 2 } })
      })

      it("scrolls once the page itself, not a frame in it, reaches the shown fragment", () => {
        const at = `${url}#pricing`
        const { viewer, at: where, calls, fire } = shownAt({ url: at, shown: 1 })
        where.url = `${url}#faq`
        fire("did-stop-loading")
        // Its first load is done, its fragment brought into view.
        calls.splice(0)
        viewer.update({ url: at, shown: 2, scroll: "#plans" })
        fire("did-stop-loading")
        fire("did-navigate-in-page", { isMainFrame: false })
        expect(scrolled(calls)).toEqual([])
        where.url = at
        fire("did-navigate-in-page", { isMainFrame: true })
        expect(scrolled(calls)).toHaveLength(1)
      })

      it("reloads when shown during a later load, as the person's click", () => {
        const { viewer, calls, fire } = shownAt({ url, shown: 1 })
        fire("did-stop-loading")
        fire("did-start-loading")
        viewer.update({ url, shown: 2 })
        expect(calls).toEqual(["reload fresh"])
      })

      it("leaves a load of its address under way be, as its first", () => {
        const { viewer, calls, fire } = shownAt({ url, shown: 1 })
        viewer.update({ url, shown: 2 })
        expect(calls).toEqual([])
        // A first load that ended in a crash, with no stop, is reloaded.
        fire("render-process-gone")
        viewer.update({ url, shown: 3 })
        expect(calls).toEqual(["reload fresh"])
      })

      it("brings the show's element into view once the page has loaded", async () => {
        const { viewer, calls, fire } = shownAt({ url, shown: 1, scroll: "#pricing" })
        expect(scrolled(calls)).toEqual([])
        fire("did-stop-loading")
        expect(scrolled(calls)).toHaveLength(1)
        // It runs in the page, here this one, the selector given as a string, never as code.
        const section = document.createElement("section")
        section.id = "pricing"
        let revealed = 0
        section.scrollIntoView = () => void (revealed += 1)
        document.body.append(section)
        try {
          await expect(new Function(`return ${scrolled(calls)[0]!}`)()).resolves.toBe(true)
        } finally {
          section.remove()
        }
        expect(revealed).toBe(1)
        // A failed load drops it; a later show scrolls again.
        viewer.update({ url, shown: 2, scroll: '"]; alert(1); ["' })
        fire("did-fail-load", { errorCode: -105, isMainFrame: true })
        fire("did-stop-loading")
        expect(scrolled(calls)).toHaveLength(1)
        viewer.update({ url, shown: 3, scroll: '"]; alert(1); ["' })
        fire("did-stop-loading")
        expect(scrolled(calls)[1]).toContain(JSON.stringify('"]; alert(1); ["'))
      })

      it("waits a while for the element of a page that draws itself, and gives up", async () => {
        vi.useFakeTimers()
        try {
          const { calls, fire } = shownAt({ url, shown: 1, scroll: "#late" })
          fire("did-stop-loading")
          const run = (): Promise<unknown> => new Function(`return ${scrolled(calls)[0]!}`)()
          let revealed = 0
          const late = run()
          const element = document.createElement("div")
          element.id = "late"
          element.scrollIntoView = () => void (revealed += 1)
          document.body.append(element)
          await vi.advanceTimersByTimeAsync(0)
          await expect(late).resolves.toBe(true)
          expect(revealed).toBe(1)
          element.remove()
          const never = run()
          await vi.advanceTimersByTimeAsync(scrollWaitMs)
          await expect(never).resolves.toBe(false)
        } finally {
          vi.useRealTimers()
        }
      })

      it("carries out each show once, however often a viewer mounts for it", () => {
        const first = shownAt({ url, shown: 2, scroll: "#a" })
        first.at.url = `${url}work`
        first.fire("did-stop-loading")
        expect(scrolled(first.calls)).toHaveLength(1)
        const state = first.viewer.state()
        first.viewer.destroy()

        // The same show: where the person had taken it, and no scroll.
        const again = shownAt({ url, shown: 2, scroll: "#a" }, state)
        expect(again.page.getAttribute("src")).toBe(`${url}work`)
        again.fire("did-stop-loading")
        expect(scrolled(again.calls)).toEqual([])

        // A later show, made while no viewer was there: at its address, scrolled.
        const later = shownAt({ url, shown: 3, scroll: "#b" }, state)
        expect(later.page.getAttribute("src")).toBe(url)
        later.fire("did-stop-loading")
        expect(scrolled(later.calls)).toHaveLength(1)

        // A show let go before its scroll: the next viewer still scrolls for it.
        later.viewer.update({ url, shown: 4, scroll: "#c" })
        const early = later.viewer.state()
        later.viewer.destroy()
        const next = shownAt({ url, shown: 4, scroll: "#c" }, early)
        next.fire("did-stop-loading")
        expect(scrolled(next.calls)).toHaveLength(1)
      })
    })

    it("goes nowhere a person asks as a snapshot", () => {
      const pane = paneIn()
      const viewer = mountBrowser(pane, {
        content: { url: "http://localhost:5173/" },
        label: "page",
        live: false,
        partition: "pages",
      })
      expect(viewer.visit("https://example.com/")).toBe(false)
      expect(viewer.state()).toMatchObject({ browser: { at: "http://localhost:5173/" } })
    })

    it("keeps a snapshot at the latest show, whatever arrives late", () => {
      const pane = paneIn()
      const viewer = mountBrowser(pane, {
        content: { url: "http://localhost:5173/new", shown: 2 },
        label: "page",
        live: false,
        partition: "pages",
      })
      viewer.update({ url: "http://localhost:5173/old", shown: 1 })
      expect(viewer.state()).toMatchObject({
        browser: { url: "http://localhost:5173/new", shown: 2 },
      })
    })

    it("tells the page's title", () => {
      const pane = paneIn()
      const titles: string[] = []
      live(pane, { title: (title) => titles.push(title) })
      pageOf(pane).dispatchEvent(event("page-title-updated", { title: "Studio" }))
      expect(titles).toEqual(["Studio"])
    })

    it("opens where the person had taken the page, from its state", () => {
      const first = paneIn()
      const viewer = live(first)
      attach(pageOf(first), { url: "http://localhost:5173/work", back: true, forward: false })
      pageOf(first).dispatchEvent(event("did-navigate"))
      const state = viewer.state()
      viewer.destroy()
      expect(first.children).toHaveLength(0)

      const again = paneIn()
      mountBrowser(again, {
        content: { url: "http://localhost:5173/" },
        label: "page",
        saved: state,
        live: true,
        partition: "pages",
      })
      expect(pageOf(again).getAttribute("src")).toBe("http://localhost:5173/work")

      const other = paneIn()
      mountBrowser(other, {
        content: { url: "https://example.com/" },
        label: "page",
        saved: state,
        live: true,
        partition: "pages",
      })
      expect(pageOf(other).getAttribute("src")).toBe("https://example.com/")
    })

    it("goes to a new address it's given, and keeps it as where it is until it's there", () => {
      const pane = paneIn()
      const places: Place[] = []
      const viewer = live(pane, { navigate: (place) => places.push(place) })
      viewer.update({ url: "https://example.com/" })
      expect(pageOf(pane).getAttribute("src")).toBe("https://example.com/")
      expect(places.at(-1)?.url).toBe("https://example.com/")
      const again = paneIn()
      mountBrowser(again, {
        content: { url: "https://example.com/" },
        label: "page",
        saved: viewer.state(),
        live: true,
        partition: "pages",
      })
      expect(pageOf(again).getAttribute("src")).toBe("https://example.com/")
    })

    it("goes to no address but an http(s) one once its page has attached", () => {
      const pane = paneIn()
      const viewer = live(pane)
      for (const url of ["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd"])
        viewer.update({ url })
      expect(pageOf(pane).getAttribute("src")).toBe("http://localhost:5173/")
    })

    it("says where it's going when it opens where the person had taken the page", () => {
      const first = paneIn()
      const viewer = live(first)
      attach(pageOf(first), { url: "http://localhost:5173/work", back: true, forward: false })
      pageOf(first).dispatchEvent(event("did-navigate"))
      const places: Place[] = []
      mountBrowser(paneIn(), {
        content: { url: "http://localhost:5173/" },
        label: "page",
        saved: viewer.state(),
        live: true,
        partition: "pages",
        on: { navigate: (place) => places.push(place) },
      })
      expect(places.map((place) => place.url)).toEqual(["http://localhost:5173/work"])
    })

    it("opens at its address when where it was kept is no web page's", () => {
      const first = paneIn()
      const viewer = live(first)
      attach(pageOf(first), { url: "about:blank", back: false, forward: false })
      pageOf(first).dispatchEvent(event("did-navigate"))
      const again = paneIn()
      mountBrowser(again, {
        content: { url: "http://localhost:5173/" },
        label: "page",
        saved: viewer.state(),
        live: true,
        partition: "pages",
      })
      expect(pageOf(again).getAttribute("src")).toBe("http://localhost:5173/")
    })

    it("loads no address but an http(s) one it was given, though kept where it attached", () => {
      const content = { url: "data:text/html,x" }
      const first = paneIn()
      const viewer = mountBrowser(first, { content, label: "page", live: true, partition: "pages" })
      attach(pageOf(first), { url: "http://localhost:5173/", back: false, forward: false })
      pageOf(first).dispatchEvent(event("did-navigate"))
      const again = paneIn()
      const resumed = mountBrowser(again, {
        content,
        label: "page",
        saved: viewer.state(),
        live: true,
        partition: "pages",
      })
      expect(pageOf(again).getAttribute("src")).toBe("http://localhost:5173/")
      // Asked to reload before it attached, it goes again once its first load is done.
      resumed.reload()
      const calls: string[] = []
      attach(pageOf(again), { url: "http://localhost:5173/", back: false, forward: false }, calls)
      Object.assign(pageOf(again), {
        reloadIgnoringCache: () => calls.push("reload fresh"),
        loadURL: (address: string) => {
          calls.push(`load ${address}`)
          return Promise.resolve()
        },
      })
      pageOf(again).dispatchEvent(event("did-stop-loading"))
      expect(calls.filter((call) => call.startsWith("load "))).toEqual([])
      expect(pageOf(again).getAttribute("src")).toBe("http://localhost:5173/")
    })

    it("doesn't load its page again to restore where it already is", () => {
      const pane = paneIn()
      const viewer = live(pane)
      const page = pageOf(pane)
      let set = 0
      const setAttribute = page.setAttribute.bind(page)
      page.setAttribute = (name: string, value: string) => {
        if (name === "src") set += 1
        setAttribute(name, value)
      }
      viewer.restore(viewer.state())
      expect(set).toBe(0)
    })
  })

  context("framing its page", () => {
    // The page's view, attached, keeping the zoom it's given, as Electron's does.
    const zoomed = (pane: HTMLElement): HTMLElement & { zoom: number } => {
      const page = pageOf(pane) as HTMLElement & { zoom: number }
      if (!("setZoomFactor" in page)) {
        Object.assign(page, {
          zoom: 1,
          setZoomFactor: (factor: number) => (page.zoom = factor),
        })
        page.dispatchEvent(event("did-attach"))
      }
      return page
    }
    // The page as it lays out, its view's own box over its zoom, and its view as it's drawn on
    // screen, scaled or not.
    const boxes = (pane: HTMLElement) => {
      const page = zoomed(pane)
      const drawn = page.getBoundingClientRect()
      const viewer = pane.querySelector(".browser-viewer")!.getBoundingClientRect()
      // To the pixel: zoomed a hair under its drawn width, it lays out a hair over its own.
      const laid = (length: number) => Math.round(length / page.zoom)
      return {
        laid: [laid(page.offsetWidth), laid(page.offsetHeight)],
        // To the pixel: scaled, it can fall a hair short of one.
        drawn: [drawn.left - viewer.left, drawn.top - viewer.top, drawn.width, drawn.height].map(
          Math.round,
        ),
      }
    }

    it("lays out as a desktop's window, scaled down to fit a narrower viewer", () => {
      const pane = paneIn()
      live(pane)
      expect(pane.querySelector(".browser-viewer")!.getAttribute("data-size")).toBe("desktop")
      expect(boxes(pane)).toEqual({
        laid: [desktopWidth, (300 * desktopWidth) / 400],
        drawn: [0, 0, 400, 300],
      })
    })

    it("zooms its page out in a view as big as it's drawn, never scaling the view", async () => {
      const pane = paneIn()
      live(pane)
      const page = zoomed(pane)
      expect(page.zoom).toBeCloseTo(400 / desktopWidth, 4)
      // A hair under, so it lays out at least as wide as a desktop's window, never a pixel short.
      expect(page.zoom).toBeLessThan(400 / desktopWidth)
      expect(pane.querySelector(".browser-viewer")!.hasAttribute("data-zoomed")).toBe(true)
      expect(getComputedStyle(page).transform).toBe("none")
      expect([page.offsetWidth, page.offsetHeight]).toEqual([400, 300])
      // Zoomed again as it resizes, and not at all once it fills the viewer as it is.
      pane.style.width = "512px"
      await expect.poll(() => page.zoom).toBeCloseTo(0.5, 4)
      pane.style.width = `${desktopWidth + 100}px`
      await expect.poll(() => page.zoom).toBe(1)
      expect(pane.querySelector(".browser-viewer")!.hasAttribute("data-zoomed")).toBe(false)
    })

    it("zooms a page drawn between device pixels by its whole ones, so it lays out no narrower", async () => {
      const pane = paneIn()
      pane.style.width = "400.6px"
      live(pane)
      const page = zoomed(pane)
      // Once its resize reports the fraction: 400 whole pixels, a hair under.
      await expect.poll(() => page.zoom * desktopWidth).toBeCloseTo(400, 1)
      expect(page.zoom * desktopWidth).toBeLessThan(400)
    })

    it("zooms a page each time it commits and is ready, as one that attached late", () => {
      const pane = paneIn()
      live(pane)
      const page = zoomed(pane)
      page.zoom = 1
      page.dispatchEvent(event("dom-ready"))
      expect(page.zoom).toBeCloseTo(400 / desktopWidth, 4)
      // And as each document commits, should Chromium have let a reload's zoom go.
      page.zoom = 1
      page.dispatchEvent(event("did-navigate"))
      expect(page.zoom).toBeCloseTo(400 / desktopWidth, 4)
    })

    it("has the app zoom its page, as a factor of its own zoom, where it can", async () => {
      const pane = paneIn()
      const asked: [number, number][] = []
      let answer = true
      mountBrowser(pane, {
        content: { url: "http://localhost:5173/" },
        label: "page",
        live: true,
        partition: "pages",
        zoom: async (id, factor) => {
          asked.push([id, factor])
          return answer
        },
      })
      const page = pageOf(pane) as HTMLElement & { zoom?: number }
      Object.assign(page, {
        getWebContentsId: () => 7,
        setZoomFactor: (factor: number) => (page.zoom = factor),
      })
      page.dispatchEvent(event("did-attach"))
      await expect.poll(() => asked.length).toBe(1)
      expect(asked[0]![0]).toBe(7)
      expect(asked[0]![1]).toBeCloseTo(400 / desktopWidth, 4)
      expect(page.zoom).toBeUndefined()
      // Where the app can't, the view zooms itself.
      answer = false
      page.dispatchEvent(event("dom-ready"))
      await expect.poll(() => page.zoom).toBeCloseTo(400 / desktopWidth, 4)
    })

    it("zooms a phone in past the app's own, and never lets a late refusal undo a newer zoom", async () => {
      const pane = paneIn()
      pane.style.width = "520px"
      pane.style.height = "560px"
      const answers: ((done: boolean) => void)[] = []
      const asked: number[] = []
      mountBrowser(pane, {
        content: { url: "http://localhost:5173/" },
        label: "page",
        live: true,
        partition: "pages",
        size: "phone",
        zoom: (_id, factor) =>
          new Promise((done) => {
            asked.push(factor)
            answers.push(done)
          }),
      })
      const page = pageOf(pane) as HTMLElement & { zoom?: number }
      Object.assign(page, {
        getWebContentsId: () => 7,
        setZoomFactor: (factor: number) => (page.zoom = factor),
      })
      page.dispatchEvent(event("did-attach"))
      await expect.poll(() => asked.length).toBe(1)
      const root = pane.querySelector<HTMLElement>(".browser-viewer")!
      root.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: 8, clientY: 280 }))
      page.dispatchEvent(event("dom-ready"))
      await expect.poll(() => asked.length).toBeGreaterThan(1)
      // The zoom asked for is more than the fit's, and as the app can zoom it is more than 1.
      expect(Math.max(...asked)).toBeGreaterThan(asked[0]!)
      // The newest is answered, the older refused after: its factor isn't set.
      answers.at(-1)!(true)
      answers[0]!(false)
      await new Promise((done) => setTimeout(done, 30))
      expect(page.zoom).toBeUndefined()
      // But the latest, refused, is set by the view itself.
      const latest = asked.at(-1)!
      page.dispatchEvent(event("dom-ready"))
      await expect.poll(() => asked.length).toBeGreaterThan(2)
      answers.at(-1)!(false)
      await expect.poll(() => page.zoom).toBeCloseTo(latest, 4)
    })

    it("scales a page down, not zooming it, past the least a page zooms", () => {
      const pane = paneIn()
      pane.style.width = `${desktopWidth * (minZoom / 2)}px`
      live(pane)
      const page = zoomed(pane)
      expect(page.zoom).toBe(1)
      expect(pane.querySelector(".browser-viewer")!.hasAttribute("data-zoomed")).toBe(false)
      expect(getComputedStyle(page).transform).not.toBe("none")
      expect(boxes(pane).laid[0]).toBe(desktopWidth)
    })

    it("fills a viewer as wide as a desktop's window, as it is", async () => {
      const pane = paneIn()
      pane.style.width = `${desktopWidth + 100}px`
      live(pane)
      expect(boxes(pane)).toEqual({
        laid: [desktopWidth + 100, 300],
        drawn: [0, 0, desktopWidth + 100, 300],
      })
      // Narrower, it's scaled down to fit again.
      pane.style.width = "640px"
      await expect.poll(() => boxes(pane).laid).toEqual([desktopWidth, (300 * desktopWidth) / 640])
      expect(boxes(pane).drawn).toEqual([0, 0, 640, 300])
    })

    it("lays out as a phone's screen when told, back to a desktop's when told again", async () => {
      const pane = paneIn()
      const room = phoneBezel + phoneMargin
      // Room for half a phone's width, its frame beside it, and more than its height.
      pane.style.width = `${phoneScreen.width / 2 + 2 * room}px`
      pane.style.height = "1000px"
      const viewer = mountBrowser(pane, {
        content: { url: "http://localhost:5173/" },
        label: "page",
        live: true,
        partition: "pages",
        size: "phone",
      })
      expect(pane.querySelector(".browser-viewer")!.getAttribute("data-size")).toBe("phone")
      // A phone's shape, scaled down whole to fit, in the middle.
      const half = [phoneScreen.width / 2, phoneScreen.height / 2]
      expect(boxes(pane).laid).toEqual([phoneScreen.width, phoneScreen.height])
      expect(boxes(pane).drawn).toEqual([room, (1000 - half[1]!) / 2, half[0], half[1]])
      // Zoomed out in a view as big as it's drawn, as a desktop's is, for its popups to land
      // where it draws them; it lays out a screen wide all the same (the boxes above).
      expect(zoomed(pane).zoom).toBeCloseTo(0.5, 3)
      expect(pageOf(pane).offsetWidth).toBe(half[0])
      expect(pane.querySelector(".browser-viewer")!.hasAttribute("data-zoomed")).toBe(true)
      viewer.size("desktop")
      // So narrow a desktop's window is scaled down, past the least a page zooms.
      expect(zoomed(pane).zoom).toBe(1)
      expect(boxes(pane).laid[0]).toBe(desktopWidth)
      expect(boxes(pane).drawn).toEqual([0, 0, phoneScreen.width / 2 + 2 * room, 1000])
      viewer.size("phone")
      // Shorter than a phone: smaller, not squatter.
      pane.style.width = "801px"
      pane.style.height = `${phoneScreen.height / 2 + 2 * room}px`
      await expect
        .poll(() => boxes(pane).drawn)
        .toEqual([(801 - half[0]!) / 2, room, half[0], half[1]])
      expect(boxes(pane).laid).toEqual([phoneScreen.width, phoneScreen.height])
      viewer.size("phone")
      pane.style.width = "800px"
      pane.style.height = "1000px"
      // Room for the whole screen: as big as a phone's, centred.
      await expect
        .poll(() => boxes(pane).drawn)
        .toEqual([205, 78, phoneScreen.width, phoneScreen.height])
      expect(boxes(pane).laid).toEqual([phoneScreen.width, phoneScreen.height])
      // At its own size it isn't zoomed at all.
      expect(zoomed(pane).zoom).toBe(1)
      expect(pane.querySelector(".browser-viewer")!.hasAttribute("data-zoomed")).toBe(false)
    })

    it("scales a phone down, not zooming it, past the least a page zooms, as a desktop", () => {
      const pane = paneIn()
      const room = 2 * (phoneBezel + phoneMargin)
      pane.style.width = `${phoneScreen.width * (minZoom / 2) + room}px`
      pane.style.height = "1000px"
      mountBrowser(pane, {
        content: { url: "http://localhost:5173/" },
        label: "page",
        live: true,
        partition: "pages",
        size: "phone",
      })
      const page = zoomed(pane)
      expect(page.zoom).toBe(1)
      expect([page.offsetWidth, page.offsetHeight]).toEqual([phoneScreen.width, phoneScreen.height])
      expect(getComputedStyle(page).transform).not.toBe("none")
    })

    context("a phone's page with no mobile viewport tag", () => {
      const mounted = (size: "desktop" | "phone", content: () => string | null) => {
        const pane = paneIn()
        const told: boolean[] = []
        const viewer = mountBrowser(pane, {
          content: { url: "http://localhost:5173/" },
          label: "page",
          live: true,
          partition: "pages",
          size,
          on: { unmobile: (unmobile) => told.push(unmobile) },
        })
        const page = pageOf(pane)
        Object.assign(page, {
          executeJavaScript: async () => content(),
          insertCSS: async () => "key",
        })
        return { page, viewer, told }
      }

      it("is told of at a phone's size, as each document is ready, and not of one that has it", async () => {
        let tag: string | null = null
        const { page, told } = mounted("phone", () => tag)
        page.dispatchEvent(event("dom-ready"))
        await expect.poll(() => told).toEqual([true])
        // Another document, which has the tag: the notice goes.
        tag = "width=device-width, initial-scale=1"
        page.dispatchEvent(event("dom-ready"))
        await expect.poll(() => told).toEqual([true, false])
        // A fixed width isn't a phone's.
        tag = "width=500"
        page.dispatchEvent(event("dom-ready"))
        await expect.poll(() => told).toEqual([true, false, true])
      })

      it("goes at a desktop's size, and isn't told of there", async () => {
        const { page, viewer, told } = mounted("desktop", () => null)
        page.dispatchEvent(event("dom-ready"))
        viewer.size("phone")
        await expect.poll(() => told).toEqual([true])
        viewer.size("desktop")
        expect(told).toEqual([true, false])
        page.dispatchEvent(event("dom-ready"))
        await new Promise((done) => setTimeout(done, 30))
        expect(told).toEqual([true, false])
      })

      it("ignores a read that answers after a newer one", async () => {
        const answers: ((content: string | null) => void)[] = []
        const pane = paneIn()
        const told: boolean[] = []
        mountBrowser(pane, {
          content: { url: "http://localhost:5173/" },
          label: "page",
          live: true,
          partition: "pages",
          size: "phone",
          on: { unmobile: (unmobile) => told.push(unmobile) },
        })
        const page = pageOf(pane)
        Object.assign(page, {
          executeJavaScript: (code: string) =>
            code.includes("viewport")
              ? new Promise((done) => answers.push(done as (content: string | null) => void))
              : Promise.resolve(undefined),
          insertCSS: async () => "key",
        })
        page.dispatchEvent(event("dom-ready"))
        page.dispatchEvent(event("dom-ready"))
        expect(answers).toHaveLength(2)
        answers[1]!("width=device-width")
        answers[0]!(null)
        await new Promise((done) => setTimeout(done, 30))
        expect(told).toEqual([])
      })
    })

    it("hides a phone's page's own scrollbar in each document it loads, and only a phone's", async () => {
      const pane = paneIn()
      const viewer = live(pane)
      const page = pageOf(pane)
      const calls: string[] = []
      attach(page, { url: "http://localhost:5173/", back: false, forward: false }, calls)
      let keys = 0
      Object.assign(page, {
        insertCSS: async (css: string) => {
          calls.push(`insert ${css}`)
          return `key ${++keys}`
        },
        removeInsertedCSS: async (key: string) => {
          calls.push(`remove ${key}`)
        },
      })
      page.dispatchEvent(event("dom-ready"))
      expect(calls.filter((call) => call.startsWith("insert"))).toEqual([])
      viewer.size("phone")
      // Another document, which has none of the last one's.
      page.dispatchEvent(event("dom-ready"))
      viewer.size("desktop")
      await expect
        .poll(() => calls.filter((call) => /^(insert|remove)/.test(call)))
        .toEqual([
          "insert html { scrollbar-width: none !important; }",
          "insert html { scrollbar-width: none !important; }",
          // Both, as dom-ready can come for the document the first went in.
          "remove key 1",
          "remove key 2",
        ])
    })

    it("tilts a phone as the person drags across its stage, flat again when let go", () => {
      // The tests' browser prefers reduced motion: the phone goes where it's pushed at once.
      const pane = paneIn()
      const viewer = live(pane)
      const root = pane.querySelector<HTMLElement>(".browser-viewer")!
      const pointer = (type: string, target: Element, x: number, y: number) =>
        target.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            button: 0,
            buttons: type === "pointerup" ? 0 : 1,
            pointerId: 1,
            clientX: x,
            clientY: y,
          }),
        )
      const turned = () => [
        Number(root.style.getPropertyValue("--browser-tilt-x")),
        Number(root.style.getPropertyValue("--browser-tilt-y")),
      ]
      // A desktop's page doesn't turn.
      pointer("pointerdown", root, 10, 10)
      expect(root.hasAttribute("data-tilting")).toBe(false)
      viewer.size("phone")
      // Nor does a press on the page itself.
      pointer("pointerdown", pageOf(pane), 10, 10)
      expect(root.hasAttribute("data-tilting")).toBe(false)
      pointer("pointerdown", root, 10, 10)
      // Not until it has moved a little: a click isn't a tilt.
      expect(root.hasAttribute("data-tilting")).toBe(false)
      pointer("pointermove", root, 10 + tiltStartPx - 1, 10)
      expect(root.hasAttribute("data-tilting")).toBe(false)
      expect(turned()).toEqual([0, 0])
      pointer("pointermove", root, 10 + 40, 10 - 20)
      expect(root.hasAttribute("data-tilting")).toBe(true)
      expect(turned()[0]).toBeCloseTo(tiltToward(20), 2)
      expect(turned()[1]).toBeCloseTo(tiltToward(40), 2)
      // However far it's dragged, no further than it turns.
      pointer("pointermove", root, 10 - 4000, 10)
      expect(turned()[1]).toBeCloseTo(-tiltMaxDeg, 1)
      pointer("pointerup", root, 10 - 4000, 10)
      expect(root.hasAttribute("data-tilting")).toBe(false)
      expect(root.hasAttribute("data-settling")).toBe(false)
      expect(turned()).toEqual([0, 0])
      // Let go, a move turns it no more.
      pointer("pointermove", root, 200, 200)
      expect(turned()).toEqual([0, 0])
    })

    it("doesn't tilt for a press on the phone, as where a Grid tile lets it through", () => {
      const pane = paneIn()
      mountBrowser(pane, {
        content: { url: "http://localhost:5173/" },
        label: "page",
        live: true,
        partition: "pages",
        size: "phone",
      })
      const root = pane.querySelector<HTMLElement>(".browser-viewer")!
      const { left, top, width, height } = root.getBoundingClientRect()
      const press = (x: number, y: number) =>
        root.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            button: 0,
            pointerId: 1,
            clientX: x,
            clientY: y,
          }),
        )
      // Its middle, and its frame's edge.
      press(left + width / 2, top + height / 2)
      const phoneWide =
        phoneScreen.width * ((height - 2 * (phoneBezel + phoneMargin)) / phoneScreen.height)
      press(left + (width - phoneWide) / 2 - phoneBezel + 2, top + height / 2)
      expect(root.hasAttribute("data-tilting")).toBe(false)
      // The stage, outside its frame, once the press has moved.
      press(left + 4, top + 4)
      root.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          buttons: 1,
          pointerId: 1,
          clientX: left + 44,
          clientY: top + 4,
        }),
      )
      expect(root.hasAttribute("data-tilting")).toBe(true)
    })

    context("zooming a phone", () => {
      // A viewer with room to zoom: 520 wide and 560 high, where fit is 0.57 and the zoom
      // shows 60% of the phone's height, at 0.81.
      const zoomable = (
        options: Partial<BrowserOptions> & { saved?: ViewerState } = {},
        size = [520, 560],
      ) => {
        const pane = paneIn()
        pane.style.width = `${size[0]}px`
        pane.style.height = `${size[1]}px`
        const viewer = mountBrowser(pane, {
          content: { url: "http://localhost:5173/" },
          label: "page",
          live: true,
          partition: "pages",
          size: "phone",
          ...options,
        })
        const root = pane.querySelector<HTMLElement>(".browser-viewer")!
        const scale = () => Number(root.style.getPropertyValue("--browser-scale"))
        const top = () => parseFloat(root.style.getPropertyValue("--browser-top"))
        const { left: x, top: y } = root.getBoundingClientRect()
        const mouse = (type: string, at: [number, number], init: MouseEventInit = {}) =>
          root.dispatchEvent(
            new MouseEvent(type, {
              bubbles: true,
              cancelable: true,
              clientX: x + at[0],
              clientY: y + at[1],
              ...init,
            }),
          )
        const pointer = (type: string, at: [number, number]) =>
          root.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              button: 0,
              buttons: type === "pointerup" ? 0 : 1,
              pointerId: 1,
              clientX: x + at[0],
              clientY: y + at[1],
            }),
          )
        // The stage beside the phone, and the phone's middle.
        const stage: [number, number] = [8, size[1]! / 2]
        const middle: [number, number] = [size[0]! / 2, size[1]! / 2]
        return { pane, viewer, root, scale, top, mouse, pointer, stage, middle }
      }
      const fit = (height: number) => (height - 2 * (phoneBezel + phoneMargin)) / phoneScreen.height
      const level = (height: number) => (height / zoomedShare - 2 * phoneBezel) / phoneScreen.height

      it("zooms on a double-click around the phone, to where 60% of its height is in view", () => {
        const { pane, root, scale, mouse, stage } = zoomable()
        expect(scale()).toBeCloseTo(fit(560), 6)
        // The stage says so: a zoom in is on offer.
        expect(root.dataset.zoom).toBe("in")
        mouse("dblclick", stage)
        expect(scale()).toBeCloseTo(level(560), 6)
        expect(root.dataset.zoom).toBe("out")
        // The view is as big as the phone's drawn, zoomed to lay out a screen wide.
        const page = zoomed(pane)
        expect(page.offsetWidth).toBe(Math.floor(phoneScreen.width * level(560)))
        expect(page.zoom).toBeCloseTo(page.offsetWidth / phoneScreen.width, 3)
        expect(boxes(pane).laid[0]).toBe(phoneScreen.width)
        expect(root.hasAttribute("data-zoomed")).toBe(true)
        // The view isn't scaled: at rest, its transform only turns it, flat.
        expect(getComputedStyle(page).transform).toBe("matrix(1, 0, 0, 1, 0, 0)")
        // Another brings it back.
        mouse("dblclick", stage)
        expect(scale()).toBeCloseTo(fit(560), 6)
        expect(root.dataset.zoom).toBe("in")
        expect(zoomed(pane).zoom).toBeCloseTo(
          Math.floor(phoneScreen.width * fit(560)) / phoneScreen.width,
          3,
        )
      })

      it("zooms as wide as the viewer less a margin a side in a tall one", () => {
        const { scale, mouse, stage } = zoomable({}, [520, 1100])
        mouse("dblclick", stage)
        expect(scale()).toBeCloseTo((520 - 2 * (phoneBezel + phoneMargin)) / phoneScreen.width, 6)
      })

      it("keeps what's under the pointer where it is as it zooms in", () => {
        const { root, top, scale, mouse } = zoomable()
        const y = 420
        const under = (y - top()) / scale()
        mouse("dblclick", [8, y])
        // Short of either end of the phone's travel, the same pixel of the page is there.
        expect(root.dataset.zoom).toBe("out")
        expect(top()).toBeLessThan(phoneMargin + phoneBezel)
        expect(top() + under * scale()).toBeCloseTo(y, 3)
      })

      it("does nothing for a double-click on the phone, which is the page's", () => {
        const { scale, mouse, middle, root } = zoomable()
        mouse("dblclick", middle)
        expect(scale()).toBeCloseTo(fit(560), 6)
        expect(root.dataset.zoom).toBe("in")
      })

      it("offers nothing where the viewer is too narrow for a zoom to gain", () => {
        const { scale, mouse, root, stage } = zoomable({}, [360, 1000])
        expect(root.dataset.zoom).toBeUndefined()
        const before = scale()
        mouse("dblclick", stage)
        expect(scale()).toBe(before)
        expect(root.dataset.zoom).toBeUndefined()
      })

      it("is for a phone's only", () => {
        const { viewer, mouse, root, stage } = zoomable()
        viewer.size("desktop")
        expect(root.dataset.zoom).toBeUndefined()
        mouse("dblclick", stage)
        expect(root.hasAttribute("data-zoomed")).toBe(true)
        expect(root.style.getPropertyValue("--browser-view-scale")).toBe("")
        viewer.size("phone")
        expect(root.dataset.zoom).toBe("in")
      })

      it("comes back to fit when the pane's Esc asks, and says whether it did", () => {
        const { viewer, scale, mouse, stage } = zoomable()
        // At fit the key is the pane's.
        expect(viewer.unzoom()).toBe(false)
        mouse("dblclick", stage)
        expect(viewer.unzoom()).toBe(true)
        expect(scale()).toBeCloseTo(fit(560), 6)
        expect(viewer.unzoom()).toBe(false)
      })

      it("leaves Esc to the pane while the viewer is too narrow to draw it zoomed", () => {
        const wide = zoomable()
        wide.mouse("dblclick", wide.stage)
        // The pane narrows past where a zoom gains: kept, but not drawn, and no key's.
        wide.pane.style.width = "360px"
        wide.pane.style.height = "1000px"
        return expect
          .poll(() => wide.root.dataset.zoom)
          .toBeUndefined()
          .then(() => {
            expect(wide.viewer.unzoom()).toBe(false)
            // Wide again, it's as it was left.
            wide.pane.style.width = "520px"
            wide.pane.style.height = "560px"
            return expect.poll(() => wide.root.dataset.zoom).toBe("out")
          })
      })

      it("moves up and down by the wheel over the stage, Shift or not", () => {
        const { root, top, mouse } = zoomable()
        const wheel = (init: WheelEventInit) => {
          const turn = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init })
          root.dispatchEvent(turn)
          return turn
        }
        // Not zoomed: nothing to move.
        expect(wheel({ deltaY: 100 }).defaultPrevented).toBe(false)
        expect(wheel({ deltaY: 100, shiftKey: true }).defaultPrevented).toBe(false)
        mouse("dblclick", [8, 0])
        const start = top()
        expect(wheel({ deltaY: 100 }).defaultPrevented).toBe(true)
        expect(top()).toBe(start - 100)
        expect(wheel({ deltaY: 100, shiftKey: true }).defaultPrevented).toBe(true)
        expect(top()).toBeCloseTo(start - 200, 6)
        // Up again, and some browsers send Shift's sideways.
        wheel({ deltaX: -40, deltaY: 0, shiftKey: true })
        expect(top()).toBeCloseTo(start - 160, 6)
        // Ctrl+wheel, a zoom gesture elsewhere, and a sideways swipe move nothing.
        expect(wheel({ deltaY: 100, ctrlKey: true }).defaultPrevented).toBe(false)
        expect(wheel({ deltaX: 100, deltaY: 0 }).defaultPrevented).toBe(false)
        expect(top()).toBeCloseTo(start - 160, 6)
        // A wheel by lines moves it by 40 pixels a line.
        wheel({ deltaY: 1, deltaMode: WheelEvent.DOM_DELTA_LINE })
        expect(top()).toBeCloseTo(start - 200, 6)
        // Never past either bezel's margin, where it leaves the wheel to what's around it.
        wheel({ deltaY: -10_000 })
        expect(top()).toBe(phoneMargin + phoneBezel)
        expect(wheel({ deltaY: -100 }).defaultPrevented).toBe(false)
        wheel({ deltaY: 10_000 })
        const end = top()
        expect(wheel({ deltaY: 10_000 }).defaultPrevented).toBe(false)
        expect(top()).toBe(end)
        expect(end + phoneScreen.height * level(560) + phoneBezel).toBeCloseTo(560 - phoneMargin, 3)
      })

      it("shows a rail that moves it, as the thumb is dragged or the track pressed", () => {
        const { root, top, mouse, stage } = zoomable()
        expect(root.querySelector(".browser-rail")).toBeNull()
        mouse("dblclick", stage)
        const rail = root.querySelector<HTMLElement>(".browser-rail")!
        const thumb = rail.querySelector<HTMLElement>(".browser-rail-thumb")!
        expect(rail.getAttribute("role")).toBe("scrollbar")
        // In the right margin, no wider than 6px, from end to end of the viewer.
        const track = rail.getBoundingClientRect()
        const area = root.getBoundingClientRect()
        expect(track.width).toBe(6)
        expect(area.right - track.right).toBe(5)
        const press = (at: number, type = "pointerdown") =>
          (type === "pointerdown" ? rail : rail).dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              button: 0,
              buttons: type === "pointerup" ? 0 : 1,
              pointerId: 3,
              clientY: at,
            }),
          )
        const middleOf = () => {
          const box = thumb.getBoundingClientRect()
          return box.top + box.height / 2
        }
        const start = top()
        // A press at the bottom of the track takes the thumb there, the phone to its far end.
        press(track.bottom - 1)
        expect(top()).toBeLessThan(start)
        expect(thumb.getBoundingClientRect().bottom).toBeCloseTo(track.bottom, 0)
        // Held by the thumb, dragged up by 30px: the thumb follows by as much.
        const held = middleOf()
        press(held)
        press(held - 30, "pointermove")
        press(held - 30, "pointerup")
        expect(middleOf()).toBeCloseTo(held - 30, 0)
        // By keys too.
        const before = top()
        rail.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }))
        expect(top()).toBeGreaterThan(before)
        expect(top()).toBe(phoneMargin + phoneBezel)
      })

      it("moves by the rail as drawn, in a viewer a zoomed canvas scales", () => {
        const { pane, root, top, mouse, stage } = zoomable()
        mouse("dblclick", stage)
        // The canvas around it zoomed out: the viewer lays out as it did, drawn half the size.
        pane.style.transform = "scale(0.5)"
        pane.style.transformOrigin = "0 0"
        const rail = root.querySelector<HTMLElement>(".browser-rail")!
        const track = rail.getBoundingClientRect()
        expect(track.height).toBeCloseTo(rail.offsetHeight / 2, 0)
        rail.dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            button: 0,
            buttons: 1,
            pointerId: 4,
            clientY: track.bottom - 0.5,
          }),
        )
        // The far end of the track, as drawn, is the far end of the phone's travel.
        const travel = phoneScreen.height * level(560) + 2 * phoneBezel + 2 * phoneMargin - 560
        expect(top()).toBeCloseTo(phoneMargin + phoneBezel - travel, 0)
      })

      it("has no rail at fit, and none for a phone that fits", async () => {
        const { root, mouse, stage } = zoomable()
        expect(root.querySelector(".browser-rail")).toBeNull()
        mouse("dblclick", stage)
        expect(root.querySelector(".browser-rail")).not.toBeNull()
        mouse("dblclick", stage)
        expect(root.querySelector(".browser-rail")).toBeNull()
      })

      it("still tilts as the stage is dragged, zoomed, and a click isn't a drag", () => {
        const { root, mouse, pointer, stage } = zoomable()
        mouse("dblclick", stage)
        const turned = () => Number(root.style.getPropertyValue("--browser-tilt-y"))
        pointer("pointerdown", stage)
        expect(root.hasAttribute("data-tilting")).toBe(false)
        pointer("pointermove", [stage[0] + 40, stage[1]])
        expect(root.hasAttribute("data-tilting")).toBe(true)
        expect(turned()).toBeCloseTo(tiltToward(40), 2)
        pointer("pointerup", [stage[0] + 40, stage[1]])
        expect(turned()).toBe(0)
        // A double-click that ended a drag isn't one.
        pointer("pointerdown", stage)
        pointer("pointermove", [stage[0] + 40, stage[1]])
        pointer("pointerup", [stage[0] + 40, stage[1]])
        mouse("dblclick", stage)
        expect(root.dataset.zoom).toBe("out")
        // But one without a move is: a click isn't a tilt.
        pointer("pointerdown", stage)
        pointer("pointerup", stage)
        expect(turned()).toBe(0)
        mouse("dblclick", stage)
        expect(root.dataset.zoom).toBe("in")
      })

      it("is kept with the page, to open as it was", () => {
        const first = zoomable()
        first.mouse("dblclick", [8, 0])
        first.root.dispatchEvent(
          new WheelEvent("wheel", { deltaY: 90, bubbles: true, cancelable: true }),
        )
        const saved = first.viewer.state()
        const kept = (saved as unknown as { browser: { zoom?: { lift: number } } }).browser.zoom
        expect(kept?.lift).toBeGreaterThan(0)
        expect(kept?.lift).toBeLessThan(1)
        const again = zoomable({ saved })
        expect(again.root.dataset.zoom).toBe("out")
        expect(again.scale()).toBeCloseTo(level(560), 6)
        expect(again.top()).toBeCloseTo(first.top(), 3)
        // A page that wasn't zoomed keeps nothing.
        const plain = zoomable()
        expect((plain.viewer.state() as unknown as { browser: object }).browser).not.toHaveProperty(
          "zoom",
        )
        // And a state with a lift that's none is no state at all.
        const odd = zoomable({
          saved: {
            browser: { url: "http://localhost:5173/", at: "x", shown: 0, zoom: { lift: 4 } },
          } as unknown as ViewerState,
        })
        expect(odd.root.dataset.zoom).toBe("in")
      })

      it("says once to double-click around the phone, and not again once the person has", async () => {
        let seen = false
        let told = 0
        const hint = {
          seen: () => seen,
          see: () => {
            seen = true
            told += 1
          },
        }
        const first = zoomable({ zoomHint: hint })
        const line = () => first.root.querySelector(".browser-hint")
        expect(line()?.textContent).toBe("Double-click around the phone to zoom")
        expect(told).toBe(1)
        // Zooming takes it away.
        first.mouse("dblclick", first.stage)
        expect(line()?.hasAttribute("data-shown")).not.toBe(true)
        // Not again, not here nor in another viewer.
        first.mouse("dblclick", first.stage)
        await expect.poll(line).toBeNull()
        const second = zoomable({ zoomHint: hint })
        expect(second.root.querySelector(".browser-hint")).toBeNull()
        expect(told).toBe(1)
      })

      it("keeps the line for when the viewer is shown, not spending it unseen", async () => {
        let told = 0
        const hint = { seen: () => false, see: () => void (told += 1) }
        const pane = paneIn()
        pane.style.display = "none"
        pane.style.width = "520px"
        pane.style.height = "560px"
        mountBrowser(pane, {
          content: { url: "http://localhost:5173/" },
          label: "page",
          live: true,
          partition: "pages",
          size: "phone",
          zoomHint: hint,
        })
        expect(told).toBe(0)
        expect(pane.querySelector(".browser-hint")).toBeNull()
        pane.style.display = "flex"
        await expect.poll(() => pane.querySelector(".browser-hint")).not.toBeNull()
        expect(told).toBe(1)
      })

      it("says nothing where it can't zoom, and is not marked as seen", () => {
        let told = 0
        const narrow = zoomable(
          { zoomHint: { seen: () => false, see: () => void (told += 1) } },
          [360, 1000],
        )
        expect(narrow.root.querySelector(".browser-hint")).toBeNull()
        expect(told).toBe(0)
      })

      it("zooms the page once as it eases, then back, not at each step", async () => {
        // With motion, as the person's browser has it unless they ask for less.
        vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false } as MediaQueryList)
        const { pane, root, scale, mouse, stage } = zoomable()
        const page = zoomed(pane)
        const sent: number[] = []
        Object.defineProperty(page, "zoom", {
          get: () => sent.at(-1) ?? 1,
          set: (factor: number) => {
            sent.push(factor)
          },
          configurable: true,
        })
        mouse("dblclick", stage)
        // On its way: the view is already the size it ends at, scaled down to where it's drawn.
        expect(root.dataset.zoom).toBe("out")
        await expect.poll(() => scale(), { timeout: 3000 }).toBeCloseTo(level(560), 6)
        const distinct = [...new Set(sent.map((factor) => factor.toFixed(4)))]
        expect(distinct).toHaveLength(1)
        expect(Number(distinct[0])).toBeCloseTo(
          Math.floor(phoneScreen.width * level(560)) / phoneScreen.width,
          3,
        )
        sent.length = 0
        mouse("dblclick", stage)
        await expect.poll(() => scale(), { timeout: 3000 }).toBeCloseTo(fit(560), 6)
        // Zoomed back to fit once the phone had eased there: a frame after it arrives, which a
        // slow machine can take a while to draw.
        await expect
          .poll(() => sent.at(-1), { timeout: 3000 })
          .toBeCloseTo(Math.floor(phoneScreen.width * fit(560)) / phoneScreen.width, 3)
        expect(new Set(sent.map((factor) => factor.toFixed(4))).size).toBeLessThanOrEqual(2)
      }, 15_000)
    })

    // Given 25 s, as its waits go at frame speed and may run past the browser tests' 15 s.
    it("swings a phone toward where it's pushed on its spring, and back flat to rest", async () => {
      // With motion, as the person's browser has it unless they ask for less.
      vi.spyOn(window, "matchMedia").mockReturnValue({ matches: false } as MediaQueryList)
      const pane = paneIn()
      mountBrowser(pane, {
        content: { url: "http://localhost:5173/" },
        label: "page",
        live: true,
        partition: "pages",
        size: "phone",
      })
      const root = pane.querySelector<HTMLElement>(".browser-viewer")!
      const { left, top } = root.getBoundingClientRect()
      const pointer = (type: string, x: number, buttons: number) =>
        root.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            button: 0,
            buttons,
            pointerId: 1,
            clientX: x,
            clientY: top + 4,
          }),
        )
      const turned = () => Number(root.style.getPropertyValue("--browser-tilt-y"))
      try {
        pointer("pointerdown", left + 4, 1)
        pointer("pointermove", left + 4 + 200, 1)
        // It starts slow, then gets there. The spring steps at most 1/30 s of its own time a
        // frame, so where a loaded runner draws few frames a second, as macOS's did on #1010,
        // it takes longer by the clock: about 0.7 s of its own over, and 1 s back to rest.
        await expect.poll(turned).toBeGreaterThan(0)
        expect(turned()).toBeLessThan(tiltToward(200))
        await expect.poll(turned, { timeout: 10_000 }).toBeCloseTo(tiltToward(200), 0)
        pointer("pointerup", left + 4 + 200, 0)
        expect(root.hasAttribute("data-settling")).toBe(true)
        await expect.poll(() => root.hasAttribute("data-settling"), { timeout: 10_000 }).toBe(false)
        expect(turned()).toBe(0)
      } finally {
        vi.restoreAllMocks()
      }
    }, 25_000)

    it("lets a phone go when a move comes with no button down, its release lost", () => {
      const pane = paneIn()
      mountBrowser(pane, {
        content: { url: "http://localhost:5173/" },
        label: "page",
        live: true,
        partition: "pages",
        size: "phone",
      })
      const root = pane.querySelector<HTMLElement>(".browser-viewer")!
      const { left, top } = root.getBoundingClientRect()
      const pointer = (type: string, x: number, buttons: number) =>
        root.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            button: 0,
            buttons,
            pointerId: 1,
            clientX: x,
            clientY: top + 4,
          }),
        )
      pointer("pointerdown", left + 4, 1)
      pointer("pointermove", left + 40, 1)
      expect(root.hasAttribute("data-tilting")).toBe(true)
      pointer("pointermove", left + 60, 0)
      expect(root.hasAttribute("data-tilting")).toBe(false)
      expect(root.style.getPropertyValue("--browser-tilt-y")).toBe("0")
    })

    it("pushes a phone less the further it's dragged, never past its most", () => {
      expect(tiltToward(0)).toBe(0)
      expect(tiltToward(10)).toBeCloseTo(10 * tiltPerPx, 1)
      expect(tiltToward(-10)).toBeCloseTo(-tiltToward(10), 6)
      const pushes = [0, 100, 200, 300, 400].map(tiltToward)
      const gains = pushes.slice(1).map((push, at) => push - pushes[at]!)
      expect(gains.every((gain, at) => at === 0 || gain < gains[at - 1]!)).toBe(true)
      expect(Math.max(...pushes)).toBeLessThan(tiltMaxDeg)
    })

    context("where its app can make a view a phone's", () => {
      const asPhone = (size: "desktop" | "phone", answer = true) => {
        const pane = paneIn()
        const asked: [number, boolean][] = []
        const viewer = mountBrowser(pane, {
          content: { url: "http://localhost:5173/" },
          label: "page",
          live: true,
          partition: "pages",
          size,
          phone: async (page, phone) => {
            asked.push([page, phone])
            return answer
          },
        })
        const calls: string[] = []
        const attachNow = () => {
          attach(
            pageOf(pane),
            { url: "http://localhost:5173/", back: false, forward: false },
            calls,
          )
          Object.assign(pageOf(pane), { getWebContentsId: () => 7 })
        }
        return { pane, viewer, asked, calls, attachNow }
      }

      it("names a view made at a phone's size a phone's, and not once it's a desktop's", async () => {
        const { pane, viewer, asked, attachNow } = asPhone("phone")
        expect(pageOf(pane).getAttribute("useragent")).toBe(
          phoneUserAgent(chromeMajorOf(navigator.userAgent)),
        )
        // The app makes it one as it loads: nothing to ask, as its document is ready too.
        attachNow()
        pageOf(pane).dispatchEvent(event("dom-ready"))
        await new Promise((resolve) => setTimeout(resolve, 0))
        expect(asked).toEqual([])
        expect(pageOf(asPhone("desktop").pane).hasAttribute("useragent")).toBe(false)
        // Switched, it's named nothing, as a load from its address again would read it.
        viewer.size("desktop")
        expect(pageOf(pane).hasAttribute("useragent")).toBe(false)
        await expect.poll(() => asked).toEqual([[7, false]])
      })

      it("makes the view a phone's or itself again on a switch, then loads it again", async () => {
        const { viewer, asked, calls, attachNow } = asPhone("desktop")
        attachNow()
        viewer.size("phone")
        await expect.poll(() => calls).toContain("reload")
        viewer.size("desktop")
        await expect.poll(() => calls.filter((call) => call === "reload")).toHaveLength(2)
        expect(asked).toEqual([
          [7, true],
          [7, false],
        ])
      })

      it("loads nothing again where the app couldn't, and catches up a view not attached yet", async () => {
        const failing = asPhone("desktop", false)
        failing.attachNow()
        failing.viewer.size("phone")
        await expect.poll(() => failing.asked).toEqual([[7, true]])
        expect(failing.calls).not.toContain("reload")
        const early = asPhone("desktop")
        // Switched before it's attached: asked once its document is ready.
        early.viewer.size("phone")
        expect(early.asked).toEqual([])
        early.attachNow()
        pageOf(early.pane).dispatchEvent(event("dom-ready"))
        await expect.poll(() => early.asked).toEqual([[7, true]])
      })
    })

    it("frames nothing in a viewer with no room, as one kept out of sight", () => {
      expect(framingOf("desktop", 0, 300)).toBeUndefined()
      expect(framingOf("phone", 400, 0)).toBeUndefined()
    })
  })

  context("at rest", () => {
    const url = "http://localhost:5173/"
    const shot = "data:image/jpeg;base64,c2hvdA=="
    const later = "data:image/jpeg;base64,bGF0ZXI="
    // Its picture, and its page, while there is one.
    const pictureOf = (pane: HTMLElement) => pane.querySelector<HTMLElement>(".browser-picture")
    const settled = () => new Promise((resolve) => setTimeout(resolve, 0))
    // A live page that rests as `pictures` come, each taking the next (none once they're
    // out), attached as each of its views is made, recording what is asked of it.
    const resting = ({
      pictures = [shot],
      content = { url },
      saved,
      awake,
    }: {
      pictures?: (string | undefined | Promise<string | undefined>)[]
      content?: BrowserContent
      saved?: ViewerState
      awake?: boolean
    } = {}) => {
      const pane = paneIn()
      // Clear of where the test's pointer rests, so it isn't under it.
      pane.style.marginTop = "400px"
      const loads: Load[] = []
      const places: Place[] = []
      const calls: string[] = []
      const at = { url: content.url, back: true, forward: false }
      const taken: number[] = []
      const widths: (number | undefined)[] = []
      const viewer = mountBrowser(pane, {
        content,
        label: "page",
        live: true,
        partition: "pages",
        picture: async (id, width) => {
          taken.push(id)
          widths.push(width)
          return pictures.shift()
        },
        on: { load: (load) => loads.push(load), navigate: (place) => places.push(place) },
        ...(saved && { saved }),
        ...(awake !== undefined && { awake }),
      })
      // Each view, attached as it's made, as Electron does it.
      const ready = () => {
        const page = pageOf(pane)
        if (!page || "getWebContentsId" in page) return page
        attach(page, at, calls)
        Object.assign(page, {
          getWebContentsId: () => 7,
          reloadIgnoringCache: () => calls.push("reload fresh"),
          loadURL: (address: string) => {
            calls.push(`load ${address}`)
            return Promise.resolve()
          },
          executeJavaScript: (code: string) => {
            calls.push(`run ${code}`)
            return Promise.resolve(code === "[scrollX, scrollY]" ? [0, 640] : true)
          },
        })
        return page
      }
      ready()
      const fire = (type: string, fields?: Record<string, unknown>) =>
        ready()!.dispatchEvent(event(type, fields))
      return { pane, viewer, at, calls, loads, places, taken, widths, fire, ready }
    }
    // At rest as a page rests once it's pictured (as "takes a picture of the page and where it's
    // scrolled" has it), from its state: a live page with no picture yet rests only while it's
    // drawn (shownNow: the document not hidden and the viewer visible), and on a fake clock its
    // picture's refreshing never runs out until it has gone, so a test that drained the clock to
    // rest waited as long as its page went undrawn (15 s, macOS).
    const rested = () =>
      resting({
        saved: {
          browser: { url, at: url, shown: 0, picture: { src: shot, at: url }, scrolled: [0, 640] },
        } as unknown as ViewerState,
        awake: false,
      })

    it("is pictured as wide as it's drawn, not as wide as it lays out", async () => {
      const { viewer, widths, fire } = resting({ pictures: [shot, later] })
      fire("did-stop-loading")
      viewer.awake(false)
      await expect.poll(() => widths).toEqual([Math.round(400 * devicePixelRatio)])
      viewer.awake(true)
      viewer.size("phone")
      fire("did-stop-loading")
      viewer.awake(false)
      await expect
        .poll(() => widths)
        .toEqual([
          Math.round(400 * devicePixelRatio),
          Math.round(
            phoneScreen.width *
              ((300 - 2 * (phoneBezel + phoneMargin)) / phoneScreen.height) *
              devicePixelRatio,
          ),
        ])
    })

    it("is pictured as it is where it's drawn no width at all", async () => {
      const { pane, viewer, taken, widths, fire } = resting()
      pane.style.width = "0px"
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      fire("did-stop-loading")
      viewer.awake(false)
      await expect.poll(() => taken).toEqual([7])
      expect(widths).toEqual([undefined])
    })

    it("lets a picture of the other size go at once when switched, waking", () => {
      const { pane, viewer, calls, fire, ready } = rested()
      expect(pageOf(pane)).toBeNull()
      // A press on the switch wakes it, its picture over it until it has loaded.
      viewer.awake(true)
      ready()
      expect(pictureOf(pane)).not.toBeNull()
      viewer.size("phone")
      expect(pictureOf(pane)).toBeNull()
      expect(viewer.pictured()).toBe(false)
      expect(viewer.state()).not.toMatchObject({ browser: { picture: {} } })
      // Loaded, it isn't scrolled to where the desktop's picture was.
      fire("did-stop-loading")
      expect(calls.some((call) => call.includes("scrollTo(0, 640)"))).toBe(false)
    })

    it("lets a picture under way as it's switched go, as one of the other size", async () => {
      let give: (src: string) => void = () => {}
      const pending = new Promise<string>((resolve) => (give = resolve))
      const { pane, viewer, fire } = resting({ pictures: [pending] })
      fire("did-stop-loading")
      viewer.awake(false)
      await settled()
      viewer.size("phone")
      give(shot)
      await settled()
      await settled()
      // Nothing of this size to rest as: live, until one is taken.
      expect(pageOf(pane)).not.toBeNull()
      expect(viewer.pictured()).toBe(false)
    })

    it("takes a picture of the page and where it's scrolled, and shows it in its view's place", async () => {
      const { pane, viewer, calls, places, taken, fire } = resting()
      fire("did-stop-loading")
      expect(viewer.pictured()).toBe(false)
      viewer.awake(false)
      await settled()
      expect(taken).toEqual([7])
      expect(calls).toContain("run [scrollX, scrollY]")
      expect(pageOf(pane)).toBeNull()
      expect(pictureOf(pane)!.querySelector("img")!.getAttribute("src")).toBe(shot)
      expect(pictureOf(pane)!.querySelector("img")!.getAttribute("alt")).toBe("page")
      expect(viewer.pictured()).toBe(true)
      // Its history went with its view.
      expect(places.at(-1)).toEqual({ url, back: false, forward: false })
      expect(viewer.state()).toMatchObject({
        browser: { picture: { src: shot, at: url }, scrolled: [0, 640] },
      })
    })

    it("wakes under its picture, where it was scrolled, and lets the picture fade once there", async () => {
      vi.useFakeTimers()
      try {
        const { pane, viewer, calls, loads, fire, ready } = rested()
        expect(pageOf(pane)).toBeNull()
        calls.splice(0)
        viewer.awake(true)
        expect(pageOf(pane)!.getAttribute("src")).toBe(url)
        expect(loads.at(-1)).toBe("loading")
        ready()
        // Loading: the picture stays over it, on the page's ground.
        expect(pictureOf(pane)).not.toBeNull()
        expect(getComputedStyle(pictureOf(pane)!).backgroundColor).toBe("rgb(255, 255, 255)")
        fire("did-stop-loading")
        expect(calls.some((call) => call.includes("scrollTo(0, 640)"))).toBe(true)
        await vi.advanceTimersByTimeAsync(uncoverMs)
        expect(pictureOf(pane)!.hasAttribute("data-fading")).toBe(true)
        // Fading off a page that has drawn, with no ground to show at its edge.
        expect(getComputedStyle(pictureOf(pane)!).backgroundColor).toBe("rgba(0, 0, 0, 0)")
        await vi.advanceTimersByTimeAsync(fadeMs)
        expect(pictureOf(pane)).toBeNull()
        // Woken, it's live again: back, forward and the rest work on it.
        viewer.back()
        expect(calls).toContain("back")
      } finally {
        vi.useRealTimers()
      }
    })

    it("stays live when it can't be pictured, until a later rest can", async () => {
      const { pane, viewer, fire } = resting({ pictures: [undefined, shot] })
      fire("did-stop-loading")
      viewer.awake(false)
      await settled()
      expect(pageOf(pane)).not.toBeNull()
      expect(viewer.pictured()).toBe(false)
      viewer.awake(true)
      viewer.awake(false)
      await settled()
      expect(pageOf(pane)).toBeNull()
      expect(viewer.pictured()).toBe(true)
    })

    it("rests once a load under way is done, unless a picture it has stands in", async () => {
      const { pane, viewer, taken, fire, ready } = resting({ pictures: [shot, later] })
      // Its first load: nothing to stand in, so it rests once loaded.
      viewer.awake(false)
      await settled()
      expect(taken).toEqual([])
      expect(pageOf(pane)).not.toBeNull()
      fire("did-stop-loading")
      await settled()
      expect(pageOf(pane)).toBeNull()
      // Woken, then told to rest again mid-load: the picture it has stands in at once.
      viewer.awake(true)
      ready()
      viewer.awake(false)
      expect(pageOf(pane)).toBeNull()
      expect(taken).toHaveLength(1)
      expect(pictureOf(pane)!.querySelector("img")!.getAttribute("src")).toBe(shot)
    })

    it("doesn't rest as a picture taken while it's woken, or once a load began", async () => {
      // Each rest takes one: the two it drops, and the one it rests as.
      const { pane, viewer, fire, ready } = resting({ pictures: [shot, later, later] })
      fire("did-stop-loading")
      viewer.awake(false)
      viewer.awake(true)
      await settled()
      expect(pageOf(pane)).not.toBeNull()
      expect(viewer.pictured()).toBe(false)
      // A show's load begins while its picture is taken: it rests once that's done.
      viewer.awake(false)
      viewer.update({ url, shown: 1 })
      await settled()
      expect(pageOf(pane)).not.toBeNull()
      ready()
      fire("did-stop-loading")
      await settled()
      expect(pageOf(pane)).toBeNull()
      expect(pictureOf(pane)!.querySelector("img")!.getAttribute("src")).toBe(later)
    })

    it("loads a show that came while it rested afresh once woken, then brings it into view", async () => {
      const { pane, viewer, calls, places, fire, ready } = resting()
      fire("did-stop-loading")
      viewer.awake(false)
      await settled()
      viewer.update({ url, shown: 1, scroll: "#plans" })
      // Not carried out yet: a viewer mounted for it before it wakes carries it out.
      expect(viewer.state()).toMatchObject({ browser: { shown: 0 } })
      expect(places.at(-1)?.url).toBe(url)
      calls.splice(0)
      viewer.awake(true)
      ready()
      fire("did-stop-loading")
      // Past the cache, as a show again is; then the element, not where it was scrolled.
      expect(calls).toEqual(["muted false", "reload fresh"])
      fire("did-stop-loading")
      expect(calls.filter((call) => call.startsWith("run "))).toHaveLength(1)
      expect(calls.at(-1)).toContain(JSON.stringify("#plans"))
      expect(viewer.state()).toMatchObject({ browser: { shown: 1 } })
      expect(pageOf(pane)).not.toBeNull()
    })

    it("goes where the person asks, an http(s) address only, and keeps it as where it is", () => {
      const { viewer, calls, places, fire } = resting()
      fire("did-stop-loading")
      calls.splice(0)
      expect(viewer.visit("javascript:alert(1)")).toBe(false)
      expect(viewer.visit("https://example.com/docs")).toBe(true)
      expect(calls.filter((call) => call.startsWith("load "))).toEqual([
        "load https://example.com/docs",
      ])
      expect(places.at(-1)?.url).toBe("https://example.com/docs")
      expect(viewer.state()).toMatchObject({ browser: { at: "https://example.com/docs" } })
    })

    it("goes where the person asked while it rests once woken, not back where it was shown", async () => {
      const { pane, viewer, calls, fire, ready } = resting()
      fire("did-stop-loading")
      viewer.awake(false)
      await settled()
      // A show came while it rested: the person's own address after it is where it goes.
      viewer.update({ url, shown: 2 })
      expect(viewer.visit("https://example.com/")).toBe(true)
      // Its picture is of where it was.
      expect(pane.querySelector(".browser-picture")).toBeNull()
      viewer.awake(true)
      expect(pageOf(pane)!.getAttribute("src")).toBe("https://example.com/")
      ready()
      calls.splice(0)
      fire("did-stop-loading")
      expect(calls.filter((call) => call.startsWith("load ") || call.startsWith("reload"))).toEqual(
        [],
      )
    })

    it("goes where the person asks as it wakes, without its picture or where it was scrolled", () => {
      const { pane, viewer, calls, fire, ready } = rested()
      expect(pageOf(pane)).toBeNull()
      viewer.awake(true)
      ready()
      // Woken, still loading under its picture, which is of where it was.
      expect(pictureOf(pane)).not.toBeNull()
      calls.splice(0)
      expect(viewer.visit("https://example.com/")).toBe(true)
      expect(pictureOf(pane)).toBeNull()
      expect(calls).toContain("load https://example.com/")
      fire("did-stop-loading")
      expect(calls.some((call) => call.includes("scrollTo"))).toBe(false)
    })

    it("goes to a new address it's given while it rests once woken", async () => {
      const { pane, viewer, fire } = resting()
      fire("did-stop-loading")
      viewer.awake(false)
      await settled()
      viewer.update({ url: "https://example.com/" })
      viewer.awake(true)
      expect(pageOf(pane)!.getAttribute("src")).toBe("https://example.com/")
    })

    it("reloads afresh once woken when asked to reload at rest", async () => {
      const { viewer, calls, fire, ready } = resting()
      fire("did-stop-loading")
      viewer.awake(false)
      await settled()
      viewer.reload()
      calls.splice(0)
      viewer.awake(true)
      ready()
      fire("did-stop-loading")
      expect(calls).toContain("reload fresh")
    })

    it("loads no address but an http(s) one when it reloads once woken", async () => {
      const { viewer, calls, fire, ready } = resting()
      fire("did-stop-loading")
      viewer.awake(false)
      await settled()
      viewer.reload()
      viewer.awake(true)
      ready()
      viewer.update({ url: "data:text/html,<script>alert(1)</script>", shown: 1 })
      calls.splice(0)
      fire("did-stop-loading")
      expect(calls.filter((call) => call.startsWith("load "))).toEqual([])
      expect(viewer.state()).toMatchObject({ browser: { shown: 0 } })
    })

    it("starts at rest from its state, as its picture, and wakes where it was", async () => {
      const first = resting()
      first.at.url = `${url}work`
      first.fire("did-navigate")
      first.fire("did-stop-loading")
      first.viewer.awake(false)
      await settled()
      const saved = first.viewer.state()
      first.viewer.destroy()
      const again = resting({ saved, awake: false })
      expect(pageOf(again.pane)).toBeNull()
      expect(again.loads).toEqual(["loading", "ready"])
      expect(again.places).toEqual([{ url: `${url}work`, back: false, forward: false }])
      expect(pictureOf(again.pane)!.querySelector("img")!.getAttribute("src")).toBe(shot)
      again.viewer.awake(true)
      expect(pageOf(again.pane)!.getAttribute("src")).toBe(`${url}work`)
      // Woken from the first, it's live under its picture until it's there.
      const awake = resting({ saved })
      expect(pageOf(awake.pane)).not.toBeNull()
      expect(pictureOf(awake.pane)).not.toBeNull()
    })

    it("rests out of sight only as a picture from since the person was at it, asking for none", async () => {
      const { pane, viewer, taken, fire, ready } = resting({ pictures: [shot] })
      fire("did-stop-loading")
      pane.style.display = "none"
      viewer.awake(false)
      await settled()
      expect(taken).toEqual([])
      expect(pageOf(pane)).not.toBeNull()
      pane.style.display = "flex"
      viewer.awake(false)
      await settled()
      viewer.awake(true)
      ready()
      // Mid-load out of sight, the person hasn't seen it live: its picture stands in.
      viewer.awake(false)
      expect(taken).toEqual([7])
      expect(pageOf(pane)).toBeNull()
      expect(pictureOf(pane)!.querySelector("img")!.getAttribute("src")).toBe(shot)
      // Woken and loaded, the person may change it: a picture from before stands in for
      // nothing, nor is it kept, until a new one is taken.
      pane.style.display = "flex"
      viewer.awake(true)
      ready()
      fire("did-stop-loading")
      expect(viewer.pictured()).toBe(false)
      expect(viewer.state()).not.toHaveProperty("browser.picture")
      pane.style.display = "none"
      viewer.awake(false)
      await settled()
      expect(pageOf(pane)).not.toBeNull()
    })

    it("brings a show that came as it woke into view afresh, not where it was scrolled", async () => {
      const { viewer, calls, fire, ready } = resting()
      fire("did-stop-loading")
      viewer.awake(false)
      await settled()
      viewer.awake(true)
      ready()
      // Its wake's load is under way: the show's goes once it's done, past the cache.
      viewer.update({ url, shown: 1, scroll: "#plans" })
      calls.splice(0)
      fire("did-stop-loading")
      expect(calls).toContain("reload fresh")
      fire("did-stop-loading")
      const runs = calls.filter((call) => call.startsWith("run "))
      expect(runs).toHaveLength(1)
      expect(runs[0]).toContain(JSON.stringify("#plans"))
    })

    it("brings a show's element into view on waking when it rested while waiting for it", async () => {
      const { viewer, calls, fire, ready } = resting({ content: { url, shown: 1, scroll: "#a" } })
      // The page draws the element late: its show waits.
      Object.assign(ready()!, {
        executeJavaScript: (code: string) => {
          calls.push(`run ${code}`)
          return code === "[scrollX, scrollY]" ? Promise.resolve([0, 0]) : new Promise(() => {})
        },
      })
      fire("did-stop-loading")
      viewer.awake(false)
      await settled()
      expect(viewer.state()).toMatchObject({ browser: { shown: 0 } })
      viewer.awake(true)
      ready()
      calls.splice(0)
      fire("did-stop-loading")
      expect(calls.filter((call) => call.startsWith("run "))).toHaveLength(1)
      expect(calls.at(-1)).toContain(JSON.stringify("#a"))
    })

    it("is pictured a while after each load, so it rests out of sight as it is", async () => {
      vi.useFakeTimers()
      try {
        const { pane, viewer, taken, fire } = resting({ pictures: [later] })
        fire("did-stop-loading")
        await vi.advanceTimersByTimeAsync(freshenMs)
        expect(taken).toEqual([7])
        pane.style.display = "none"
        viewer.awake(false)
        await vi.advanceTimersByTimeAsync(0)
        expect(pageOf(pane)).toBeNull()
        expect(pictureOf(pane)!.querySelector("img")!.getAttribute("src")).toBe(later)
      } finally {
        vi.useRealTimers()
      }
    })

    it("is pictured again once an app moves within the page, and while awake", async () => {
      vi.useFakeTimers()
      try {
        const { pane, viewer, at, taken, fire } = resting({ pictures: [shot, later, later] })
        fire("did-stop-loading")
        await vi.advanceTimersByTimeAsync(freshenMs)
        expect(taken).toHaveLength(1)
        // An app's route: the picture is of where it was, until it's pictured again.
        at.url = `${url}settings`
        fire("did-navigate-in-page", { isMainFrame: true })
        pane.style.display = "none"
        viewer.awake(false)
        await vi.advanceTimersByTimeAsync(0)
        expect(pageOf(pane)).not.toBeNull()
        pane.style.display = "flex"
        viewer.awake(true)
        await vi.advanceTimersByTimeAsync(freshenMs)
        expect(taken).toHaveLength(2)
        await vi.advanceTimersByTimeAsync(keepMs)
        expect(taken).toHaveLength(3)
        pane.style.display = "none"
        viewer.awake(false)
        await vi.advanceTimersByTimeAsync(0)
        expect(pageOf(pane)).toBeNull()
        expect(pictureOf(pane)!.querySelector("img")!.getAttribute("src")).toBe(later)
      } finally {
        vi.useRealTimers()
      }
    })

    it("isn't pictured while it has focus, as the person uses it", async () => {
      vi.useFakeTimers()
      try {
        const { taken, fire, ready } = resting()
        const page = ready()!
        page.tabIndex = 0
        page.focus()
        fire("did-stop-loading")
        await vi.advanceTimersByTimeAsync(freshenMs + keepMs)
        expect(taken).toEqual([])
        page.blur()
        await vi.advanceTimersByTimeAsync(keepMs)
        expect(taken).toEqual([7])
      } finally {
        vi.useRealTimers()
      }
    })

    it("doesn't rest out of sight as a picture of another page", async () => {
      const { pane, viewer, at, fire, ready } = resting()
      fire("did-stop-loading")
      viewer.awake(false)
      await settled()
      viewer.awake(true)
      ready()
      at.url = "https://example.com/"
      fire("did-navigate")
      pane.style.display = "none"
      viewer.awake(false)
      expect(pageOf(pane)).not.toBeNull()
    })

    it("lets its picture go over a woken page that didn't load", async () => {
      vi.useFakeTimers()
      try {
        const { pane, viewer, fire, ready } = resting()
        fire("did-stop-loading")
        viewer.awake(false)
        await vi.advanceTimersByTimeAsync(0)
        viewer.awake(true)
        ready()
        fire("did-fail-load", { errorCode: -105, isMainFrame: true })
        viewer.awake(false)
        fire("did-stop-loading")
        await vi.advanceTimersByTimeAsync(uncoverMs + fadeMs)
        expect(pictureOf(pane)).toBeNull()
        expect(pageOf(pane)).not.toBeNull()
      } finally {
        vi.useRealTimers()
      }
    })

    it("never covers itself with a picture of another page", async () => {
      const first = resting()
      first.fire("did-stop-loading")
      first.viewer.awake(false)
      await settled()
      const saved = first.viewer.state() as unknown as {
        browser: { picture: { src: string; at: string } }
      }
      first.viewer.destroy()
      const elsewhere = {
        browser: { ...saved.browser, at: `${url}other`, picture: saved.browser.picture },
      } as unknown as ViewerState
      for (const awake of [true, false]) {
        const again = resting({ saved: elsewhere, awake })
        expect(pageOf(again.pane)!.getAttribute("src")).toBe(`${url}other`)
        expect(pictureOf(again.pane)).toBeNull()
      }
    })

    it("opens live after being let go while the person was at it", async () => {
      const first = resting()
      first.fire("did-stop-loading")
      first.viewer.awake(false)
      await settled()
      first.viewer.awake(true)
      first.ready()
      first.fire("did-stop-loading")
      // At it, then let go, as a view switch does, before a new picture could be taken.
      first.pane.querySelector(".browser-viewer")!.dispatchEvent(new PointerEvent("pointerenter"))
      const saved = first.viewer.state()
      first.viewer.destroy()
      const again = resting({ saved, awake: false })
      expect(pageOf(again.pane)).not.toBeNull()
      expect(pictureOf(again.pane)).toBeNull()
      expect(again.viewer.pictured()).toBe(false)
    })

    it("takes its picture down when it's shown at another address while it rests", async () => {
      const { pane, viewer, fire } = resting()
      fire("did-stop-loading")
      viewer.awake(false)
      await settled()
      viewer.update({ url: "https://example.com/", shown: 1 })
      expect(pictureOf(pane)).toBeNull()
    })

    it("rests all the same when the page doesn't say where it's scrolled", async () => {
      vi.useFakeTimers()
      try {
        const { pane, viewer, fire, ready } = resting()
        Object.assign(ready()!, { executeJavaScript: () => new Promise(() => {}) })
        fire("did-stop-loading")
        viewer.awake(false)
        await vi.advanceTimersByTimeAsync(1_000)
        expect(pageOf(pane)).toBeNull()
      } finally {
        vi.useRealTimers()
      }
    })

    it("goes only once its picture has decoded, and stays for a show that came meanwhile", async () => {
      let decoded!: () => void
      const decode = vi
        .spyOn(HTMLImageElement.prototype, "decode")
        .mockImplementation(() => new Promise<void>((resolve) => (decoded = resolve)))
      try {
        const { pane, viewer, calls, loads, fire } = resting()
        fire("did-stop-loading")
        viewer.awake(false)
        await settled()
        // Its picture is up, not yet drawn: the view is still there.
        expect(pictureOf(pane)).not.toBeNull()
        expect(pageOf(pane)).not.toBeNull()
        viewer.update({ url, shown: 1 })
        expect(calls).toContain("reload fresh")
        decoded()
        await settled()
        // The show's load goes on, and it rests once that's done.
        expect(pageOf(pane)).not.toBeNull()
        expect(loads.at(-1)).toBe("loading")
      } finally {
        decode.mockRestore()
      }
    })

    it("keeps the picture last asked for, whatever arrives late", async () => {
      vi.useFakeTimers()
      try {
        const answers: ((src: string) => void)[] = []
        const pane = paneIn()
        pane.style.marginTop = "400px"
        const viewer = mountBrowser(pane, {
          content: { url },
          label: "page",
          live: true,
          partition: "pages",
          picture: () => new Promise((resolve) => answers.push(resolve)),
        })
        const page = pageOf(pane)
        attach(page, { url, back: false, forward: false })
        Object.assign(page, {
          getWebContentsId: () => 7,
          executeJavaScript: () => Promise.resolve([0, 0]),
        })
        page.dispatchEvent(event("did-stop-loading"))
        await vi.advanceTimersByTimeAsync(freshenMs)
        await vi.advanceTimersByTimeAsync(keepMs)
        expect(answers).toHaveLength(2)
        answers[1]!(later)
        await vi.advanceTimersByTimeAsync(0)
        answers[0]!(shot)
        await vi.advanceTimersByTimeAsync(0)
        expect(viewer.state()).toMatchObject({ browser: { picture: { src: later } } })
      } finally {
        vi.useRealTimers()
      }
    })

    it("counts a minimized window as out of sight", async () => {
      const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden")
      try {
        const { pane, viewer, taken, fire } = resting()
        fire("did-stop-loading")
        viewer.awake(false)
        await settled()
        expect(taken).toEqual([])
        expect(pageOf(pane)).not.toBeNull()
      } finally {
        visibility.mockRestore()
      }
    })

    it("counts focus moving into the live page as the person at it", async () => {
      vi.useFakeTimers()
      try {
        const { viewer, fire, ready } = resting()
        const page = ready()!
        page.tabIndex = 0
        fire("did-stop-loading")
        // Pictured since, while the person was elsewhere.
        await vi.advanceTimersByTimeAsync(freshenMs)
        expect(viewer.pictured()).toBe(true)
        page.focus()
        expect(viewer.pictured()).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    })

    it("counts focus in the live page as the person at it, and hands the picture's focus on", async () => {
      vi.useFakeTimers()
      try {
        const { pane, viewer, fire, ready } = resting()
        fire("did-stop-loading")
        viewer.awake(false)
        await vi.advanceTimersByTimeAsync(0)
        // Focused by keyboard at rest, it wakes, and focus goes on to the page.
        pictureOf(pane)!.focus()
        viewer.awake(true)
        const page = ready()!
        page.tabIndex = 0
        fire("did-stop-loading")
        await vi.advanceTimersByTimeAsync(uncoverMs + fadeMs + 2_000)
        expect(document.activeElement).toBe(page)
        expect(viewer.pictured()).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    })

    it("stays live without a way to take a picture, or when it didn't load", async () => {
      const pane = paneIn()
      const viewer = mountBrowser(pane, {
        content: { url },
        label: "page",
        live: true,
        partition: "pages",
      })
      attach(pageOf(pane), { url, back: false, forward: false })
      pageOf(pane).dispatchEvent(event("did-stop-loading"))
      viewer.awake(false)
      await settled()
      expect(pageOf(pane)).not.toBeNull()
      const failing = resting()
      failing.fire("did-fail-load", { errorCode: -105, isMainFrame: true })
      failing.fire("did-stop-loading")
      failing.viewer.awake(false)
      await settled()
      expect(failing.taken).toEqual([])
      expect(pageOf(failing.pane)).not.toBeNull()
    })

    context("while the page has a sign-in window open", () => {
      // The desktop app's word, through the preload, of how many the view `contentsId` has.
      const signIns = (open: number, contentsId = 7, source: Window | null = window) =>
        window.dispatchEvent(
          new MessageEvent("message", {
            source,
            data: { type: "novadeck:page-sign-in", contentsId, open },
          }),
        )

      it("stays live, as its view going would close it, and rests once it closes", async () => {
        const { pane, viewer, fire } = resting()
        fire("did-stop-loading")
        signIns(1)
        viewer.awake(false)
        await settled()
        expect(pageOf(pane)).not.toBeNull()
        signIns(2)
        signIns(1)
        await settled()
        expect(pageOf(pane)).not.toBeNull()
        signIns(0)
        await settled()
        expect(pageOf(pane)).toBeNull()
        expect(pictureOf(pane)).not.toBeNull()
      })

      it("stays live through a rest already under way", async () => {
        const { pane, viewer, fire } = resting()
        fire("did-stop-loading")
        viewer.awake(false)
        signIns(1)
        await settled()
        expect(pageOf(pane)).not.toBeNull()
      })

      it("heeds no word of another view, another window, or a malformed one", async () => {
        const { pane, viewer, fire } = resting()
        fire("did-stop-loading")
        signIns(1, 8)
        signIns(1, 7, null)
        signIns(-1)
        viewer.awake(false)
        await settled()
        expect(pageOf(pane)).toBeNull()
      })

      it("stops listening when the viewer goes", async () => {
        const { viewer, fire } = resting()
        fire("did-stop-loading")
        viewer.destroy()
        expect(() => signIns(0)).not.toThrow()
      })
    })
  })

  context("with troubles on the page", () => {
    const origin = "http://localhost:5173"
    const contentsId = 7

    const failLoad = (page: HTMLElement, validatedURL: string, errorCode = -102) =>
      page.dispatchEvent(
        event("did-fail-load", {
          errorCode,
          errorDescription: errorCode === -102 ? "ERR_CONNECTION_REFUSED" : "",
          isMainFrame: true,
          validatedURL,
        }),
      )

    // A live page at the shown address, what it reports, and the ways the page and the
    // app's preload tell of what went wrong.
    const troubled = (content: BrowserContent = { url: `${origin}/`, shown: 1 }) => {
      const pane = paneIn()
      const troubles: Trouble[] = []
      const shows: number[] = []
      const viewer = mountBrowser(pane, {
        content,
        label: "page",
        live: true,
        partition: "pages",
        on: {
          trouble: (trouble, shown) => {
            troubles.push(trouble)
            shows.push(shown)
          },
        },
      })
      const page = pageOf(pane)
      attach(page, { url: content.url, back: false, forward: false })
      Object.assign(page, { getWebContentsId: () => contentsId })
      return {
        page,
        viewer,
        troubles,
        shows,
        goes: (url: string) => Object.assign(page, { getURL: () => url }),
        log: (fields: Record<string, unknown> = {}) =>
          page.dispatchEvent(
            event("console-message", {
              level: 3,
              message: "boom",
              line: 7,
              sourceId: `${origin}/app.js`,
              ...fields,
            }),
          ),
        // A request the preload tells of, by default a missing script.
        failed: (
          fields: Record<string, unknown> = {},
          source: MessageEventSource | null = window,
        ) =>
          window.dispatchEvent(
            new MessageEvent("message", {
              source,
              data: {
                type: "novadeck:page-request",
                contentsId,
                url: `${origin}/missing.js`,
                status: 404,
                what: "script",
                ...fields,
              },
            }),
          ),
      }
    }

    it("reports an error the page logged, with where it came from", () => {
      const { log, troubles } = troubled()
      log()
      expect(troubles).toEqual([
        { kind: "error", text: "boom", source: `${origin}/app.js`, line: 7 },
      ])
    })

    it("leaves out what isn't an error of the shown origin", () => {
      const { log, troubles } = troubled()
      log({ level: 2 })
      log({ level: 1 })
      log({ sourceId: "node:electron/js2c/sandbox_bundle" })
      log({ sourceId: "" })
      log({ sourceId: "https://ads.example.com/frame.js" })
      expect(troubles).toEqual([])
    })

    it("reports nothing from a page the person took elsewhere, until it is back", () => {
      const t = troubled()
      t.goes("https://example.com/")
      t.log({ sourceId: "https://example.com/app.js" })
      t.log()
      t.failed({ url: "https://example.com/x.js" })
      t.failed()
      expect(t.troubles).toEqual([])
      t.goes(`${origin}/deeper/page`)
      t.log()
      expect(t.troubles.map((each) => each.kind)).toEqual(["error"])
    })

    it("follows the address it is shown at", () => {
      const t = troubled()
      t.viewer.update({ url: "https://example.com/", shown: 1 })
      t.log()
      expect(t.troubles).toEqual([])
      t.goes("https://example.com/")
      t.log({ sourceId: "https://example.com/app.js" })
      expect(t.troubles).toHaveLength(1)
    })

    it("reports a load that failed outright, not an aborted one, a frame's or another site's", () => {
      const { page, troubles } = troubled()
      failLoad(page, `${origin}/`, -3)
      page.dispatchEvent(
        event("did-fail-load", { errorCode: -105, isMainFrame: false, validatedURL: `${origin}/` }),
      )
      failLoad(page, "https://example.com/")
      expect(troubles).toEqual([])
      failLoad(page, `${origin}/`)
      failLoad(page, `${origin}/`, -105)
      expect(troubles).toEqual([
        { kind: "load", text: "ERR_CONNECTION_REFUSED" },
        { kind: "load", text: "Error -105" },
      ])
    })

    context("with the requests the desktop tells of", () => {
      it("reports a request of the shown origin that failed", () => {
        const t = troubled()
        t.failed()
        t.failed({ url: `${origin}/api`, status: 0, what: "fetch" })
        expect(t.troubles).toEqual([
          { kind: "request", url: `${origin}/missing.js`, status: 404, what: "script" },
          { kind: "request", url: `${origin}/api`, status: 0, what: "fetch" },
        ])
      })

      it("leaves out another view's, another window's, another site's and malformed ones", () => {
        const t = troubled()
        t.failed({ contentsId: contentsId + 1 })
        t.failed({}, null)
        const frame = document.createElement("iframe")
        document.body.append(frame)
        t.failed({}, frame.contentWindow)
        frame.remove()
        t.failed({ url: "https://cdn.example.com/x.js" })
        t.failed({ url: "not an address" })
        t.failed({ status: "404" })
        t.failed({ status: 404.5 })
        t.failed({ type: "other" })
        expect(t.troubles).toEqual([])
      })

      it("holds a failure of the page itself until the page has committed", () => {
        const t = troubled()
        t.page.dispatchEvent(event("did-start-loading"))
        t.failed({ url: `${origin}/`, status: 404, what: "page" })
        expect(t.troubles).toEqual([])
        t.page.dispatchEvent(event("did-navigate"))
        expect(t.troubles).toEqual([
          { kind: "request", url: `${origin}/`, status: 404, what: "page" },
        ])
        // Once committed, a failure of the page is told at once.
        t.failed({ url: `${origin}/`, status: 500, what: "page" })
        expect(t.troubles).toHaveLength(2)
      })

      it("drops a held failure of a load that another replaced, or of a page left", () => {
        const t = troubled()
        t.page.dispatchEvent(event("did-start-loading"))
        t.failed({ url: `${origin}/`, status: 404, what: "page" })
        t.page.dispatchEvent(event("did-start-loading"))
        t.page.dispatchEvent(event("did-navigate"))
        expect(t.troubles).toEqual([])
        t.page.dispatchEvent(event("did-start-loading"))
        t.failed({ url: `${origin}/`, status: 404, what: "page" })
        t.goes("https://example.com/")
        t.page.dispatchEvent(event("did-navigate"))
        expect(t.troubles).toEqual([])
      })

      it("stops listening when the viewer goes", () => {
        const t = troubled()
        t.viewer.destroy()
        t.failed()
        expect(t.troubles).toEqual([])
      })
    })

    context("with a load that fails outright", () => {
      const reshown = (t: ReturnType<typeof troubled>) => {
        t.viewer.update({ url: `${origin}/`, shown: 2 })
        t.page.dispatchEvent(event("did-start-loading"))
      }

      it("is a new document, carrying the show being carried out", () => {
        const t = troubled()
        reshown(t)
        failLoad(t.page, `${origin}/`)
        expect(t.troubles).toEqual([{ kind: "load", text: "ERR_CONNECTION_REFUSED" }])
        expect(t.shows).toEqual([2])
      })

      it("is told even when the document before it was capped", () => {
        const t = troubled()
        for (let each = 0; each < 30; each += 1) t.log()
        expect(t.troubles).toHaveLength(20)
        reshown(t)
        failLoad(t.page, `${origin}/`)
        expect(t.troubles).toHaveLength(21)
        expect(t.shows.at(-1)).toBe(2)
      })

      it("takes the place of a failed request for the page that got no answer", () => {
        const t = troubled()
        reshown(t)
        t.failed({ url: `${origin}/`, status: 0, what: "page" })
        failLoad(t.page, `${origin}/`)
        expect(t.troubles).toEqual([{ kind: "load", text: "ERR_CONNECTION_REFUSED" }])
      })

      it("takes the place of that request when its word comes after the failed load", () => {
        const t = troubled()
        reshown(t)
        failLoad(t.page, `${origin}/`)
        t.failed({ url: `${origin}/`, status: 0, what: "page" })
        expect(t.troubles).toEqual([{ kind: "load", text: "ERR_CONNECTION_REFUSED" }])
        // The page's other requests still count, and the next load starts over.
        t.failed({ url: `${origin}/api`, status: 500, what: "fetch" })
        expect(t.troubles).toHaveLength(2)
        t.page.dispatchEvent(event("did-start-loading"))
        t.page.dispatchEvent(event("did-navigate"))
        t.failed({ url: `${origin}/`, status: 0, what: "page" })
        expect(t.troubles).toHaveLength(3)
      })

      it("tells a failed request for the page with the show of the load", () => {
        const t = troubled()
        reshown(t)
        t.failed({ url: `${origin}/`, status: 404, what: "page" })
        failLoad(t.page, `${origin}/`, -3)
        expect(t.troubles).toEqual([])
        failLoad(t.page, `${origin}/`)
        expect(t.troubles.map((each) => each.kind)).toEqual(["request", "load"])
        expect(t.shows).toEqual([2, 2])
      })
    })

    context("across shows and rests", () => {
      it("tells a load under way that a show took for its own with that show", () => {
        const t = troubled()
        t.page.dispatchEvent(event("did-start-loading"))
        t.page.dispatchEvent(event("did-navigate"))
        // Shown again before its first load is done: that load is the new show's.
        t.viewer.update({ url: `${origin}/`, shown: 2 })
        t.log()
        expect(t.shows).toEqual([2])
      })

      it("tells, after a rest, from the view its wake makes, with the show it wakes for", async () => {
        const pane = paneIn()
        // Clear of where the test's pointer rests, so it isn't under it.
        pane.style.marginTop = "400px"
        const shows: number[] = []
        const viewer = mountBrowser(pane, {
          content: { url: `${origin}/`, shown: 1 },
          label: "page",
          live: true,
          partition: "pages",
          picture: async () => "data:image/jpeg;base64,c2hvdA==",
          on: { trouble: (_trouble, shown) => shows.push(shown) },
        })
        // Each view, attached as it's made, as Electron does it.
        const ready = (): HTMLElement => {
          const page = pageOf(pane)
          attach(page, { url: `${origin}/`, back: false, forward: false })
          Object.assign(page, {
            getWebContentsId: () => contentsId,
            reloadIgnoringCache: () => undefined,
            loadURL: () => Promise.resolve(),
            executeJavaScript: (code: string) =>
              Promise.resolve(code === "[scrollX, scrollY]" ? [0, 0] : true),
          })
          return page
        }
        const first = ready()
        first.dispatchEvent(event("did-navigate"))
        first.dispatchEvent(event("did-stop-loading"))
        viewer.awake(false)
        await new Promise((resolve) => setTimeout(resolve, 0))
        expect(pane.querySelector("webview")).toBeNull()
        // The old view is gone: what is said of it now reaches nothing.
        first.dispatchEvent(
          event("console-message", {
            level: 3,
            message: "late",
            line: 1,
            sourceId: `${origin}/a.js`,
          }),
        )
        expect(shows).toEqual([])
        viewer.update({ url: `${origin}/`, shown: 2 })
        viewer.awake(true)
        const woken = ready()
        expect(woken).not.toBe(first)
        woken.dispatchEvent(event("did-start-loading"))
        woken.dispatchEvent(event("did-navigate"))
        woken.dispatchEvent(
          event("console-message", {
            level: 3,
            message: "boom",
            line: 1,
            sourceId: `${origin}/a.js`,
          }),
        )
        expect(shows).toEqual([2])
        viewer.destroy()
      })
    })

    context("with a cap on each document", () => {
      it("reports at most 20 troubles of any kind, and more for the next document", () => {
        const t = troubled()
        for (let each = 0; each < 50; each += 1) t.log({ message: `again ${each}` })
        t.failed()
        expect(t.troubles).toHaveLength(20)
        t.page.dispatchEvent(event("did-navigate"))
        t.log()
        expect(t.troubles).toHaveLength(21)
      })

      it("holds when the document's own failure is told and more is logged after it", () => {
        const t = troubled()
        t.page.dispatchEvent(event("did-start-loading"))
        t.page.dispatchEvent(event("did-navigate"))
        for (let each = 0; each < 20; each += 1) t.log()
        t.failed({ url: `${origin}/`, status: 404, what: "page" })
        t.page.dispatchEvent(event("did-stop-loading"))
        for (let each = 0; each < 30; each += 1) t.log()
        expect(t.troubles).toHaveLength(20)
      })

      it("counts a failure of the page from before it committed in its own document", () => {
        const t = troubled()
        for (let each = 0; each < 20; each += 1) t.log()
        t.page.dispatchEvent(event("did-start-loading"))
        t.failed({ url: `${origin}/`, status: 404, what: "page" })
        t.page.dispatchEvent(event("did-navigate"))
        expect(t.troubles).toHaveLength(21)
        expect(t.troubles.at(-1)).toMatchObject({ kind: "request", what: "page" })
      })
    })

    context("with the show the document carries", () => {
      it("tells the show of the document, not of one still loading", () => {
        const t = troubled({ url: `${origin}/`, shown: 1 })
        t.page.dispatchEvent(event("did-navigate"))
        t.page.dispatchEvent(event("did-stop-loading"))
        t.log()
        // Shown again once loaded: it loads again, and the old document logs till then.
        t.viewer.update({ url: `${origin}/`, shown: 2 })
        t.log()
        t.page.dispatchEvent(event("did-navigate"))
        t.log()
        expect(t.shows).toEqual([1, 1, 2])
      })
    })

    it("reports nothing from a snapshot", () => {
      const pane = paneIn()
      const troubles: Trouble[] = []
      mountBrowser(pane, {
        content: { url: "https://example.com/" },
        label: "page",
        live: false,
        partition: "pages",
        on: { trouble: (trouble) => troubles.push(trouble) },
      })
      expect(pane.querySelector("webview")).toBeNull()
      expect(troubles).toEqual([])
    })
  })

  context("without live pages", () => {
    it("shows a snapshot of the page, ready, at its address", () => {
      const pane = paneIn()
      const places: Place[] = []
      const loads: Load[] = []
      mountBrowser(pane, {
        content: { url: "https://example.com/" },
        label: "page",
        live: false,
        snapshot: { src: "data:image/png;base64,", alt: "The page as shown" },
        partition: "pages",
        on: { navigate: (place) => places.push(place), load: (load) => loads.push(load) },
      })
      expect(pane.querySelector("webview")).toBeNull()
      expect(pane.querySelector(".browser-snapshot img")!.getAttribute("alt")).toBe(
        "The page as shown",
      )
      expect(places).toEqual([{ url: "https://example.com/", back: false, forward: false }])
      expect(loads).toEqual(["ready"])
    })

    it("shows nothing without a snapshot, for its app to say why", () => {
      const pane = paneIn()
      mountBrowser(pane, {
        content: { url: "https://example.com/" },
        label: "page",
        live: false,
        partition: "pages",
      })
      expect(pane.querySelector(".browser-viewer")!.children).toHaveLength(0)
    })
  })
  context("as the person asks for its menu", () => {
    const params = (fields: Record<string, unknown> = {}) => ({
      x: 0,
      y: 0,
      selectionText: "",
      linkURL: "",
      isEditable: false,
      editFlags: { canCut: false, canCopy: false, canPaste: false, canSelectAll: true },
      ...fields,
    })

    it("tells where, in the app's window, and what's there", () => {
      const pane = paneIn()
      const menus: PageMenu[] = []
      live(pane, { menu: (menu) => menus.push(menu) })
      const page = pageOf(pane)
      const box = pane.getBoundingClientRect()
      page.dispatchEvent(
        event("context-menu", {
          params: params({
            x: box.left + 30,
            y: box.top + 40,
            selectionText: "hello",
            linkURL: "https://example.com/docs",
            editFlags: { canCopy: true },
          }),
        }),
      )
      page.dispatchEvent(
        event("context-menu", {
          params: params({ linkURL: "mailto:me@example.com", isEditable: true }),
        }),
      )
      expect(menus[0]).toEqual({
        x: box.left + 30,
        y: box.top + 40,
        selection: "hello",
        link: "https://example.com/docs",
        editable: false,
        can: { cut: false, copy: true, paste: false, selectAll: false },
      })
      expect(menus[1]).toMatchObject({ link: "mailto:me@example.com", editable: true })
    })

    it("tells where in the app page's own pixels, as the app is zoomed", () => {
      const pane = paneIn()
      const menus: PageMenu[] = []
      mountBrowser(pane, {
        content: { url: "http://localhost:5173/" },
        label: "page",
        live: true,
        partition: "pages",
        // The app zooms its view by the factor times its own zoom, 1.25.
        zoom: async () => true,
        on: { menu: (menu) => menus.push(menu) },
      })
      const page = pageOf(pane)
      Object.assign(page, {
        getWebContentsId: () => 7,
        getZoomFactor: () => (400 / desktopWidth) * (1 - 1e-4) * 1.25,
      })
      // Electron's point is in the window's pixels, each 1.25 of the app page's.
      page.dispatchEvent(event("context-menu", { params: params({ x: 500, y: 250 }) }))
      expect(menus[0]!.x).toBeCloseTo(400, 3)
      expect(menus[0]!.y).toBeCloseTo(200, 3)
    })

    it("does a menu's edits on the live page", () => {
      const pane = paneIn()
      const viewer = live(pane)
      const done: string[] = []
      Object.assign(pageOf(pane), {
        cut: () => done.push("cut"),
        copy: () => done.push("copy"),
        paste: () => done.push("paste"),
        selectAll: () => done.push("selectAll"),
      })
      for (const edit of ["cut", "copy", "paste", "selectAll"] as const) viewer.edit(edit)
      expect(done).toEqual(["cut", "copy", "paste", "selectAll"])
    })

    it("tells a menu asked for on a snapshot in place of the browser's own", () => {
      const pane = paneIn()
      const menus: PageMenu[] = []
      const viewer = mountBrowser(pane, {
        content: { url: "http://localhost:5173/" },
        label: "page",
        live: false,
        snapshot: { src: "data:,", alt: "page" },
        partition: "pages",
        on: { menu: (menu) => menus.push(menu) },
      })
      const right = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX: 12,
        clientY: 34,
      })
      pane.querySelector(".browser-snapshot img")!.dispatchEvent(right)
      expect(right.defaultPrevented).toBe(true)
      expect(menus).toEqual([
        {
          x: 12,
          y: 34,
          selection: "",
          link: undefined,
          editable: false,
          can: { cut: false, copy: false, paste: false, selectAll: false },
        },
      ])
      // Nothing live to edit.
      viewer.edit("copy")
    })
  })

  context("as an agent looks at it", () => {
    const attached = (pane: HTMLElement) => {
      const page = pageOf(pane)
      attach(page, { url: "http://localhost:5173/work", back: false, forward: false })
      Object.assign(page, { getWebContentsId: () => 7 })
      return page
    }

    it("is seen once loaded and drawn: its view, where it is, its title and its laid-out size", () => {
      const pane = paneIn()
      const viewer = live(pane)
      const page = attached(pane)
      expect(viewer.seen()).toBeUndefined()
      page.dispatchEvent(event("did-stop-loading"))
      page.dispatchEvent(event("page-title-updated", { title: "Work" }))
      // 400 wide and 300 high: a phone's screen, scaled down whole to fit.
      viewer.size("phone")
      expect(viewer.seen()).toEqual({
        page: 7,
        url: "http://localhost:5173/work",
        title: "Work",
        width: phoneScreen.width,
        height: phoneScreen.height,
      })
    })

    it("isn't seen zoomed out further than its picture has pixels for, where a fresh load is sharper", async () => {
      const pane = paneIn()
      const viewer = live(pane)
      const page = attached(pane)
      page.dispatchEvent(event("did-stop-loading"))
      // 400 wide, a desktop's 1024 zoomed out into it: a picture 400 pixels across.
      expect(window.devicePixelRatio).toBe(1)
      expect(viewer.seen()).toBeUndefined()
      // As wide as a desktop's window, as it is.
      pane.style.width = `${desktopWidth + 100}px`
      await expect
        .poll(() => viewer.seen())
        .toMatchObject({ width: desktopWidth + 100, height: 300 })
    })

    it("isn't seen while it loads, has failed, rests as its picture or is kept out of sight", () => {
      const pane = paneIn()
      const viewer = live(pane)
      const page = attached(pane)
      viewer.size("phone")
      expect(viewer.seen()).toBeUndefined()
      page.dispatchEvent(event("did-stop-loading"))
      expect(viewer.seen()).toBeDefined()
      pane.style.display = "none"
      expect(viewer.seen()).toBeUndefined()
      pane.style.display = ""
      page.dispatchEvent(event("did-start-loading"))
      expect(viewer.seen()).toBeUndefined()
      page.dispatchEvent(event("did-fail-load", { errorCode: -105, isMainFrame: true }))
      expect(viewer.seen()).toBeUndefined()
    })

    it("isn't seen where nothing is live", () => {
      const pane = paneIn()
      const viewer = mountBrowser(pane, {
        content: { url: "https://example.com/" },
        label: "page",
        live: false,
        partition: "pages",
      })
      expect(viewer.seen()).toBeUndefined()
    })
  })
})
