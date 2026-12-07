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

// Logs the tests' page as it loads, when DEBUG names "viewers:requests" (Windows CI does):
// each socket the page opens back to Vitest (an orchestrator's or a tester's), each request
// that fails, is cut off or takes a second or more, and when the server closes, how many
// requests it served. It listens on the HTTP server itself, as Vitest's own middlewares answer
// the tests' pages before any plugin's would see them; a request still waiting when the page
// closes shows as cut off. It found why the session timed out on Windows (#1465, below).
const say = (line: string) =>
  process.stderr.write(`${new Date().toISOString()} viewers:requests ${line}\n`)

const requestTrace = (): ReturnType<typeof frameBundles> => ({
  name: "viewers:requests",
  configureServer(server) {
    const named = (process.env.DEBUG ?? "").split(/[\s,]+/).includes("viewers:requests")
    if (!named || !server.httpServer) return
    let served = 0
    server.httpServer.on("upgrade", (request) => {
      const type = new URL(request.url ?? "/", "http://localhost").searchParams.get("type")
      if (type) say(`${type} socket opened`)
    })
    server.httpServer.on("request", (request, response) => {
      served += 1
      const what = `${request.method} ${request.url}`
      const start = performance.now()
      response.on("close", () => {
        const ms = Math.round(performance.now() - start)
        const ended = response.writableFinished ? response.statusCode : "cut off"
        if (ms >= 1000 || ended === "cut off" || ended >= 400) say(`${what} ${ended} ${ms}ms`)
      })
    })
    server.httpServer.on("close", () => say(`server closed after ${served} requests`))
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
            // The page's first load waits on Vite: a scan of the tests' imports, then the
            // dependencies' prebundling, from an empty cache in every CI job. On a Windows
            // runner that took 50 s (15 s, then 34 s for one prebundled file), so Vitest's
            // default 60 s to connect ran out twice on a busier one (#1465). 3 min, as a load
            // that slow still finishes; a page that never connects fails in 3 min, not 1.
            connectTimeout: 180_000,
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
