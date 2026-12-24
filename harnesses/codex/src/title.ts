import { readdir, stat } from "node:fs/promises"
import { join } from "node:path"

import type { PromptShown } from "@novadeck/harness-core/events"
import type { Install } from "@novadeck/harness-core/harness"

import { liveRollout } from "./conversation.js"
import { codexHome } from "./home.js"
import { besideRollout } from "./side.js"

/**
 * The items Novadeck's shim gives Codex's terminal title, as one `-c` setting: its run
 * state, then the start of its thread's id, as "Ready | 01a0f932-a824-7c30-b713-b59ed...".
 * Novadeck shows no terminal's own title, so the person never sees it.
 */
export const titleSetting = "tui.terminal_title=['status','thread-id']"

// The run states Codex's `status` item says (`run_state_status_text` in its TUI, 0.159.3).
const states = new Set(["Ready", "Working", "Thinking", "Waiting", "Starting"])

// The start of a thread's id, which it cuts short with an ellipsis.
const threadId = /^([0-9a-f]{8}(?:-[0-9a-f]+)*)(?:\.\.\.|…)?$/

/**
 * Whether Codex's title says its prompt shows: of its items, joined by " | ", exactly one
 * is a run state, and it is Ready, and exactly one is a thread's id. Codex says Ready only
 * once its own prompt is up: never behind its folder-trust, hooks review, sign-in, update
 * or resume picker screens (probed 2026-10-01, 0.159.3); Working during a turn, Ready again
 * after. So any title the person gives it with `status` and `thread-id` among its items
 * tells as well as the shim's; one without its thread's id tells nothing.
 */
export const title = (text: string, at: number): PromptShown | undefined => {
  const parts = text.split(" | ")
  const said = parts.filter((part) => states.has(part))
  const ids = parts.flatMap((part) => threadId.exec(part)?.[1] ?? [])
  if (said.length !== 1 || said[0] !== "Ready" || ids.length !== 1) return undefined
  return {
    type: "prompt-shown",
    agent: "codex",
    instance: null,
    startedAt: at,
    sessionPrefix: ids[0]!,
  }
}

/** Whether Codex's title says a turn runs: its one run state is past Ready and Starting. */
export const titleWorking = (text: string): boolean => {
  const said = text.split(" | ").filter((part) => states.has(part))
  return said.length === 1 && said[0] !== "Ready" && said[0] !== "Starting"
}

/**
 * The shortest start of a thread's id that may confirm a new thread. Codex's ids are
 * UUIDv7: 12 hex digits of milliseconds, then the version digit and 3 random ones, then a
 * group whose first 2 bits are the variant and 14 random. Through that group, 23
 * characters, two threads started in the same millisecond share it with odds of 1 in
 * 2^26 (about 67 million); a shorter start, down to the bare time, may name another
 * thread of the same moment, so it never confirms one.
 */
export const confirmingPrefix = 23

// How long a thread shown while a turn runs has to write its rollout: a spawned agent's came some
// 5 ms after its lock (probed 2026-12-23, 0.180.0).
const spawnedWithinMs = 500

/**
 * Whether the thread is kept beside the root, by its rollout: a side conversation (`sideRollout`)
 * or a spawned agent (`spawnedRollout`). Codex writes either's as it makes the thread, right after
 * its lock and before the thread is there to show (`live_writer::create_thread` persists an
 * `attached_thread`'s, 0.171.0 source), so a title naming it comes after. A new root's comes only
 * with its first prompt: no rollout is no such thread, and waiting for one would hold every
 * `/clear` up. While a turn runs (`turning`), as it may be spawning agents, one not there yet, or
 * whose first record isn't, is looked for once more after a moment.
 */
const besideRoot = async (where: Install, session: string, turning: boolean): Promise<boolean> => {
  const look = async () => {
    const path = await liveRollout(where, session)
    return path === undefined ? undefined : besideRollout(path)
  }
  let beside = await look()
  if (beside === undefined && turning) {
    await new Promise((resolve) => setTimeout(resolve, spawnedWithinMs))
    beside = await look()
  }
  return beside === true
}

// How long before its title came a new thread's lock may be made: Codex sets the title once the
// thread is up, and on a loaded Windows runner a `/clear`'s came 1.03 s after its lock (2026-12-17,
// 0.178.0). A clock that rounds is well within it.
const lockedWithinMs = 5_000

/**
 * Whether Codex just started, as a new root thread, the thread whose id starts with
 * `prefix`. It writes and holds a lock for each thread it starts through its thread store
 * (`live_writer::create_thread`, 0.159.3): a new or cleared root, but also an agent it
 * spawns (with `parent_thread_id`); none for an ephemeral `/side` fork (0.170.0's by default), whose id its title
 * shows alike, but one from 0.171.0 for a `/side` fork it keeps, whose rollout says so
 * (`besideRoot`). So the lock must be made from a few seconds before the title
 * (`lockedWithinMs`) to a moment after it (an agent's was made at its spawn, inside an earlier
 * turn, and its rollout names it one however lately), and, where `holds` can
 * tell, held by a process of the terminal's foreground group, where its Codex runs (a
 * wrapper may run the program that holds it). From 0.180.0 the person may start one while a turn
 * runs (`/new`), as `turning` says one did as the title came: agents are spawned only within one,
 * so there the thread's rollout must not name it one.
 */
export const startedSession = async (
  where: Install,
  prefix: string,
  since: number,
  holds?: (path: string) => Promise<boolean | undefined>,
  turning = false,
  waitMs = 2_000,
): Promise<boolean> => {
  if (prefix.length < confirmingPrefix) return false
  const locks = join(codexHome(where), "thread-writer-locks")
  const until = Date.now() + waitMs
  for (;;) {
    // eslint-disable-next-line no-await-in-loop -- Looked for again until it shows.
    const names = await readdir(locks).catch(() => [] as string[])
    for (const name of names) {
      if (!name.startsWith(prefix) || !name.endsWith(".lock")) continue
      const path = join(locks, name)
      // eslint-disable-next-line no-await-in-loop -- Few locks share a thread's prefix.
      const made = await stat(path).then(
        (file) => file.mtimeMs,
        () => 0,
      )
      // A second of slack after it for clocks that round.
      if (made < since - lockedWithinMs || made > since + waitMs + 1_000) continue
      // eslint-disable-next-line no-await-in-loop -- As above.
      if ((await holds?.(path)) === false) continue
      // eslint-disable-next-line no-await-in-loop -- As above.
      if (!(await besideRoot(where, name.slice(0, -".lock".length), turning))) return true
    }
    if (Date.now() >= until) return false
    // eslint-disable-next-line no-await-in-loop -- As above.
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}
