import { posix, win32 } from "node:path"

import type { Install } from "@novadeck/harness-core/harness"

/**
 * Where Grok Build keeps user state: `~/.grok` (`agent inspect` → User config). The person's own
 * `GROK_HOME` may move it; Novadeck does not set that for their agent.
 */
export const grokHome = ({
  env,
  home,
  platform,
}: Pick<Install, "env" | "home" | "platform">): string => {
  const rules = platform === "win32" ? win32 : posix
  const moved = env.GROK_HOME
  if (moved) return moved === "~" ? home : moved.startsWith("~/") ? rules.join(home, moved.slice(2)) : moved
  return rules.join(home, ".grok")
}

/** Its home: presence means the CLI has run here (config, sessions, plugins). */
export const home = grokHome
