import type { App, Event, WebContents } from "electron"

type Kind = "click" | "drag" | "move" | "scroll" | "type" | "key"

export type GuardOptions = {
  kind: Kind
  deadline: number
  stop: () => void
  closing?: () => Promise<void> | undefined
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const quietMs = 100
const chunkSize = 256
const expired = "The desktop action ran out of time."

/** Install before the first window. Includes guests, popups and developer tools. */
export class ComputerGuard {
  private active = false
  private count = ""
  private keyboard = false
  private blocked = 0
  private events = 0
  private readonly pages = new Set<WebContents>()
  private readonly mouse = (event: Event, input: { type: string }) =>
    this.block(event, input.type, false)

  constructor(app: App) {
    app.on("web-contents-created", (_event, page) => {
      page.on("before-input-event", (event, input) => this.block(event, input.type, true))
      this.pages.add(page)
      page.once("destroyed", () => this.pages.delete(page))
      if (this.active && !this.keyboard) page.on("before-mouse-event", this.mouse)
    })
  }

  private block(event: Event, type: string, keyboard: boolean) {
    if (!this.active || keyboard !== this.keyboard) return
    event.preventDefault()
    this.events++
    if (type === this.count) this.blocked++
  }

  blockDrop() {
    if (!this.active) return false
    this.events++
    this.blocked++
    return true
  }

  // A helper reply says the OS accepted the input. Electron can still be dispatching
  // it. Require two quiet event-loop turns, starting over even for a key or button up.
  private async drain() {
    let events = this.events
    let quiet = 0
    while (quiet < 2) {
      // eslint-disable-next-line no-await-in-loop -- Each interval must follow the events from the last.
      await delay(quietMs / 2)
      quiet = events === this.events ? quiet + 1 : 0
      events = this.events
    }
  }

  /** Leave the mouse free for Stop during typing, and the keyboard during a click. Drain even after a failure. */
  async run<T>(
    act: () => Promise<T>,
    options: GuardOptions,
  ): Promise<{ result: T; blocked: number }> {
    if (this.active) throw new Error("Novadeck is still guarding the last action.")
    const remaining = Math.min(
      options.deadline - Date.now(),
      options.kind === "drag" ? 1000 : 18_000,
    )
    if (remaining <= 0) throw new Error(expired)
    const { kind } = options
    this.keyboard = kind === "key" || kind === "type"
    this.count = this.keyboard
      ? "keyDown"
      : kind === "click" || kind === "drag"
        ? "mouseDown"
        : "mouseMove"
    this.active = true
    this.blocked = 0
    if (!this.keyboard) for (const page of this.pages) page.on("before-mouse-event", this.mouse)
    let timer: NodeJS.Timeout | undefined
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(expired))
        options.stop()
      }, remaining)
    })
    let result: T
    try {
      result = await Promise.race([act(), limit])
    } finally {
      clearTimeout(timer)
      // Stop cancels the call immediately. The helper can still release keys or buttons on exit.
      await options.closing?.()
      await this.drain()
      this.active = false
      if (!this.keyboard) for (const page of this.pages) page.off("before-mouse-event", this.mouse)
    }
    return { result, blocked: this.blocked }
  }

  // Keep the guard up across chunks. Never send the rest of a paste (possibly
  // including Enter) once the first part has hit a Novadeck window.
  type(
    text: string,
    send: (text: string) => Promise<void>,
    options: GuardOptions,
    check: () => Promise<unknown>,
  ) {
    const characters = Array.from(text)
    return this.run(async () => {
      // Each type call validates its own text. Check the entire paste before
      // sending a prefix that could already include a command and Enter.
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
        // eslint-disable-next-line no-await-in-loop -- Check for a blocked chunk before sending another.
        await this.drain()
        if (this.blocked) return
      }
    }, options)
  }

  // Electron doesn't report wheel input to before-mouse-event. Probe the target
  // with a move first, even if the pointer was already there, before sending a wheel.
  scroll(
    point: { x: number; y: number },
    move: (x: number, y: number) => Promise<void>,
    wheel: () => Promise<void>,
    options: GuardOptions,
  ) {
    return this.run(async () => {
      await move(point.x === 0 ? 1 : point.x - 1, point.y)
      await delay(20)
      await move(point.x, point.y)
      await this.drain()
      if (!this.blocked && Date.now() < options.deadline) await wheel()
    }, options)
  }
}
