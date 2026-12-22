import type { Backend, NovaFetchState } from "@novadeck/core/port"
import { createStore } from "@novadeck/core/store"

type Nova = NonNullable<Backend["nova"]>

// The demo's Nova: asked for (`download`, or switched on, as a runner before revision 33 did),
// it plays a download of pi's size over a few seconds, then is ready; switched off, it says
// nothing and keeps its "copy", as such a runner does. `show` puts it in any state, for the debug
// panel.
export type DemoNova = Nova & {
  readonly show: (enabled: boolean, fetch: NovaFetchState) => void
  // Starts the download where it isn't in place or under way, as the runner's `tour.fetch` does
  // since Nova left Experimental; tries a failed one again.
  readonly download: () => void
  // Holds a download once it has taken its first step, some MB in, for a spec to read it there,
  // and lets it go on.
  readonly hold: (held: boolean) => void
}

// pi 1.10.0's Linux archive, as the runner's pin names it.
const size = 59_061_180
const steps = 20
const stepMs = 150

export const createDemoNova = (): DemoNova => {
  const enabled = createStore(false)
  const fetch = createStore<NovaFetchState>({ state: "off" })
  let ready = false
  let held = false
  let timer: ReturnType<typeof setInterval> | undefined
  const stop = () => {
    if (timer !== undefined) clearInterval(timer)
    timer = undefined
  }
  const download = () => {
    stop()
    let step = 0
    fetch.update(() => ({ state: "downloading", received: 0, size }))
    timer = setInterval(() => {
      if (held && step > 0) return
      step += 1
      if (step < steps) {
        fetch.update(() => ({
          state: "downloading",
          received: Math.round((size * step) / steps),
          size,
        }))
        return
      }
      stop()
      ready = true
      fetch.update(() => ({ state: "ready" }))
    }, stepMs)
  }
  return {
    enabled,
    fetch,
    set: (on) => {
      enabled.update(() => on)
      if (!on) {
        stop()
        fetch.update(() => ({ state: "off" }))
      } else if (ready) fetch.update(() => ({ state: "ready" }))
      else if (fetch.getSnapshot().state !== "downloading") download()
    },
    download: () => {
      if (ready) fetch.update(() => ({ state: "ready" }))
      else if (fetch.getSnapshot().state !== "downloading") download()
    },
    hold: (on) => {
      held = on
    },
    show: (on, state) => {
      stop()
      ready = state.state === "ready"
      enabled.update(() => on)
      fetch.update(() => state)
    },
  }
}

export const isDemoNova = (nova: Backend["nova"] | undefined): nova is DemoNova =>
  nova !== undefined && "show" in nova
