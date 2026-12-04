// One tick of the harness release watch (worker.ts runs it every 15 minutes): read each
// harness's newest release, and for each one newer than the release last seen, dispatch
// Harness Release (.github/workflows/harness-release.yml), which runs that harness's E2E on
// it and opens an issue or a pin bump. What was seen is kept in KV, one record of every
// harness; a harness is marked seen only once its dispatch went through, so a failed one
// is tried again on the next tick.

import { compareVersions, ids, latestOf, sources, type HarnessId } from "./sources.ts"

/** The newest release seen of each harness, by id. */
export type Seen = { readonly [id in HarnessId]?: string }

/** What a tick does with what it read: the releases to dispatch, and what is seen after. */
export type Diff = {
  readonly dispatch: readonly { readonly harness: HarnessId; readonly version: string }[]
  readonly seen: Seen
}

/**
 * The releases to dispatch, from what was seen and what each harness's source names now
 * (a harness whose source couldn't be read is missing from `latest`, and keeps what was
 * seen). A harness seen for the first time is recorded, not dispatched: the watch's first
 * tick, or a harness new to it, would otherwise run every harness's E2E at once on the
 * shared macOS runners. A release older than the one seen, as when a release is pulled and
 * `latest` moves back, is recorded too, so the next one after it is new again.
 */
export const diff = (seen: Seen, latest: Seen): Diff => {
  const dispatch: { harness: HarnessId; version: string }[] = []
  const next: { [id in HarnessId]?: string } = { ...seen }
  for (const harness of ids) {
    const version = latest[harness]
    if (version === undefined) continue
    const before = seen[harness]
    if (before !== undefined && compareVersions(version, before) > 0)
      dispatch.push({ harness, version })
    next[harness] = version
  }
  return { dispatch, seen: next }
}

/** The record the Worker keeps, as KV holds it. */
export const seenKey = "seen"

/** The part of a KV namespace a tick uses. */
export type Store = {
  readonly get: (key: string) => Promise<string | null>
  readonly put: (key: string, value: string) => Promise<void>
}

/** What a tick reaches: KV, GitHub's token and where to dispatch. */
export type Env = {
  readonly SEEN: Store
  /** The watch's fine-grained token on the repository alone (HARNESS_WATCH_TOKEN). */
  readonly GITHUB_TOKEN: string
  /** `owner/name`, as `novadeck-org/novadeck`. */
  readonly REPOSITORY: string
  /** The workflow file dispatched, as `harness-release.yml`. */
  readonly WORKFLOW: string
}

export type Deps = {
  readonly fetch: typeof globalThis.fetch
  readonly log: (line: string) => void
}

/** Reads the seen record, or an empty one where there is none or it can't be read. */
const readSeen = async (store: Store, log: Deps["log"]): Promise<Seen> => {
  const text = await store.get(seenKey)
  if (text === null) return {}
  try {
    const parsed = JSON.parse(text) as unknown
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error()
    return Object.fromEntries(
      Object.entries(parsed).filter(
        ([id, version]) => (ids as readonly string[]).includes(id) && typeof version === "string",
      ),
    ) as Seen
  } catch {
    log(`The seen record was unreadable, so every harness is seen anew: ${text}`)
    return {}
  }
}

/** Dispatches Harness Release for one release; throws when GitHub refuses it. */
export const dispatch = async (
  env: Env,
  fetch: Deps["fetch"],
  harness: HarnessId,
  version: string,
): Promise<void> => {
  const url = `https://api.github.com/repos/${env.REPOSITORY}/actions/workflows/${env.WORKFLOW}/dispatches`
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      "Content-Type": "application/json",
      // GitHub refuses a request without one.
      "User-Agent": "novadeck-harness-watch",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: JSON.stringify({ ref: "main", inputs: { harness, version } }),
  })
  if (!response.ok)
    throw new Error(
      `GitHub refused to dispatch ${env.WORKFLOW} for ${harness} ${version}: ${response.status} ${await response.text()}`,
    )
}

/**
 * One tick. A source that can't be read is logged and skipped; a dispatch GitHub refuses
 * leaves its harness unseen and fails the tick, after the others are done, so the cron's
 * run shows as failed in the Worker's events (an expired token does this every tick).
 */
export const tick = async (env: Env, deps: Deps): Promise<void> => {
  const seen = await readSeen(env.SEEN, deps.log)
  const latest: { [id in HarnessId]?: string } = {}
  await Promise.all(
    ids.map(async (harness) => {
      try {
        latest[harness] = await latestOf(sources[harness], deps.fetch)
      } catch (error) {
        deps.log(`${harness}: not read, ${error instanceof Error ? error.message : String(error)}`)
      }
    }),
  )
  const planned = diff(seen, latest)
  const kept: { [id in HarnessId]?: string } = { ...planned.seen }
  const refused: string[] = []
  for (const { harness, version } of planned.dispatch) {
    try {
      // eslint-disable-next-line no-await-in-loop -- One at a time, in the table's order.
      await dispatch(env, deps.fetch, harness, version)
      deps.log(`${harness} ${version}: new since ${seen[harness]}, dispatched`)
    } catch (error) {
      refused.push(error instanceof Error ? error.message : String(error))
      // Only a harness seen before is dispatched, so it has a release to go back to.
      kept[harness] = seen[harness]!
    }
  }
  if (JSON.stringify(kept) !== JSON.stringify(seen))
    await env.SEEN.put(seenKey, JSON.stringify(kept))
  if (planned.dispatch.length === 0) deps.log(`Nothing new: ${JSON.stringify(kept)}`)
  if (refused.length > 0) throw new Error(refused.join("\n"))
}
