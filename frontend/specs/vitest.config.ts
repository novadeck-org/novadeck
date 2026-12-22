import { resolve } from "node:path"

import { frameBundles } from "@novadeck/build-kit/frame-bundles"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { playwright } from "@vitest/browser-playwright"
import { defineConfig, type TestProjectInlineConfiguration } from "vitest/config"

import { retryOnCi } from "../../scripts/flakes/retry/vitest"
import { LongFirst } from "./long-first"
import type { Platform } from "./src/support/platform"

// On CI a failed behaviour spec leaves a screenshot in .vitest/attachments/, which the
// workflow uploads. Tracing slows every spec, so it records only when asked for, as a
// CI re-run with debug logging does; a failed spec's trace then joins its screenshot.
const ci = Boolean(process.env.CI)
const trace = Boolean(process.env.NOVADECK_UI_TRACE)

// The dependencies a browser project loads only once its views or terminals open, optimized
// before it starts, as a reload partway through fails the specs it reaches.
const optimizedUpFront = [
  "@ark-ui/react/select",
  "@ark-ui/react/tabs",
  "@novadeck/ui > @novadeck/items > @discourse/jxr/decode.js",
  "@novadeck/protocol > @orpc/contract",
  "@novadeck/protocol > zod",
  "@novadeck/emulator > @xterm/addon-fit",
  "@novadeck/emulator > @xterm/addon-unicode-graphemes",
  "@novadeck/emulator > @xterm/addon-web-links",
  "@novadeck/emulator > @xterm/addon-webgl",
  "@novadeck/emulator > @xterm/xterm",
  // The scripted runner some specs connect to, over a message port.
  "@novadeck/runner-adapter > @orpc/server",
  "@novadeck/runner-adapter > @orpc/server/message-port",
  "@novadeck/wire > @orpc/client",
  "@novadeck/wire > @orpc/client/standard",
  "@novadeck/wire > @orpc/standard-server-peer",
  "@xyflow/react",
  // The setup file's cleanup, loaded in its hook, after a spec file's own imports.
  "vitest-browser-react/pure",
]

// The specs whose app runs differently on a Mac: the chords they press or the words they read
// come from `isMac()` (support/workspace.tsx). They run a second time as a Mac
// (`behaviour-mac`), on every system: the main pass follows the browser's own system, as every
// package's browser tests do, so Linux, where every pull request runs the specs, covers both.
// On a Mac the second pass repeats the first, by design: choosing it by the host would make
// what this package runs differ by system, which a `neutral` package may not (scripts/workspace's
// fence). A spec that reads `isMac()` from a file not listed here fails, naming this list
// (setup.ts).
export const eachPlatform = [
  "src/agents/tour-driver.spec.tsx",
  "src/companions/companions.spec.tsx",
  "src/desktop/portable.spec.tsx",
  "src/desktop/sandbox.spec.tsx",
  "src/desktop/updates.spec.tsx",
  "src/desktop/whats-new.spec.tsx",
  "src/interaction/dictation.spec.tsx",
  "src/interaction/keyboard.spec.tsx",
  "src/interaction/search.spec.tsx",
  "src/projects/files.spec.tsx",
  "src/projects/pins.spec.tsx",
  "src/projects/sessions.spec.tsx",
  "src/terminals/clipboard.spec.tsx",
  "src/terminals/keys.spec.tsx",
  "src/terminals/move.spec.tsx",
  "src/terminals/team-fold.spec.tsx",
  "src/terminals/terminals.spec.tsx",
  "src/views/canvas-sessions.spec.tsx",
  "src/views/grid.spec.tsx",
  "src/views/zen.spec.tsx",
  "src/visitor.spec.tsx",
  "src/workspace/routing.spec.tsx",
  "src/workspace/sidebar.spec.tsx",
]

// The behaviour specs, of `include`, running the app as `platform` (support/platform.ts), or as
// the browser's own system when it's undefined.
const behaviour = (name: string, include: string[], platform: Platform | undefined) =>
  ({
    extends: true,
    // Let concurrent runs pick free ports; the app dev server keeps its strict one.
    server: { strictPort: false },
    // Nearly every spec opens the demo's terminals, the emulator among them.
    optimizeDeps: { include: optimizedUpFront },
    test: {
      name,
      include,
      provide: { platform, eachPlatform },
      exclude: ["src/workspace/motion.spec.tsx", "src/counters/**"],
      // The system first, before anything loads the app (support/platform.ts).
      setupFiles: ["./src/support/platform.ts", "./src/setup.ts"],
      // Whole-app renders under CI load can take longer than the 1s default.
      expect: { poll: { timeout: 5000 } },
      // A file's first spec opens the whole app cold: the first view switch and drag also
      // load and compile their code. In a full run on a loaded machine that first spec has
      // taken 13-18s (the Canvas one takes about 3s alone), against the 15s default. 30s
      // keeps about 1.7x headroom over the slowest seen. A failing element assertion or
      // action waits out what is left of it, so a failure now takes up to 30s to report.
      testTimeout: 30_000,
      browser: {
        enabled: true,
        commands: {
          // Native held-pointer gestures let specs inspect a drag before release.
          pinPointer: async (
            { page, frame },
            action: "press" | "move" | "release",
            point?: { x: number; y: number },
          ) => {
            if (action === "release") return page.mouse.up()
            const bounds = await (
              await frame()
            )
              .frameElement()
              .then((element) => element.boundingBox())
            if (!bounds || !point) throw new Error("Missing drag point or test frame")
            await page.mouse.move(bounds.x + point.x, bounds.y + point.y, {
              steps: action === "move" ? 16 : 1,
            })
            if (action === "press") await page.mouse.down()
          },
          // Fails the page's requests for what `glob` matches, as a part that couldn't be
          // fetched, till it's let through again.
          failFetches: async ({ page }, glob: string, failing: boolean) => {
            if (failing) await page.route(glob, (route) => route.abort("failed"))
            else await page.unroute(glob)
          },
        },
        headless: true,
        screenshotFailures: ci,
        ...(trace
          ? { trace: { mode: "retain-on-failure", tracesDir: "test-results/traces" } }
          : {}),
        // English dates, as the specs expect, whatever the machine's locale.
        provider: playwright({
          contextOptions: { reducedMotion: "reduce", locale: "en-US" },
        }),
        instances: [{ browser: "chromium" }],
        viewport: { width: 1440, height: 900 },
      },
    },
  }) satisfies TestProjectInlineConfiguration

const config = defineConfig({
  // The specs render the whole app with its stylesheet, so they build it as the apps do, the
  // viewers' frame code (`?frame`) included.
  plugins: [tailwindcss(), react(), frameBundles()],
  // The UI's public files are the page's: the voice worklet is loaded from the document's base.
  publicDir: resolve(import.meta.dirname, "../ui/public"),
  test: {
    restoreMocks: true,
    sequence: { sequencer: LongFirst },
    // Every project runs as the browser's own system but the one `behaviour` sets.
    provide: { platform: undefined, eachPlatform },
    projects: [
      {
        extends: true,
        test: {
          name: "integration",
          // The tests that render the whole workspace over the spec backend, in jsdom as the
          // unit project runs them, with the same budget for a cold first render.
          environment: "jsdom",
          testTimeout: 20_000,
          include: ["src/**/*.test.ts"],
        },
      },
      behaviour("behaviour", ["src/**/*.spec.tsx"], undefined),
      behaviour("behaviour-mac", eachPlatform, "mac"),
      {
        extends: true,
        server: { strictPort: false },
        // The counter run fails the build on its counts, so it must not meet a reload when
        // Vite finds a dependency to optimize partway through: they are optimized up front.
        optimizeDeps: { include: optimizedUpFront },
        test: {
          name: "counters",
          include: ["src/counters/**/*.spec.tsx"],
          setupFiles: ["./src/setup.ts"],
          // The warm-up loads the views' code in real time, cold and under load in a full run.
          expect: { poll: { timeout: 30_000 } },
          // One long run: 13 terminals through three phases, a real frame per scripted step.
          testTimeout: 180_000,
          browser: {
            enabled: true,
            headless: true,
            screenshotFailures: false,
            provider: playwright({
              contextOptions: { reducedMotion: "reduce", locale: "en-US" },
            }),
            instances: [{ browser: "chromium" }],
            viewport: { width: 1440, height: 900 },
          },
        },
      },
      {
        extends: true,
        server: { strictPort: false },
        // Its specs open the demo's terminals, the emulator among them, as the behaviour specs do.
        optimizeDeps: { include: optimizedUpFront },
        test: {
          name: "motion",
          include: ["src/workspace/motion.spec.tsx"],
          setupFiles: ["./src/setup.ts"],
          expect: { poll: { timeout: 5000 } },
          // Its first spec opens the app cold too, as the behaviour project's comment says.
          testTimeout: 30_000,
          browser: {
            enabled: true,
            headless: true,
            screenshotFailures: false,
            provider: playwright({
              contextOptions: { reducedMotion: "no-preference", locale: "en-US" },
            }),
            instances: [{ browser: "chromium" }],
            viewport: { width: 1440, height: 900 },
          },
        },
      },
    ],
  },
})

// The counter run measures a run; a second one would only take three minutes more to fail.
export default retryOnCi(config, { exempt: ["counters"] })
