import { setTimeout as delay } from "node:timers/promises"

import type { App, Event } from "electron"

type Kind = "click" | "drag" | "move" | "scroll" | "type" | "key"

export type GuardOptions = {
  kind: Kind
  deadline: number
  stop: () => void
}

const drainMs = 80
const expired = "The desktop action ran out of time."

/** Install before the first window. Includes guests, popups and developer tools. */
export class ComputerGuard {
  private active = false
  private count = ""
  private blocked = 0

  constructor(app: App) {
    app.on("web-contents-created", (_event, page) => {
      page.on("before-input-event", (event, input) => this.block(event, input.type))
      page.on("before-mouse-event", (event, mouse) => this.block(event, mouse.type))
    })
  }

  private block(event: Event, type: string) {
    if (!this.active) return
    event.preventDefault()
    if (!this.count || type === this.count) this.blocked++
  }

  /** Refuse all input, counting only what this action sends. Drain even after a failure. */
  async run<T>(
    act: () => Promise<T>,
    options?: GuardOptions,
  ): Promise<{ result: T; blocked: number }> {
    if (this.active) throw new Error("Novadeck is still guarding the last action.")
    const remaining = options ? options.deadline - Date.now() : 18_000
    if (remaining <= 0) throw new Error(expired)
    const kind = options?.kind
    this.count = !kind
      ? ""
      : kind === "key" || kind === "type"
        ? "keyDown"
        : kind === "click" || kind === "drag"
          ? "mouseDown"
          : "mouseMove"
    this.active = true
    this.blocked = 0
    let timer: NodeJS.Timeout | undefined
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(expired))
        options?.stop()
      }, remaining)
    })
    let result: T
    try {
      result = await Promise.race([act(), limit])
    } finally {
      clearTimeout(timer)
      await delay(drainMs)
      this.active = false
    }
    return { result, blocked: this.blocked }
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
      await delay(drainMs)
      if (!this.blocked && Date.now() < options.deadline) await wheel()
    }, options)
  }
}
