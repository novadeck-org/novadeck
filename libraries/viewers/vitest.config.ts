import { playwright } from "@vitest/browser-playwright"
import { defineConfig } from "vitest/config"

import { retryOnCi } from "../../scripts/flakes/retry/vitest"
import { frameBundles } from "../../tools/build-kit/src/frame-bundles"

// Viewers draw into the DOM, and keeping their place is about real layout and scrolling,
// so their tests run in a real browser. What they wait for comes with rendered frames (a
// resize observer's report, a scroll), and on a loaded macOS runner a page went seconds
// without one while other files' pages ran beside it. So: one file at a time; reduced
// motion, so a jump lands at once rather than through an animation (one test opts back in);
// and the UI specs' 5 s for a check that waits on frames. The pages' lockdown runs in
// Electron's main process, so its tests run in Node.
const node = ["src/browser/host.test.ts", "src/browser/look.test.ts"]

// On Windows CI the browser project's one session has twice opened its page and then never
// connected (#1465): goto runs with no timeout, so Vitest's 60 s connectTimeout is all that
// ends it. With DEBUG naming "viewers:requests", the page's requests to the tests' server that
// fail or take a second or more are logged as they end, and when the server closes, how many
// it served and those still open: whether the page loaded, and which request it waited on.
const say = (line: string) =>
  process.stderr.write(`${new Date().toISOString()} viewers:requests ${line}\n`)

const requestTrace = (): ReturnType<typeof frameBundles> => ({
  name: "viewers:requests",
  configureServer(server) {
    if (!(process.env.DEBUG ?? "").split(",").includes("viewers:requests")) return
    const open = new Map<number, string>()
    let served = 0
    server.middlewares.use((request, response, proceed) => {
      const id = served++
      const what = `${request.method} ${request.url}`
      const start = performance.now()
      open.set(id, what)
      response.on("close", () => {
        open.delete(id)
        const ms = Math.round(performance.now() - start)
        const ended = response.writableFinished ? response.statusCode : "aborted"
        if (ms >= 1000 || ended === "aborted" || ended >= 400) say(`${what} ${ended} ${ms}ms`)
      })
      proceed()
    })
    server.httpServer?.on("close", () => {
      const left = [...open.values()].map((what) => `\n  ${what}`).join("")
      say(`server closed: ${served} requests, ${open.size} still open${left}`)
    })
  },
})

const config = defineConfig({
  test: {
    projects: [
      {
        // The 3D model viewer's code, bundled as its frame runs it.
        plugins: [frameBundles(), requestTrace()],
        test: {
          name: "browser",
          include: ["src/**/*.test.ts"],
          exclude: node,
          fileParallelism: false,
          expect: { poll: { timeout: 5000 } },
          browser: {
            enabled: true,
            headless: true,
            provider: playwright({ contextOptions: { reducedMotion: "reduce" } }),
            instances: [{ browser: "chromium" }],
            viewport: { width: 1024, height: 768 },
          },
        },
      },
      { test: { name: "node", include: node, environment: "node" } },
    ],
  },
})

export default retryOnCi(config)
