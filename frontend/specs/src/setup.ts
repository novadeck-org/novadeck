import { applyAppearance } from "@novadeck/ui/theme/apply"
import { afterAll, beforeEach, inject } from "vitest"
import { page, server } from "vitest/browser"

import { platformRead } from "./support/platform"
import { toastsPassThrough } from "./support/toasts"

import "@novadeck/ui/styles.css"

applyAppearance(document.documentElement, { theme: "coolant", scheme: "light" })

const viewport = server.config.browser.viewport

// A spec file whose chords or words depend on the system (it read `isMac()`) runs as both, so
// it must be on the config's list of those; one that isn't fails here, once its specs have run.
let file: { name: string; filepath: string } | undefined
afterAll(() => {
  if (!file || !platformRead()) return
  const { name, filepath } = file
  if (!inject("eachPlatform").some((path) => filepath.endsWith(`/${path}`)))
    throw new Error(
      `${name} reads isMac(), so its specs differ on a Mac: add it to eachPlatform in ` +
        "frontend/specs/vitest.config.ts, so it runs as a Mac and as Linux in every run",
    )
})

// Whether the page draws a frame within `ms`: Playwright's actions and the specs' settle waits
// all need frames, and a page that draws none while its timers still run leaves each spec to
// wait out its 30 s, and 5 s more for its failure's screenshot on CI. Quality run 47390514906
// (Test (Linux, 1/3)) had such a page, or one whose body moved on every frame, which its log
// can't tell apart: from a spec in inbox.spec.tsx on, every spec of the file timed out on all
// three tries, each failure's screenshot stuck "waiting for element to be stable", until the
// step's 22 minutes ran out with no error read. A page that draws none now fails each try fast.
const drawsWithin = (ms: number): Promise<boolean> =>
  new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), ms)
    requestAnimationFrame(() => {
      clearTimeout(timer)
      resolve(true)
    })
  })
// How many spec tries in a row, retries included, found the page drawing no frame. The first
// waits 20 s for one: a loaded macOS runner's page once drew none for over 15 s and then drew
// again (the register's viewers-diff-marker-frames-timeout). The ones after it wait 1 s: run
// 47390514906's page drew none, if that was it, for the rest of its file, 17 minutes.
let frameless = 0
const firstFrameMs = 20_000

beforeEach(async ({ task }) => {
  file = task.file
  // A spec that resizes the page puts it back: one that doesn't would run every spec after it in
  // its file at its size, but only when the file runs whole. The page goes back to size and the
  // spec after it fails here, naming the cause, so the rest of the file runs as it would alone.
  const { innerWidth: width, innerHeight: height } = window
  if (width !== viewport.width || height !== viewport.height) {
    await page.viewport(viewport.width, viewport.height)
    throw new Error(
      `The last spec left the page at ${width}x${height}, not ${viewport.width}x${viewport.height}: ` +
        "restore it with onTestFinished(() => page.viewport(...)) where it resizes",
    )
  }
  // The last spec's app unmounts first: until then it is live, and its effects and its unmount
  // can write to storage, which the clear below must not leave for this spec to read. Loaded
  // here, not at the top: react-dom must load after the counter run's render probe, which a
  // spec file installs as it loads (the `pure` entry adds no hooks of its own).
  const { cleanup } = await import("vitest-browser-react/pure")
  await cleanup()
  localStorage.clear()
  sessionStorage.clear()
  window.history.replaceState(null, "", "/")
  // Toasts that land mid-spec don't take its presses (support/toasts.tsx).
  toastsPassThrough()
  // Once the last spec's app is gone, as it may be what held the frames back.
  const waited = frameless === 0 ? firstFrameMs : 1_000
  if (!(await drawsWithin(waited))) {
    frameless += 1
    throw new Error(
      `The page drew no frame in ${waited / 1000} s (${frameless} ${frameless === 1 ? "try" : "tries"} in a row): ` +
        "an action or a settle wait can't end without one",
    )
  }
  frameless = 0
  // Vitest's 10 s for a hook, on top of the wait for a frame.
}, firstFrameMs + 10_000)
