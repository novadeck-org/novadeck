import { resolve } from "node:path"

import { bundleChecks, frontendUtilities } from "@novadeck/build-kit/bundle-checks"
import { configuredSources } from "@novadeck/build-kit/connect-sources"
import { contentSecurityPolicy } from "@novadeck/build-kit/content-security-policy"
import { fontsAsFiles } from "@novadeck/build-kit/fonts"
import { frameBundles } from "@novadeck/build-kit/frame-bundles"
import { thirdPartyNotices } from "@novadeck/build-kit/third-party-notices"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

// The desktop app's page, which the app packages and loads (renderer/, built to dist/), and
// in development serves on the port the app waits for. Mode `web` is the browser app's page
// (renderer/web/, built to dist-web/), which `pnpm dev:web` serves beside a runner. Both
// connect to a runner. electron.vite.config.ts builds the main process, apart.
const ui = resolve(import.meta.dirname, "../../frontend/ui")
const page = (mode: string) =>
  mode === "web"
    ? { root: "renderer/web", outDir: "../../dist-web" }
    : { root: "renderer", outDir: "../dist" }

export default defineConfig(({ mode }) => ({
  base: "./",
  root: resolve(import.meta.dirname, page(mode).root),
  // What every page shares stays the UI's: its public files and its env files.
  publicDir: resolve(ui, "public"),
  envDir: ui,
  // The demo always previews the welcome dialog; Vitest keeps explicit first-run fixtures.
  define: {
    "import.meta.env.VITE_WELCOME_PREVIEW": JSON.stringify(
      process.env.VITEST === "true" ? "false" : "true",
    ),
  },
  build: {
    outDir: page(mode).outDir,
    emptyOutDir: true,
    manifest: true,
    ...(mode === "web"
      ? {}
      : {
          rollupOptions: {
            input: {
              index: resolve(import.meta.dirname, "renderer/index.html"),
              computer: resolve(import.meta.dirname, "renderer/computer.html"),
            },
          },
        }),
    // Fonts always ship as files, which the Content Security Policy allows.
    assetsInlineLimit: fontsAsFiles,
  },
  plugins: [
    tailwindcss(),
    react(),
    // A viewer's code as its sandboxed frame runs it, bundled into one script.
    frameBundles(),
    // Every build reaches what it is configured for.
    contentSecurityPolicy({ connect: configuredSources }),
    // The demo's and the debug panel's utilities, as every frontend build guards them, and the
    // UI's own folder's, since this config is outside it.
    bundleChecks({ utilities: frontendUtilities }),
    // The licences of the packages the page carries, beside it (THIRD_PARTY_NOTICES.txt).
    thirdPartyNotices(),
  ],
  resolve: {
    dedupe: ["react", "react-dom"],
  },
  server: {
    port: 5173,
    strictPort: true,
  },
}))
