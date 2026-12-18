import {
  itemIdOf,
  type Item,
  PlanUnwritableError,
  type Companions,
  type OpenInFileManager,
  type ItemContent,
  type PageTrouble,
  pageTroublesPerCall,
} from "@novadeck/core/items"
import { isLoopback } from "@novadeck/core/machines"
import type { CompanionWindowMeta, WorkspaceTarget } from "@novadeck/core/types"
import {
  companionLimits,
  folderMatchLimits,
  harnesses,
  lookLimits,
  newer,
  planUnwritable,
  type AgentName,
  type CompanionItem as RunnerItem,
  type CompanionWindow as RunnerWindow,
  type ItemContent as RunnerContent,
  type PageTrouble as RunnerTrouble,
} from "@novadeck/protocol"
import { hasCode, type Runner } from "@novadeck/runner-client"
import { readTolerantly } from "@novadeck/wire"

import { fitsRunner } from "../fits"

// The runner's companion items as the UI holds them: what agents show and the person
// attaches, each a pointer the runner keeps, and their content, which `content` reads
// from where they point whenever it changes. A plan in a file is written back through the
// runner; one in an agent's messages stays read-only.

// Agents by the names the person knows them by.
const displayNames = Object.fromEntries(harnesses.map(({ id, name }) => [id, name])) as Record<
  AgentName,
  string
>

// An item as the workspace holds it; its session is where the workspace keeps it.
// Agents by the short names a chat calls them by: "Codex", "Claude".
const shortNames = Object.fromEntries(
  harnesses.map(({ id, shortName }) => [id, shortName]),
) as Record<AgentName, string>

// An agent of a harness a newer runner integrates that this build doesn't know, by what it is.
const displayNameOf = (agent: AgentName | typeof newer): string =>
  agent === newer ? "An agent" : displayNames[agent]
const shortNameOf = (agent: AgentName | typeof newer): string =>
  agent === newer ? "The agent" : shortNames[agent]

export const itemOf = ({ sessionId: _session, plan, id, ...item }: RunnerItem): Item => ({
  ...item,
  id: itemIdOf(id),
  plan: plan && { agent: displayNameOf(plan.agent), role: plan.role, source: plan.source },
})

export const windowOf = ({
  id,
  home,
  itemId,
  title,
  titleSource,
}: RunnerWindow): CompanionWindowMeta => ({
  id,
  home,
  itemId: itemIdOf(itemId),
  name: title,
  titleSource,
})

// What an item holds, as the pane shows it. A page loads live where the app can load
// it; a plan says itself whether it can be written and whether its agent has the skill.
const contentOf = (
  content: RunnerContent,
  livePages: boolean,
  servedOn?: () => string,
): ItemContent => {
  if (content.state === "unavailable") return content
  const { stamp } = content
  const shown = content.content
  // Content of a kind a newer runner shows: said as such, never left loading.
  if (shown.kind === newer) return { state: "unavailable", reason: "newer", size: null }
  if (shown.kind === "image-parts")
    return { state: "ready", stamp, content: { ...shown, kind: "image" } }
  if (shown.kind === "page") {
    const { scroll, ...page } = shown
    // A page on another machine's own loopback is that machine's: it can't load here.
    const away = servedOn && isLoopback(page.url) ? servedOn() : undefined
    return {
      state: "ready",
      stamp,
      content: {
        ...page,
        ...(scroll !== undefined && { scroll }),
        live: livePages && away === undefined,
        ...(away !== undefined && { servedOn: away }),
      },
    }
  }
  if (shown.kind === "shells")
    return { state: "ready", stamp, content: { ...shown, agent: shortNameOf(shown.agent) } }
  if (shown.kind === "plan") {
    const { changedAt: _changed, ...plan } = shown
    return { state: "ready", stamp, content: plan }
  }
  return { state: "ready", stamp, content: shown }
}

// A part's base64 as the bytes it stands for: by the browser's own decoder where it has one,
// else a plain loop, as a callback per byte would cost a big video seconds of the page's time.
const decode = (text: string): Uint8Array<ArrayBuffer> => {
  const native = (Uint8Array as { fromBase64?: (text: string) => Uint8Array<ArrayBuffer> })
    .fromBase64
  if (native) return native(text)
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes
}

// What the runner holds no more.
const gone: ItemContent = { state: "unavailable", reason: "gone", size: null }

// Cut to `max` UTF-16 units, as the schema counts them, never in a surrogate pair.
export const clip = (text: string, max: number): string => {
  if (text.length <= max) return text
  const last = text.charCodeAt(max - 1)
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max)
}

// A trouble as the runner takes it: strings within the schema's lengths, numbers whole and
// in range, as a page that logs anything may send.
export const troubleOf = (trouble: PageTrouble): RunnerTrouble => {
  if (trouble.kind === "error")
    return {
      kind: "error",
      text: clip(trouble.text, lookLimits.text),
      source: clip(trouble.source, lookLimits.source),
      line: Number.isFinite(trouble.line) ? Math.max(0, Math.trunc(trouble.line)) : 0,
    }
  if (trouble.kind === "request")
    return {
      kind: "request",
      url: clip(trouble.url, lookLimits.request),
      status: Math.min(999, Math.max(0, Math.trunc(trouble.status) || 0)),
      what: clip(trouble.what, lookLimits.what),
    }
  return { kind: "load", text: clip(trouble.text, lookLimits.load) }
}

export const createRunnerCompanions = (
  runner: Pick<
    Runner["companions"],
    | "content"
    | "changeFile"
    | "changeRange"
    | "changeRead"
    | "openInProject"
    | "save"
    | "pageTrouble"
    | "part"
    | "attach"
    | "folders"
    | "wroteTo"
    | "repoint"
  >,
  {
    openInFileManager,
    livePages = false,
    servedOn,
    picture,
    phone,
    zoom,
    inOrder = (_target, operation) => operation(),
  }: {
    readonly openInFileManager?: OpenInFileManager | undefined
    readonly livePages?: boolean
    // The word of the machine the runner is on, where that isn't this computer (`contentOf`).
    readonly servedOn?: () => string
    readonly picture?: Companions["picture"]
    readonly phone?: Companions["phone"]
    readonly zoom?: Companions["zoom"]
    // Runs a call behind the person's earlier changes to the session's items; direct by
    // default.
    readonly inOrder?: <T>(target: WorkspaceTarget, operation: () => Promise<T>) => Promise<T>
  } = {},
): Companions => ({
  // Every slice has this lookup so the composite routes it by project, even in a mixed workspace.
  fileManager: () => (servedOn ? undefined : openInFileManager),
  ...(livePages && picture ? { picture } : {}),
  ...(livePages && phone ? { phone } : {}),
  ...(livePages && zoom ? { zoom } : {}),
  follow: (_target, itemId, { reveal, within }, on) => {
    let stream: ReturnType<typeof runner.content> | undefined
    let stopped = false
    try {
      stream = runner.content(itemId, {
        ...(reveal !== undefined && { reveal }),
        ...(within !== undefined && within !== "" && { within }),
      })
    } catch {
      return () => {}
    }
    void (async () => {
      try {
        for await (const content of stream)
          if (!stopped) on(contentOf(content, livePages, servedOn))
        // The stream ends on its own once the runner has the item no longer, as when it
        // was never there: it's gone.
        if (!stopped) on(gone)
      } catch (error) {
        // Anything else ends with the link.
        if (!stopped && hasCode(error, "NOT_FOUND")) on(gone)
      }
    })()
    return () => {
      stopped = true
      void stream?.return?.()
    }
  },
  changeFile: (_target, itemId, path, layers) => runner.changeFile({ itemId, path, layers }),
  changeRange: (_target, itemId, layers) => runner.changeRange({ itemId, layers }),
  changeRead: (_target, itemId, path) => runner.changeRead({ itemId, path }),
  part: async (_target, itemId, { stamp, offset, reveal, file, path }) => {
    const part = await runner.part({
      itemId,
      stamp,
      offset,
      ...(reveal && { reveal }),
      ...(file !== undefined && { file }),
      ...(path !== undefined && { path }),
    })
    return part.state === "part" ? { state: "part", bytes: decode(part.data) } : part
  },
  save: async (_target, itemId, text, basedOn) => {
    // One the runner can't take in one message is never sent: past a WebSocket's limit, the
    // socket would close the whole link.
    if (!fitsRunner(text, companionLimits.plan)) throw new PlanUnwritableError("too-large")
    const result = await runner.save({ itemId, text, basedOn }).catch((error: unknown) => {
      // A plan that can't be written says why; any other failure may pass.
      const why = hasCode(error, "PLAN_UNWRITABLE") && readTolerantly(planUnwritable, error.data)
      throw why ? new PlanUnwritableError(why.reason) : error
    })
    if (result.saved) return result
    const { stamp, ...plan } = result.current
    // Only a plan in a file is saved; one cut short is read-only.
    return {
      saved: false,
      current: { stamp, plan: { kind: "plan", ...plan, writable: !plan.truncated } },
    }
  },
  trouble: (_target, itemId, shown, troubles) => {
    if (troubles.length === 0) return
    // Best effort: the agent just doesn't hear of it if this fails.
    void Promise.resolve()
      .then(() =>
        runner.pageTrouble({
          itemId,
          shown,
          troubles: troubles.slice(0, pageTroublesPerCall).map(troubleOf),
        }),
      )
      .catch(() => {})
  },
  attach: async (_target, terminalId, path) => itemOf(await runner.attach({ terminalId, path })),
  folders: async (_target, terminalId, path) =>
    (await runner.folders({ terminalId, path })).map((match) => ({
      ...match,
      more: match.count >= folderMatchLimits.counted,
    })),
  wroteTo: async (_target, terminalId) =>
    (await runner.wroteTo({ terminalId })).map(({ agent, ...folder }) => ({
      ...folder,
      harness: displayNameOf(agent),
    })),
  repoint: async (target, itemId, path) =>
    itemOf(await inOrder(target, () => runner.repoint({ itemId, path }))),
  openInProject: async (target, path, windowId) => {
    const { item, window } = await inOrder(target, () =>
      runner.openInProject({ sessionId: target.workspaceSessionId, path, windowId }),
    )
    return { item: itemOf(item), window: windowOf(window) }
  },
})
