import { createReadStream } from "node:fs"

import type { SessionObserved } from "@novadeck/harness-core/events"

// How much of a rollout's first line is read for its `session_meta`: it holds the thread's
// instructions, tens of kilobytes.
const metaBytes = 1 << 20

/** The file's first line, as far as `metaBytes` reach; undefined where it can't be read. */
const firstLine = (path: string): Promise<string | undefined> =>
  new Promise((resolve) => {
    let text = ""
    const stream = createReadStream(path, { encoding: "utf8", end: metaBytes - 1 })
    stream.on("data", (chunk) => {
      text += chunk
      const end = text.indexOf("\n")
      if (end < 0) return
      resolve(text.slice(0, end))
      stream.destroy()
    })
    stream.on("end", () => resolve(undefined))
    stream.on("error", () => resolve(undefined))
  })

type Meta = {
  readonly attached_thread?: unknown
  readonly thread_source?: unknown
  readonly parent_thread_id?: unknown
  readonly source?: unknown
}

/** What the rollout's first record says of its thread; undefined where it can't be read. */
const metaOf = async (path: string): Promise<Meta | undefined> => {
  const line = await firstLine(path)
  if (line === undefined) return undefined
  try {
    const { type, payload } = JSON.parse(line) as { type?: unknown; payload?: Meta }
    return type === "session_meta" ? (payload ?? {}) : undefined
  } catch {
    return undefined
  }
}

/** The source Codex's TUI gives a `/side` conversation it keeps (`ATTACHED_SIDE_CHAT_SOURCE`). */
export const sideSource = "tui_side_chat"

/**
 * Whether the rollout is a side conversation's, kept with its root: from 0.171.0 Codex keeps a
 * `/side` conversation as a thread of its own, with a writer lock and a rollout, whose
 * `session_meta` marks it `attached_thread`, its `thread_source` "tui_side_chat", forked from
 * the root (probed 2026-11-20, e2e/probes/codex-side.e2e.ts). Up to 0.170.0 it was ephemeral by
 * default, with neither (the kept thread is behind the `tui_workspace` feature there, off by default: `app/side.rs`, v0.170.0 source). Undefined where the rollout's first record can't be read: Codex writes a new
 * root's only once it has records to keep, a kept side conversation's as it makes the thread.
 */
export const sideRollout = async (path: string): Promise<boolean | undefined> => {
  const meta = await metaOf(path)
  return meta && (meta.attached_thread === true || meta.thread_source === sideSource)
}

/**
 * Whether the rollout is a spawned agent's, whose first record says so: its `source` holds
 * `subagent`, its `thread_source` is that, and it names the thread that spawned it (probed
 * 2026-12-23, 0.180.0); any one tells. Undefined as for `sideRollout`.
 */
export const spawnedRollout = async (path: string): Promise<boolean | undefined> => {
  const meta = await metaOf(path)
  if (!meta) return undefined
  const { parent_thread_id: parent, thread_source: thread, source } = meta
  return (
    typeof parent === "string" ||
    thread === "subagent" ||
    (typeof source === "object" && source !== null && "subagent" in source)
  )
}

/**
 * A session its hooks name that is a kept side conversation: its `SessionStart` says `fork`, as
 * a `/fork` that the person goes on in does too, and names its rollout, which tells them apart.
 */
export const aside = async (event: SessionObserved): Promise<boolean> =>
  event.transcript !== undefined && (await sideRollout(event.transcript)) === true

/**
 * Whether the thread is kept beside the root, by its rollout: a side conversation or a spawned
 * agent. Undefined as for `sideRollout`.
 */
export const besideRollout = async (path: string): Promise<boolean | undefined> => {
  const side = await sideRollout(path)
  return side === false ? spawnedRollout(path) : side
}

/**
 * Whether a thread whose `SessionStart` says `startup` is a root the person started, as `/new`
 * does with its first prompt (seen 2026-12-23, 0.180.0): its rollout says it is none kept beside
 * the root. Looked for a few times, as the hook may come while Codex writes the first record.
 */
export const freshRoot = async ({ transcript }: SessionObserved): Promise<boolean> => {
  if (transcript === undefined) return false
  for (let look = 0; look < 5; look += 1) {
    // eslint-disable-next-line no-await-in-loop -- Each look waits for the one before.
    if (look > 0) await new Promise((resolve) => setTimeout(resolve, 100))
    // eslint-disable-next-line no-await-in-loop -- As above.
    const beside = await besideRollout(transcript)
    if (beside !== undefined) return !beside
  }
  return false
}
