import { defineConfig, type Plugin } from "vite"

/**
 * The page's policy as `pnpm dev` needs it: Vite's own socket for reloads, and the styles it
 * injects as elements. It applies while serving only, so a build keeps the policy as written.
 */
export const devPolicy = (html: string): string =>
  html
    .replace("connect-src 'none'", "connect-src 'self' ws://127.0.0.1:*")
    .replace("style-src 'self'", "style-src 'self' 'unsafe-inline'")

const servedPolicy = (): Plugin => ({
  name: "novadeck-mobile-served-policy",
  apply: "serve",
  transformIndexHtml: devPolicy,
})

// The shell's three screens, which `cap sync` copies from dist/ into each native project.
export default defineConfig(({ command }) => ({
  // The made-up list that stands in for native code (src/computers/plugin.ts): a served page
  // has it, a build has not, whatever mode or environment it is built in.
  define: { "import.meta.env.NOVADECK_STAND_IN": JSON.stringify(command === "serve") },
  // Relative, as the binary serves the page from its own root on each platform.
  base: "./",
  server: { port: 5195, strictPort: true },
  build: {
    // Never inlined: the policy allows no `data:` and no inline script or style.
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
  },
  plugins: [servedPolicy()],
}))
