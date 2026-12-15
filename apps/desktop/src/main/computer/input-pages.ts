import { setTimeout as delay } from "node:timers/promises"

import type { IpcMain, IpcMainEvent, WebContents } from "electron"

import { computerChannel } from "../../bridge.js"

// Only the app's own top-level pages have this bridge. Guest pages have no
// access to a runner. A new document obtains the mark in its preload.
export class InputPages {
  private acting = false
  private sequence = 0
  private waiting = new Map<WebContents, (ok: boolean, reason?: string) => void>()
  refusal: string | undefined
  revision = 0

  constructor(
    ipc: IpcMain,
    private readonly pages: () => WebContents[],
    trusted: (event: IpcMainEvent) => boolean,
  ) {
    // Covered Wayland windows can stop painting while still reporting visible.
    // Main's clock runs even when Chromium throttles background timers.
    ipc.handle(computerChannel, () => delay(35))
    ipc.on(computerChannel, (event, phase, id, reason) => {
      if (phase === "initial") {
        event.returnValue = this.acting
        if (this.acting) {
          this.revision++
          // A reload replaces the document that owed an acknowledgement.
          // Its preload takes the mark now and the new page drains afresh.
          if (trusted(event)) this.waiting.get(event.sender)?.(true)
        }
        return
      }
      if (id !== this.sequence || !trusted(event)) return
      this.waiting.get(event.sender)?.(
        phase === "ready",
        typeof reason === "string" ? reason : undefined,
      )
    })
  }

  async mark(phase: "begin" | "drain") {
    this.acting = true
    const id = ++this.sequence
    const results = await Promise.all(
      this.pages().map(
        (page) =>
          new Promise<boolean>((resolve) => {
            if (page.isDestroyed() || page.isCrashed()) return resolve(true)
            const finish = (ok: boolean, reason?: string) => {
              clearTimeout(timer)
              page.off("did-navigate", gone)
              page.off("destroyed", gone)
              page.off("render-process-gone", gone)
              this.waiting.delete(page)
              if (reason) this.refusal ??= reason.slice(0, 900)
              resolve(ok)
            }
            const gone = () => {
              this.revision++
              finish(true)
            }
            const timer = setTimeout(() => finish(false), 5000)
            page.once("did-navigate", gone)
            this.waiting.set(page, finish)
            page.once("destroyed", gone)
            page.once("render-process-gone", gone)
            try {
              page.send(computerChannel, phase, id)
            } catch {
              finish(page.isDestroyed() || page.isCrashed())
            }
          }),
      ),
    )
    if (!results.every(Boolean))
      throw new Error("A window could not finish sending the agent's input.")
  }

  end() {
    this.acting = false
    this.refusal = undefined
    for (const page of this.pages()) {
      try {
        if (!page.isDestroyed() && !page.isCrashed()) page.send(computerChannel, "end")
      } catch {
        // A disappearing page must not leave the others marked.
      }
    }
  }
}
