import type { App, Event, Input, Menu, WebContents } from "electron"

import type { InputPages } from "./input-pages.js"

type Kind = "click" | "drag" | "move" | "scroll" | "type" | "key"

export type GuardOptions = {
  kind: Kind
  deadline: number
  stop: (reason?: string) => void
  closing?: () => Promise<void> | undefined
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const quietMs = 100
const chunkSize = 256
const expired = "The desktop action ran out of time."

// Catch the accelerators in guests and popups as well as app windows. Leave
// Ctrl+Shift+F12 for Stop and Ctrl+Shift+C for copying from a terminal.
const blockTools = (event: Event, input: Input) => {
  const key = input.key.toLowerCase()
  if (
    (key === "f12" && !input.control && !input.shift && !input.alt && !input.meta) ||
    (((input.control && input.shift) || (input.meta && input.alt)) && ["i", "j"].includes(key))
  )
    event.preventDefault()
}

/** Mark input without consuming the events the page handles, including Stop. */
export class ComputerGuard {
  private active = false
  private restoreTools: (() => void) | undefined
  private events = 0
  private readonly pages = new Set<WebContents>()
  private readonly mouse = (_event: unknown, input: { type: string }) => {
    // Movement can be continuous. The helper has already sent the whole
    // path. Still wait for every button, wheel and keyboard event.
    if (input.type !== "mouseMove") this.observe()
  }
  private readonly observe = () => {
    this.events++
  }

  constructor(
    private readonly app: App,
    private readonly windows?: InputPages,
    private readonly desktop?: { menu(): Menu | null; pages(): WebContents[] },
  ) {
    app.on("web-contents-created", (_event, page) => {
      this.pages.add(page)
      page.once("destroyed", () => this.pages.delete(page))
      if (this.active) this.listen(page)
    })
  }

  // Protect the whole hold, including the gaps between input actions. The
  // developer console can schedule work for after the input mark is gone.
  hold(stop: (reason: string) => void) {
    // A replacement hold can open while the previous input still drains.
    // Transfer the lock synchronously. run() still rejects overlapping input.
    this.restoreTools?.()
    this.restoreTools = undefined
    const item = this.desktop?.menu()?.getMenuItemById("developer-tools")
    const enabled = item?.enabled
    if (item) item.enabled = false
    const listeners = new Map<WebContents, () => void>()
    const watch = (page: WebContents) => {
      if (page.isDestroyed() || listeners.has(page)) return
      const opened = () => {
        try {
          page.closeDevTools()
        } catch {
          // A disappearing console still ends the hold.
        }
        stop("Developer tools opened. Computer use stopped.")
      }
      const detach = () => {
        page.off("devtools-opened", opened)
        page.off("before-input-event", blockTools)
        page.off("destroyed", detach)
        listeners.delete(page)
      }
      listeners.set(page, detach)
      page.on("devtools-opened", opened)
      page.on("before-input-event", blockTools)
      page.once("destroyed", detach)
    }
    const created = (_event: Event, page: WebContents) => watch(page)
    this.app.on("web-contents-created", created)
    const release = () => {
      this.app.off("web-contents-created", created)
      for (const detach of listeners.values()) detach()
      if (item && enabled !== undefined) item.enabled = enabled
    }
    try {
      for (const page of this.desktop?.pages() ?? []) {
        if (page.isDestroyed()) continue
        watch(page)
        if (!page.isDevToolsOpened()) continue
        page.closeDevTools()
        if (!page.isDestroyed() && page.isDevToolsOpened())
          throw new Error("Close developer tools before using the computer.")
      }
    } catch (error) {
      release()
      throw error
    }
    return () => {
      if (this.active) this.restoreTools = release
      else release()
    }
  }

  private listen(page: WebContents) {
    page.on("before-input-event", this.observe)
    page.on("before-mouse-event", this.mouse)
  }

  // The helper's reply only means the OS accepted the input. Require two
  // quiet turns of Electron's main loop and a round trip through every page.
  private async drain() {
    let events = this.events
    let quiet = 0
    while (quiet < 2) {
      // eslint-disable-next-line no-await-in-loop -- Start again even for a key or button up.
      await delay(quietMs / 2)
      quiet = events === this.events ? quiet + 1 : 0
      events = this.events
    }
    const revision = this.windows?.revision
    await this.windows?.mark("drain")
    if (events !== this.events || revision !== this.windows?.revision) await this.drain()
  }

  async run<T>(act: () => Promise<T>, options: GuardOptions): Promise<T> {
    if (this.active) throw new Error("Novadeck is still delivering the last action.")
    const remaining = Math.min(options.deadline - Date.now(), 18_000)
    if (remaining <= 0) throw new Error(expired)
    this.active = true
    for (const page of this.pages) this.listen(page)
    let timedOut = false
    const stop = (reason: string) => {
      if (timedOut) return
      timedOut = true
      options.stop(reason)
    }
    const timer = setTimeout(() => stop(expired), remaining)
    let refusal: string | undefined
    try {
      let result: T
      try {
        await this.windows?.mark("begin").catch((error: unknown) => {
          stop("A window did not acknowledge the action. Computer use stopped.")
          throw error
        })
        if (timedOut) throw new Error(expired)
        result = await act()
      } finally {
        await options.closing?.()
        // Stop releases the hold immediately. Keep observing and refuse any
        // new action until even a previously silent page has drained.
        for (;;) {
          try {
            // eslint-disable-next-line no-await-in-loop -- Retry only after the previous barrier failed.
            await this.drain()
            break
          } catch {
            stop("A window could not finish sending the agent's input. Computer use stopped.")
            // eslint-disable-next-line no-await-in-loop -- Give a reconnecting page time to recover.
            await delay(500)
          }
        }
        refusal = this.windows?.refusal
        this.windows?.end()
      }
      if (timedOut) throw new Error(expired)
      if (refusal) throw new Error(refusal)
      return result
    } finally {
      clearTimeout(timer)
      for (const page of this.pages) {
        page.off("before-input-event", this.observe)
        page.off("before-mouse-event", this.mouse)
      }
      this.active = false
      this.restoreTools?.()
      this.restoreTools = undefined
    }
  }

  type(
    text: string,
    send: (text: string) => Promise<void>,
    options: GuardOptions,
    check: () => Promise<unknown>,
  ) {
    const characters = Array.from(text)
    return this.run(async () => {
      // Reject the whole text before sending a prefix that might include Enter.
      if (characters.length > chunkSize) await check()
      for (let i = 0; i < characters.length; i += chunkSize) {
        if (Date.now() >= options.deadline) throw new Error(expired)
        try {
          // eslint-disable-next-line no-await-in-loop -- Wait for the helper before sending more.
          await send(characters.slice(i, i + chunkSize).join(""))
        } catch (error) {
          if (!i || !(error instanceof Error)) throw error
          throw new Error(`Sent ${i} characters. The next part failed. ${error.message}`, {
            cause: error,
          })
        }
        if (i + chunkSize >= characters.length) return
        // eslint-disable-next-line no-await-in-loop -- Drain page calls and check for a refusal first.
        await this.drain().catch((error: unknown) => {
          options.stop("A window could not finish sending the agent's input. Computer use stopped.")
          throw error
        })
        if (this.windows?.refusal) return
      }
    }, options)
  }
}
