import { resolve } from "node:path"

import { bundleChecks, frontendUtilities } from "@novadeck/build-kit/bundle-checks"
import { contentSecurityPolicy } from "@novadeck/build-kit/content-security-policy"
import { fontsAsFiles } from "@novadeck/build-kit/fonts"
import { frameBundles } from "@novadeck/build-kit/frame-bundles"
import { hostingHeaders } from "@novadeck/build-kit/hosting-headers"
import { searchVisibility } from "@novadeck/build-kit/search-visibility"
import { thirdPartyNotices } from "@novadeck/build-kit/third-party-notices"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"

import { connect, headerRules, hidden, notFound } from "./src/deploy"

// The visitor build, for a website: the demo without its debug panel. The mode is `try`
// (see the scripts in package.json); how the build is deployed is src/deploy.ts.
const ui = resolve(import.meta.dirname, "../../frontend/ui")

export default defineConfig({
  base: "./",
  // What every page shares stays the UI's: its public files and its env files.
  publicDir: resolve(ui, "public"),
  envDir: ui,
  build: {
    manifest: true,
    // Fonts always ship as files, which the Content Security Policy allows.
    assetsInlineLimit: fontsAsFiles,
  },
  plugins: [
    tailwindcss(),
    react(),
    // A viewer's code as its sandboxed frame runs it, bundled into one script.
    frameBundles(),
    contentSecurityPolicy({ connect }),
    searchVisibility({ hidden }),
    bundleChecks({
      // One utility from each folder the UI's stylesheet scans: see the build kit.
      utilities: frontendUtilities,
      // What the page loads first, and the demo, which loads with its connection; the
      // website's hero waits on both. The first load's was set at 1.1 MB from the first build
      // with the demo drawn as terminals (1,058 kB, 663 kB of it the eleven fonts declared),
      // and raised to 1.3 MB in #439, when main sat about 100 bytes under it, to 1.31 MB
      // for the terminal font list and the app's scale (1,300,591 bytes on CI then), and to
      // 1.311 MB for the shipping gate's standing permits, their chat card and the Inbox's
      // Take back (about 900 bytes; 1,310,139 bytes on CI, main 1,309,217 locally), and to
      // 1.312 MB for files dropped on terminals and the chat (1,311,340 bytes on CI), and to
      // 1.313 MB for macOS's sidebar running to the window's top and the header's own
      // breakpoints (1,312,277 bytes on CI), and to 1.45 MB, by the owner's choice, when the
      // changes pane's Expand all and the hidden Experimental switch, merged together, took
      // main over it (1,313,101 bytes on CI before the switch, 1,313,172 with it locally). The
      // demo's was
      // raised to 195 kB for History's rows, which the demo keeps (190,171 bytes then), and
      // to 205 kB for the changes pane's layers and the small git its samples come from
      // (198,875 bytes then), to 210 kB for the Inbox's history of resolved rows, which the
      // demo's Inbox keeps (206,351 bytes then), and to 250 kB, by the owner's choice, when main
      // reached it (about 210,000 bytes on CI, and the folder path field's 4 bytes over it).
      budgets: {
        first: 1_450_000,
        demo: 250_000,
        demoModule: "/frontend/demo/src/visitor/connect.ts",
      },
    }),
    hostingHeaders({ rules: headerRules }),
    notFound(),
    // The licences of the packages the page carries, served beside it (THIRD_PARTY_NOTICES.txt).
    thirdPartyNotices(),
  ],
})
