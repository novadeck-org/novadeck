import { posix, win32 } from "node:path"

import type { Harness } from "@novadeck/harness-core/harness"

/**
 * Grok Build is installed outside Novadeck (Cursor docs / `curl` installer). The runner only checks
 * that `agent` is on PATH.
 */
export const installer: Harness["installer"] = () =>
  'echo "Install Grok Build (agent) from Cursor, then connect it in Novadeck." >&2; exit 1'

/** Common install locations for `agent` / `cursor-agent`. */
export const fallbacks: NonNullable<Harness["fallbacks"]> = ({ home, platform }) =>
  platform === "win32"
    ? [
        win32.join(home, ".local", "bin", "agent.exe"),
        win32.join(home, ".local", "bin", "cursor-agent.exe"),
      ]
    : [
        posix.join(home, ".local", "bin", "agent"),
        posix.join(home, ".local", "bin", "cursor-agent"),
      ]