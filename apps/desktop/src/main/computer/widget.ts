import type { HostRunner } from "../runner-host.js"
import type { Overlay, OverlayInfo } from "./overlay.js"

export type ComputerWidget = ReturnType<typeof computerWidget>

/** One floating copy per hold, even when several workspaces show the in-app widget. */
export const computerWidget = (options: {
  state: () => "focused" | "away" | "closed"
  open: (info: Pick<OverlayInfo, "handle" | "stopKey">, stop: () => void) => Overlay
  warn: (message: string, error: unknown) => void
}) => {
  let update: (() => void) | undefined

  const start = (
    computer: HostRunner["computer"],
    stop: () => void,
    stopKey: string | undefined,
    signal: AbortSignal,
  ) => {
    // The host's open request carries the lease. Only the name needs a snapshot
    // from computer.watch, never a new workspace connection or a second stop request.
    const show = async () => {
      const states = computer.watch()
      try {
        const { value } = await states.next()
        if (signal.aborted || !value?.holder) return
        const info = { handle: value.holder.handle, stopKey: stopKey ?? null }
        let overlay: Overlay | undefined
        const close = () => {
          if (update === refresh) update = undefined
          overlay?.close()
          overlay = undefined
        }
        const refresh = () => {
          const state = options.state()
          if (state === "closed") return close()
          try {
            if (state === "away") overlay ??= options.open(info, stop)
            overlay?.visible(state === "away")
          } catch (error) {
            close()
            options.warn("The computer use widget could not open.", error)
          }
        }
        signal.addEventListener("abort", close, { once: true })
        update = refresh
        refresh()
      } finally {
        await states.return?.()
      }
    }
    void show().catch((error: unknown) => {
      if (!signal.aborted) options.warn("The computer use holder was unavailable.", error)
    })
  }
  return { start, refresh: () => update?.() }
}
