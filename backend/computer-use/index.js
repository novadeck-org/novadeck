import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

/** The helper's file name on this platform. */
export const computerUseName =
  process.platform === "win32" ? "novadeck-computer-use.exe" : "novadeck-computer-use"

/**
 * The helper this package built for this platform, by `pnpm build`. Bundled, as into the
 * desktop app, this names a file beside the bundle that isn't there: the app passes the
 * helper it ships instead.
 */
export const computerUsePath = join(
  dirname(fileURLToPath(import.meta.url)),
  "dist",
  computerUseName,
)
