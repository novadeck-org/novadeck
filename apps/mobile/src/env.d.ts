/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Whether Vite is serving the page (`pnpm dev`), where a made-up list stands in for native code. */
  readonly NOVADECK_STAND_IN?: boolean
}
