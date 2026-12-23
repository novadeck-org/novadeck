import { randomUUID } from "node:crypto"
import { realpath } from "node:fs/promises"
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

import type { PlanSource } from "@novadeck/harness-core/events"
import {
  isHtmlPath,
  isMarkdownPath,
  companionLimits,
  onThisMachine,
  pageKey,
  modelLimits,
  pageLimits,
  pdfLimits,
  titleFrom,
  videoLimits,
} from "@novadeck/protocol"
import type {
  AgentName,
  ChangeFileDiff,
  ChangeRange,
  CompanionChange,
  CompanionItem,
  CompanionWindow,
  ItemContent,
  PageLook,
  PageLookAnswer,
  PageTrouble,
  FilePart,
  FolderMatch,
  WroteFolder,
} from "@novadeck/protocol"
import { bytesText } from "@novadeck/protocol/text"
import { KeyedChanges } from "@novadeck/wire/server"

import { waitAfter } from "../checkouts/git.js"
import { mainBranch } from "../checkouts/repository.js"
import { Snapshots } from "../checkouts/snapshots.js"
import { DomainError } from "../errors.js"
import { harnesses } from "../harnesses/registry.js"
import { logs } from "../log.js"
import { agentLabel } from "../messaging/messages.js"
import type { ClientWindows } from "../terminals/client-windows.js"
import { mention } from "../terminals/handles.js"
import { tail } from "../text.js"
import { displayed, repositoryOf, samePlace, worktreeBranch } from "./changes.js"
import {
  formatOf,
  hashOf,
  loadFile,
  discoverModel,
  filesStamps,
  type ModelLoad,
  loadPdf,
  loadPlan,
  loadPlayed,
  imageLimitOf,
  isJpegXr,
  pageAt,
  modelStamp,
  partsOf,
  planTitle,
  pageStamps,
  pointAt,
  probe,
  readPageFile,
  readMarkdownPicture,
  readPart,
  type PlanText,
  type Pointed,
} from "./content.js"
import { FolderWatch, loadFolder, placeOfFolder, readFolderPart } from "./folder.js"
import { findRepository, LayerReader, type ReadMarks } from "./layers.js"
import { PageLooks } from "./looks.js"
import { expandHome, matchFolders, wroteFolders } from "./path-field.js"
import type { Compare, ItemRecord, ItemRecords, WindowRecord } from "./records.js"
import { remoteCompare } from "./remote-compare.js"
import {
  failure,
  named,
  type CloseShownAnswer,
  type CloseShownRequest,
  type LookRequest,
  type ShowAnswer,
  type RequestFailure,
  type ShowRequest,
} from "./request.js"
import { folderSecrets, secrets } from "./secrets.js"
import { ShellTails, shellsDetail, type PlaceShells } from "./shell-output.js"

const log = logs.for("companions")

/** A terminal items are shown in or placed on: where it is, and how agents address it. */
export type TerminalPlace = {
  readonly terminalId: string
  readonly sessionId: string
  readonly handle: string
  /** Its shell's directory, which a relative path is read from. */
  readonly cwd: string
  /** The folder of its session's project, which names the files shown from it. */
  readonly project: string | undefined
  /** The transcript of the agent session it runs, where its hooks named one. */
  readonly transcript?: string | null
  /**
   * The folders its agent session wrote a file in outside the folder it works in, each with
   * when it last did, the latest first, and the harness that session is of; absent where
   * it wrote none (see `Work.wrote`).
   */
  readonly wrote?: readonly { readonly folder: string; readonly at: number }[]
  readonly agent?: AgentName
  /**
   * The background shells of the agent bound in it, with the agent's name; undefined where
   * none is bound. What a shells item shows, and what makes and updates it.
   */
  readonly shells?: PlaceShells | undefined
}

/** Whose plan a plan item mirrors: an agent session's root, or one of its subagents. */
type PlanSlot = {
  readonly agent: AgentName
  readonly agentSession: string
  readonly actor: string | null
}

type CompanionOptions = {
  readonly records: ItemRecords
  /** A terminal the runner keeps, running or saved; undefined once it is closed. */
  readonly terminal: (terminalId: string) => TerminalPlace | undefined
  /** The folders every harness keeps for itself, which its agents' writes there are not listed from. */
  readonly harnessBookkeeping?: () => Promise<readonly string[]>
  /** Which project each client shows, which a look goes by to reach the client that shows the page's project. */
  readonly clients?: ClientWindows
  /** The terminals the runner keeps in a session, as `terminal` tells them. */
  readonly terminals?: (sessionId: string) => readonly TerminalPlace[]
  /** The folder of a session's project, which the person's project window opens files from; undefined for an unknown session. */
  readonly project: (sessionId: string) => string | undefined
  /**
   * What the terminal a text plan came from has of it live, while it still runs that
   * plan's session: read before its transcript or rollout, never instead of it.
   */
  readonly livePlan?: (item: ItemRecord) => PlanText | undefined
  /**
   * The person's environment, as far as it is known, which says where tools keep their
   * logins (see `secret`); the runner's own when omitted.
   */
  readonly environment?: () => NodeJS.ProcessEnv
  /** How often `content` looks at what an item points at, in milliseconds. */
  readonly pollMs?: number
  /** How long a folder waits for a change its watch may not tell; see `folderPolls`. */
  readonly folderPolls?: { readonly safety: number; readonly unwatched: number }
  /** For tests: run between the steps of a folder's read, to change the folder there. */
  readonly folderSteps?: { readonly afterPlacing?: () => void; readonly afterReading?: () => void }
  /**
   * Remote refs: makes a repository's current for a caller that waits at most `ms` (the fetch
   * itself carries on), and tells when it was last fetched and why a fetch failed. Without it
   * compares measure against the remote refs as they are.
   */
  readonly origin?: {
    readonly fetchBriefly: (commonDir: string, ms: number) => Promise<void>
    readonly status: (commonDir: string) => { fetchedAt?: number; failed?: string }
  }
  /** How long showing a compare of remote refs waits for a fetch, in milliseconds (five seconds). */
  readonly fetchWaitMs?: number
  /** How often `content` reads a change again, in milliseconds: git runs each time. */
  readonly changesMs?: number
  /** How long an agent's look waits for the client's picture, in milliseconds. */
  readonly lookMs?: number
  /**
   * What takes checkouts' working trees as trees, shared with the Worktrees panel; one of the
   * items' own (closed with them) where omitted.
   */
  readonly snapshots?: Snapshots
  /** Where the files of a change the person read are kept (the Worktrees panel's memory). */
  readonly reads?: {
    readonly marks: ReadMarks
    readonly mark: (root: string, path: string, blob: string) => Promise<void>
  }
}

/** Who hears of the troubles pages had and of the items that go: the terminals. */
type TroubleSink = {
  /** A page an agent showed had `troubles` in the pane, in its latest show. */
  readonly troubled: (item: ItemRecord, troubles: readonly PageTrouble[]) => void
  /** An item is gone, or shown again: what was held of its earlier show goes. */
  readonly gone: (item: ItemRecord) => void
}

/**
 * How long a look waits for the client's picture. The desktop app takes looks one at a
 * time and queues the rest, and one look is at worst a pane attempt (2 s) then a fresh load
 * (about 8.3 s), about 10.5 s: 20 s fits a second look queued behind it.
 */
const defaultLookMs = 20_000

/** A client's answer to a look that has a picture. */
export type LookPicture = Exclude<PageLookAnswer, { readonly reason: string }>

/** What an item points at, and what it says of it, before it is kept. */
type Pointer = Pick<
  ItemRecord,
  | "pointerKey"
  | "kind"
  | "path"
  | "url"
  | "lines"
  | "plan"
  | "name"
  | "detail"
  | "secret"
  | "compare"
>

/**
 * A path's real path, as `realpath` gives it while it exists; for one that doesn't, the
 * real path of its deepest existing ancestor with the rest appended, so a path through
 * a symlinked folder keys the same whether or not its file remains.
 */
const realPath = async (path: string): Promise<string> => {
  const real = await realpath(path).catch(() => undefined)
  if (real !== undefined) return real
  const parent = dirname(path)
  if (parent === path) return path
  return join(await realPath(parent), basename(path))
}

/** Whether `path` lies inside `folder`; both resolved alike. */
const inside = (folder: string, path: string): boolean => {
  const route = relative(folder, path)
  return route !== "" && !isAbsolute(route) && route.split(sep)[0] !== ".."
}

// The kinds of an item that points at a file, which `repoint` can aim at another of its kind.
const fileKinds: ReadonlySet<ItemRecord["kind"]> = new Set([
  "image",
  "video",
  "audio",
  "pdf",
  "model",
  "file",
])

// How many failed reads in a row a change keeps its last good content through.
const changesFailures = 2

const unavailable = (reason: "missing" | "unreadable") =>
  ({ state: "unavailable", reason, size: null }) as const

/**
 * What keys the change of a repository on a bar: one item per repository, and one per compare
 * of two refs in it, which no ref can be confused with (none holds a line break).
 */
const changesKey = (root: string, compare?: Compare): string =>
  `changes:${process.platform === "win32" ? root.toLowerCase() : root}${
    compare ? `\n${compare.base}...${compare.head}` : ""
  }`

/**
 * The compare a changes request names, if it names one: its `head` against its `base`, which
 * default to HEAD and the repository's main branch; why not where it has no main to default to.
 */
const compareOf = async (
  root: string,
  given: { readonly base?: string | undefined; readonly head?: string | undefined },
): Promise<Compare | RequestFailure | undefined> => {
  if (given.base === undefined && given.head === undefined) return undefined
  const base = given.base ?? (await mainBranch(root))?.name
  if (base === undefined)
    return failure("This repository has no main branch to compare with: give base too.")
  return { base, head: given.head ?? "HEAD" }
}

/** What keys the shells item of a terminal: one on its bar, never a path or an address. */
const shellsKey = (terminalId: string): string => `shells:${terminalId}`

const planKey = (slot: Pick<PlanSlot, "agentSession" | "actor">): string =>
  `plan:${slot.agentSession}:${slot.actor ?? ""}`

/** An item as clients see it. */
const wireItem = (item: ItemRecord): CompanionItem => ({
  id: item.id,
  sessionId: item.sessionId,
  holder: item.windowId === null ? { terminalId: item.terminalId! } : { windowId: item.windowId },
  kind: item.kind,
  name: item.name,
  detail: item.detail,
  path: item.path,
  url: item.url,
  lines: item.lines && { ...item.lines },
  secret: item.secret,
  by: item.by,
  from: item.from && { ...item.from },
  version: item.version,
  openAsked: item.openAsked,
  shownAt: item.shownAt,
  plan: item.plan && {
    agent: item.plan.agent,
    role: item.plan.actor === null ? "root" : "subagent",
    source: item.plan.format,
  },
})

/**
 * A window's title: the person's, as a title may be now (one kept before the rule took in
 * more holds what it refuses), else its item's name as one.
 */
const windowTitle = (window: WindowRecord): Pick<CompanionWindow, "title" | "titleSource"> => {
  const person = window.personTitle === null ? undefined : titleFrom(window.personTitle)
  return person !== undefined
    ? { title: person, titleSource: { kind: "person" } }
    : { title: titleFrom(window.itemName) ?? "Window", titleSource: { kind: "default" } }
}

/** A window as clients see it. */
const wireWindow = (window: WindowRecord): CompanionWindow => ({
  id: window.id,
  sessionId: window.sessionId,
  home: window.home,
  itemId: window.itemId,
  ...windowTitle(window),
})

/** What a content reader compares to tell whether to yield again. */
// A model's files beside it are its content too: one of them written again is a change.
// A model's read, kept by item and by whether the person's yes went with it.
const modelKey = (id: string, reveal: boolean): string => `${id}|${reveal ? "revealed" : "held"}`

const keyOf = (content: ItemContent): string =>
  content.state === "ready"
    ? `ready:${content.stamp}${content.content.kind === "model" ? `|${content.content.files.map((file) => file.stamp).join(",")}` : ""}`
    : `${content.reason}:${content.size}`

/** How recent a plan's own timestamp must be for it to count as written live. */
const LIVE_PLAN_MS = 60_000

// A folder is read at most about four times a second, and where nothing tells it changed, every
// few seconds.
const folderGapMs = 250
// How long a folder waits for a change its watch may not tell (a share, a link retargeted, a file
// written in a folder inside it), and while the watch isn't working at all.
export const folderPolls = { safety: 20_000, unwatched: 3_000 } as const

/**
 * What agents show and the person attaches beside terminals, kept as pointers: each item
 * is held by one terminal's bar or one window, survives restarts, and goes when it is
 * closed, with its holder, or with its session. An agent's show lands on its own bar,
 * updating what it showed there before, or wherever the person moved that since; plans
 * mirror each agent session's latest plans on the bar of the terminal they run in, or
 * where the person moved them. A session's project window is the person's own: the file
 * they open there, one at a time, never an agent's. Content is read from disk as it loads.
 */
export class CompanionItems {
  private readonly records: ItemRecords
  private readonly pollMs: number
  private readonly folderPolls: NonNullable<CompanionOptions["folderPolls"]>
  private readonly changesMs: number
  /** What changes items read their layers and files' diffs with. */
  private readonly layers: LayerReader
  /** The snapshots the items made for themselves, where none were given. */
  private readonly ownSnapshots: Snapshots | undefined
  /** Each `watch` stream and the owner whose release ends it. */
  private readonly watchers = new Map<KeyedChanges<string, CompanionChange>, string>()
  /** Each item's `content` readers, which end once it is deleted. */
  private readonly readers = new Map<string, Set<AbortController>>()
  /**
   * The agent session each terminal bound last, in this runner's lifetime: a plan of
   * another one, observed while it bound, is not mirrored on its bar.
   */
  private readonly bound = new Map<string, string>()
  /** Plans the person closed, by session and key: their next version comes back quietly. */
  private readonly dismissed = new Set<string>()
  /** The shells each terminal's item has counted, so one started since is told from news of the others. */
  private readonly shellIds = new Map<string, ReadonlySet<string>>()
  /** The names a folder item's top held when it was last read, so what came since is told. */
  private readonly folderNames = new Map<string, ReadonlySet<string>>()
  /**
   * The latest read of each folder item's top that began, by a number: followers of one folder
   * read it alike and may finish out of order, and only the newest read tells what came.
   */
  private readonly folderReads = new Map<string, number>()
  /** The ends of shells' output files, read for their items. */
  private readonly tails = new ShellTails(() => secrets(this.environment()))
  /**
   * What each item's latest show carries out, with that show's version: the element a page
   * brings into view, or the second a video starts at. Only that show carries it out, so it
   * stays here rather than with the item, and goes with the next show or the item.
   */
  private readonly cues = new Map<
    string,
    { readonly version: number; readonly scroll?: string; readonly at?: number }
  >()
  /**
   * The files each model item's content lists, with the model's stamp then, so a part by name
   * is read from what was listed; only for a model that isn't held, as a revealed one isn't kept.
   */
  private readonly modelFiles = new Map<string, ModelLoad>()
  /**
   * The files each web page item's pane has read from beside the page, by their real paths, as
   * the client found them in the page, and the pictures a Markdown document's pane asked for, by
   * where they lead, there or not yet: their stamps join the file's own, so one written again, or
   * at last, is a change of the item. Held for the file it was read for, and few.
   */
  private readonly pageFiles = new Map<string, { page: string; paths: Set<string> }>()
  /** Agents' looks at pages, on their way to the client. */
  private readonly looks = new PageLooks(() => this.options.clients)
  private readonly lookMs: number
  /** Plan observations, one after another, so two never add the same slot twice. */
  private observing: Promise<void> = Promise.resolve()
  private sink: TroubleSink | undefined
  private stopping = false

  constructor(private readonly options: CompanionOptions) {
    this.records = options.records
    this.pollMs = options.pollMs ?? 500
    this.folderPolls = options.folderPolls ?? folderPolls
    this.changesMs = options.changesMs ?? 2000
    this.lookMs = options.lookMs ?? defaultLookMs
    this.ownSnapshots = options.snapshots
      ? undefined
      : // Shared with no one, so a snapshot serves no one else: each read takes its own.
        new Snapshots({ held: () => secrets(this.environment()), freshMs: 0 })
    this.layers = new LayerReader(
      (options.snapshots ?? this.ownSnapshots)!,
      () => this.environment(),
      { ...(options.reads && { marks: options.reads.marks }) },
    )
    this.dropStaleShells()
    // Existing JPEG XR items were generic files before the decoder was available.
    for (const item of this.records.items())
      if (item.kind === "file" && item.path !== null && isJpegXr(item.path))
        this.records.saveItem({ ...item, kind: "image" })
  }

  /** The environment files are judged by (see `CompanionOptions.environment`). */
  environment(): NodeJS.ProcessEnv | undefined {
    return this.options.environment?.()
  }

  /**
   * Shows what an agent asked to, on its own terminal's bar: a file any path reaches, as
   * a viewer would, or an http(s) page. Showing the same again updates it, with a later
   * version, where it is: on the bar, or in the window or on the other bar the person
   * moved it to. It opens when the agent says the person asked, unless it may hold secrets.
   */
  async show(place: TerminalPlace, request: ShowRequest): Promise<ShowAnswer> {
    return this.showing(place, request, false)
  }

  /**
   * Shows the changes of the repository whose top is `root` on a terminal's bar for Novadeck
   * itself (a worktree's, for its owner), unopened, as its agent's own show would: undefined, and
   * nothing changed, where the agent already showed them, so an `open` it asked for meanwhile stands.
   */
  showChangesUnlessShown(place: TerminalPlace, root: string): Promise<ShowAnswer | undefined> {
    return this.showing(place, { changes: { path: root } }, true)
  }

  /**
   * Closes every changes item of the repository whose top is `root`, wherever it is held, its
   * compares too: its worktree is gone, so there is nothing left for them to show.
   */
  closeChangesAt(root: string): void {
    const key = changesKey(root)
    for (const item of this.records.items())
      if (
        item.kind === "changes" &&
        (item.pointerKey === key || item.pointerKey.startsWith(`${key}\n`))
      )
        this.delete(item.id)
  }

  /**
   * Closes the changes of the repository whose top is `root` that a terminal's bar holds as its
   * own agent's show (not one the person attached or moved there): the worktree went to
   * another terminal, whose bar shows it now.
   */
  closeChangesOn(terminalId: string, root: string): void {
    const key = changesKey(root)
    for (const item of this.records.barItems(terminalId))
      if (item.pointerKey === key && item.by === "agent" && item.from?.terminalId === terminalId)
        this.delete(item.id)
  }

  private showing(
    place: TerminalPlace,
    request: ShowRequest,
    unlessShown: false,
  ): Promise<ShowAnswer>
  private showing(
    place: TerminalPlace,
    request: ShowRequest,
    unlessShown: boolean,
  ): Promise<ShowAnswer | undefined>
  private async showing(
    place: TerminalPlace,
    request: ShowRequest,
    unlessShown: boolean,
  ): Promise<ShowAnswer | undefined> {
    if (this.stopping) return failure("Novadeck is closing.")
    const pointed = await this.pointer(place, request)
    if (!pointed.ok) return pointed
    const { pointer, tooLarge } = pointed
    // Looked at last, after the reads, so a show the agent made meanwhile is seen.
    if (unlessShown && this.shown(place, pointer.pointerKey)) return undefined
    const openAsked = request.open === true && !pointer.secret
    let kept: ReturnType<CompanionItems["keep"]>
    try {
      kept = this.keep(place, pointer, { by: "agent", openAsked })
    } catch (error) {
      // Its terminal went while the file was looked at; anything else is worth a word.
      if (!(error instanceof DomainError && error.code === "TERMINAL_NOT_FOUND"))
        log.error("companions.keep-failed", "Novadeck could not keep an item beside its terminal", {
          err: error,
        })
      kept = undefined
    }
    if (!kept) return failure("Novadeck couldn't show it.")
    const scroll = "page" in request ? request.page.scroll : undefined
    const at = "file" in request ? request.file.at : undefined
    if (scroll === undefined && at === undefined) this.cues.delete(kept.item.id)
    else
      this.cues.set(kept.item.id, {
        version: kept.item.version,
        ...(scroll !== undefined && { scroll }),
        ...(at !== undefined && { at }),
      })
    const moved = kept.item.terminalId !== place.terminalId
    return {
      ok: true,
      id: kept.item.id,
      kind: kept.item.kind,
      name: kept.item.name,
      // A window isn't brought forward; another bar opens it there.
      opened: openAsked && kept.item.windowId === null,
      again: kept.again,
      ...(moved && { moved: this.whereMoved(kept.item) }),
      ...(pointer.secret && { secret: true }),
      ...(tooLarge && { tooLarge: true }),
    }
  }

  /**
   * Closes what an agent showed on its own terminal's bar, named by the file or page it
   * gave `show`; the item leaves the bar and the pane. Only the agent's own items close
   * this way: one the person attached, another terminal placed there, or the person moved
   * away from it stays, and the answer says so.
   */
  async closeShown(place: TerminalPlace, request: CloseShownRequest): Promise<CloseShownAnswer> {
    if (this.stopping) return failure("Novadeck is closing.")
    const keyed = await this.keyOf(place, request)
    if (!keyed.ok) return keyed
    const item = this.records
      .barItems(place.terminalId)
      .find((each) => each.pointerKey === keyed.key)
    const moved = item ?? this.shown(place, keyed.key)
    if (moved && !item)
      return failure(
        `${JSON.stringify(moved.name)} was moved by the user ${this.whereMoved(moved)}, so it ` +
          "isn't yours to close; tell the user if it should go.",
      )
    if (!item)
      return failure(
        `Nothing is showing beside your terminal at ${named(keyed.given)}; showing lists what is.`,
      )
    if (item.by !== "agent" || item.from?.terminalId !== place.terminalId)
      return failure(
        JSON.stringify(item.name) +
          (item.by === "person" || !item.from
            ? " was attached by the user"
            : ` was placed beside you from ${mention(item.from.handle)}`) +
          ", so it isn't yours to close; tell the user if it should go.",
      )
    try {
      this.close(item.id)
    } catch {
      return failure("Novadeck couldn't close it.")
    }
    return { ok: true, name: item.name, kind: item.kind }
  }

  /**
   * Attaches a file the person picked to a terminal's bar, as an agent's show would, by
   * a path from the terminal's directory. They asked to see it, so it asks to open, a
   * file that may hold secrets too, which opens onto its gate. TERMINAL_NOT_FOUND for a
   * terminal not kept, INVALID_FILE, saying why, for a path that is no file.
   */
  async attach(input: {
    readonly terminalId: string
    readonly path: string
    readonly lines?: { readonly from: number; readonly to: number } | undefined
    readonly title?: string | undefined
  }): Promise<CompanionItem> {
    if (this.stopping) throw new DomainError("CLOSING")
    const place = this.place(input.terminalId)
    const pointed = await this.pointer(place, {
      file: { path: expandHome(input.path), ...(input.lines && { lines: input.lines }) },
      ...(input.title !== undefined && { title: input.title }),
    })
    if (!pointed.ok) throw new DomainError("INVALID_FILE", pointed.reason)
    const kept = this.keep(this.place(input.terminalId), pointed.pointer, {
      by: "person",
      openAsked: true,
    })
    if (!kept) throw new DomainError("TERMINAL_NOT_FOUND")
    return wireItem(kept.item)
  }

  /**
   * The folders a path typed for a terminal's folder tab may be (see `companions.folders`);
   * TERMINAL_NOT_FOUND for a terminal not kept.
   */
  async folders(input: {
    readonly terminalId: string
    readonly path: string
  }): Promise<FolderMatch[]> {
    const place = this.place(input.terminalId)
    const shown = new Set(
      this.records
        .items(place.sessionId)
        .flatMap((item) => (item.kind === "folder" && item.path !== null ? [item.path] : [])),
    )
    return matchFolders(input.path, place.cwd, folderSecrets(this.environment()), shown)
  }

  /**
   * The folders outside the project that the agents of a terminal's session wrote in (see
   * `companions.wroteTo`); TERMINAL_NOT_FOUND for a terminal not kept.
   */
  async wroteTo(input: { readonly terminalId: string }): Promise<WroteFolder[]> {
    const place = this.place(input.terminalId)
    const wrote = (this.options.terminals?.(place.sessionId) ?? []).flatMap(
      ({ wrote: folders = [], agent, handle, cwd, transcript }) => {
        if (agent === undefined) return []
        // The folders its session's own home keeps, which a home moved for it alone names.
        const own = transcript ? (harnesses[agent].bookkeepingOf?.(transcript) ?? []) : []
        return folders.map((each) => ({ ...each, handle, agent, cwd, own }))
      },
    )
    return wroteFolders(
      wrote,
      place.project,
      folderSecrets(this.environment()),
      (await this.options.harnessBookkeeping?.()) ?? [],
    )
  }

  /**
   * Points a file's item at another file of its own kind, as the person steps through a
   * folder's files: the same item, holder and id, with a later version, theirs now, and
   * asked open. The pointer is built as `attach` builds it, so a file that may hold secrets
   * opens onto its gate. What the item's bar held under the new pointer is replaced. A path
   * is absolute, or from the folder of the file the item points at now. NOT_FOUND for an
   * unknown item, CONFLICT for a project window's item, INVALID_FILE, saying why, for an
   * item that is no file, or a path that is no file or is one of another kind.
   */
  async repoint(input: { readonly itemId: string; readonly path: string }): Promise<CompanionItem> {
    if (this.stopping) throw new DomainError("CLOSING")
    const before = this.item(input.itemId)
    this.keepInProject(before)
    if (!fileKinds.has(before.kind) || before.path === null)
      throw new DomainError("INVALID_FILE", "Only a file's item can be pointed at another file.")
    const pointed = await pointAt(input.path, dirname(before.path), this.environment())
    if (!pointed.ok) throw new DomainError("INVALID_FILE", pointed.reason)
    if (pointed.kind !== before.kind)
      throw new DomainError(
        "INVALID_FILE",
        pointed.kind === "folder"
          ? "A folder can't stand in for a file."
          : `That file's kind is ${JSON.stringify(pointed.kind)}, not ${JSON.stringify(before.kind)}.`,
      )
    // Read while the file was looked at: the item may have been closed or moved on meanwhile.
    if (this.stopping) throw new DomainError("CLOSING")
    const current = this.item(input.itemId)
    this.keepInProject(current)
    const pointer = this.filePointer(
      pointed,
      input.path,
      dirname(before.path),
      this.options.project(current.sessionId),
    )
    const same =
      current.terminalId === null
        ? undefined
        : this.records
            .barItems(current.terminalId)
            .find((item) => item.pointerKey === pointer.pointerKey && item.id !== current.id)
    // The bar holds one item to a pointer, so the one already there gives way to this.
    const replaced = same && this.records.removeItem(same.id)
    if (replaced) this.removed(replaced.item, replaced.window)
    const item: ItemRecord = {
      ...current,
      ...pointer,
      by: "person",
      version: current.version + 1,
      openAsked: true,
      shownAt: Date.now(),
      observedAt: null,
    }
    this.save(item)
    this.sink?.gone(current)
    return wireItem(item)
  }

  /**
   * What a terminal's bar holds, as its agent reads it through `showing`: each item with
   * where it points, and who put it there; then what the agent showed that the person
   * moved into a window or onto another bar, which its show still updates.
   */
  listing(terminalId: string): string {
    const items = this.visible(terminalId)
    if (items.length === 0) return "Nothing is showing beside your terminal in Novadeck."
    const lines = items.map((item) => {
      const own = item.from?.terminalId === terminalId
      const range = item.lines ? ` lines ${item.lines.from}–${item.lines.to}` : ""
      if (item.kind === "shells")
        return `- shells ${JSON.stringify(item.name)}: ${item.detail} (${
          own ? "your" : item.from ? `${mention(item.from.handle)}'s` : "its agent's"
        } background shells, as Novadeck lists them)`
      // A repository's folder is named by the repository: shown without invisible characters.
      const compared = item.compare
        ? `, compare: ${displayed(item.compare.head)} against ${displayed(item.compare.base)}`
        : ""
      const where =
        item.kind === "changes"
          ? `${displayed(item.path ?? "")}${compared}`
          : (item.url ?? item.path ?? "")
      const placed =
        item.terminalId !== terminalId
          ? `moved by the user ${this.whereMoved(item)}`
          : own
            ? undefined
            : item.from && `placed here from ${mention(item.from.handle)}`
      const whose =
        item.kind === "plan"
          ? own
            ? "your plan"
            : "its agent's plan"
          : item.by === "agent"
            ? own
              ? "shown by you"
              : "shown by its agent"
            : "attached by the user"
      const notes = [placed, whose].filter(Boolean).join(", ")
      const held = item.secret ? "; may hold secrets" : ""
      const title = item.kind === "changes" ? displayed(item.name) : item.name
      const name = `${item.kind} ${JSON.stringify(title)}${range}`
      // A plan it presents as text is in its own conversation.
      if (own && item.plan?.format === "text") return `- ${name} (in your conversation)`
      return `- ${name}: ${where} (${notes}${held})`
    })
    return [`Showing beside your terminal in Novadeck (${items.length}):`, ...lines].join("\n")
  }

  /**
   * What a terminal's agent sees of its bar: the items on it, then what it showed that the
   * person moved into a window or onto another bar.
   */
  private visible(terminalId: string): readonly ItemRecord[] {
    const bar = this.records.barItems(terminalId)
    const sessionId = this.options.terminal(terminalId)?.sessionId
    const moved = (sessionId === undefined ? [] : this.records.items(sessionId)).filter(
      (item) =>
        item.kind !== "plan" &&
        item.by === "agent" &&
        item.from?.terminalId === terminalId &&
        item.terminalId !== terminalId,
    )
    return [...bar, ...moved]
  }

  /** The clients' looks at pages, for the client that shows them to picture. */
  followLooks(owner: string, signal?: AbortSignal): AsyncGenerator<PageLook> {
    if (this.stopping) throw new DomainError("CLOSING")
    return this.looks.follow(owner, signal)
  }

  /** The client's answer to a look; NOT_FOUND once nothing waits for it. */
  answerLook(answer: PageLookAnswer, owner: string): void {
    this.looks.answer(answer, owner)
  }

  /**
   * Looks at a page of a terminal's bar for its agent, as `showing` lists it: a page on the
   * bar, whoever placed it, or one the agent showed that the person moved away, named by
   * its address, or the only page there. Only a page served from this machine is looked
   * at, as only such a page's troubles are told. The client pictures it within `lookMs`.
   */
  async look(
    place: TerminalPlace,
    request: LookRequest,
  ): Promise<
    { readonly ok: true; readonly item: ItemRecord; readonly answer: LookPicture } | RequestFailure
  > {
    if (this.stopping) return failure("Novadeck is closing.")
    const pages = this.visible(place.terminalId).filter((item) => item.kind === "page")
    const listed = pages.map((item) => `${JSON.stringify(item.name)} (${item.url ?? ""})`)
    let item: ItemRecord | undefined
    if (request.page) {
      const page = pageAt(request.page.url)
      if (!page.ok) return page
      const key = pageKey(page.url.href)
      item = pages.find((each) => each.pointerKey === key)
      if (!item)
        return failure(
          `No page is showing beside your terminal at ${named(page.url.href)}` +
            (listed.length > 0
              ? `; pages there: ${listed.join(", ")}.`
              : "; showing lists what is."),
        )
    } else if (pages.length === 1) {
      item = pages[0]
    } else {
      return failure(
        pages.length === 0
          ? "No page is showing beside your terminal; look takes a page you showed."
          : `Several pages are showing beside your terminal; give page.url: ${listed.join(", ")}.`,
      )
    }
    if (item?.url == null || !onThisMachine(item.url))
      return failure(
        `${JSON.stringify(item?.name ?? "")} isn't served from this machine, and look only ` +
          "pictures pages you serve here, such as a dev server.",
      )
    const looked = await this.looks.ask(
      { itemId: item.id, shown: item.version, url: item.url },
      this.lookMs,
      place.sessionId,
    )
    switch (looked.type) {
      case "nobody":
        return failure("Novadeck isn't open to picture the page.")
      case "gone":
        return failure("Novadeck's window went away before it pictured the page.")
      case "late":
        return failure("Novadeck didn't picture the page in time; try again.")
      case "answered":
        if ("reason" in looked.answer) return failure(looked.answer.reason)
        return { ok: true, item, answer: looked.answer }
    }
  }

  /** Who is told of page troubles and of items that go; the terminals, once they exist. */
  listen(sink: TroubleSink): void {
    this.sink = sink
  }

  /**
   * The pane saw `troubles` on a page while it showed `shown`. Only a page an agent
   * showed, in its latest show, served from this machine is heard, by the terminal the
   * agent showed it from; anything else is let be.
   */
  pageTrouble(input: { itemId: string; shown: number; troubles: readonly PageTrouble[] }): void {
    if (this.stopping) return
    const item = this.records.item(input.itemId)
    if (item?.kind !== "page" || item.by !== "agent" || item.version !== input.shown) return
    if (item.url === null || !onThisMachine(item.url)) return
    this.sink?.troubled(item, input.troubles)
  }

  /**
   * Opens a file the person picked in its session's project window, by a path absolute or
   * from the project's folder. The window's item, if it has one, is pointed at it and
   * named by it (same id, a later version); otherwise the window is made under `windowId`
   * with a new item. No terminal's agent showed it, and none can replace it. NOT_FOUND for
   * an unknown session, CONFLICT for a taken window id, INVALID_FILE, saying why, for a
   * path that is no file.
   */
  async openInProject(input: {
    readonly sessionId: string
    readonly path: string
    readonly windowId: string
  }): Promise<{ item: CompanionItem; window: CompanionWindow }> {
    if (this.stopping) throw new DomainError("CLOSING")
    const folder = this.options.project(input.sessionId)
    if (folder === undefined) throw new DomainError("NOT_FOUND", "Session not found")
    // As `attach` reads it: a document may link to a file by `~/…`.
    const path = expandHome(input.path)
    const pointed = await pointAt(path, folder, this.environment())
    if (!pointed.ok) throw new DomainError("INVALID_FILE", pointed.reason)
    if (pointed.kind === "folder")
      throw new DomainError("INVALID_FILE", "A folder opens in a terminal's pane, not in a window.")
    if (this.stopping) throw new DomainError("CLOSING")
    const pointer = this.filePointer(pointed, path, folder, folder)
    const own = this.records.windows(input.sessionId).find((window) => window.home === "project")
    const before = own && this.records.item(own.itemId)
    if (own && before) {
      this.save({
        ...before,
        ...pointer,
        by: "person",
        version: before.version + 1,
        openAsked: true,
        shownAt: Date.now(),
        observedAt: null,
      })
      this.sink?.gone(before)
      const window = this.records.window(own.id)!
      this.windowChanged(window)
      return { item: wireItem(this.records.item(before.id)!), window: wireWindow(window) }
    }
    if (this.options.terminal(input.windowId) || this.records.window(input.windowId))
      throw new DomainError("CONFLICT", "Window id is already taken")
    const item: ItemRecord = {
      ...pointer,
      id: randomUUID(),
      sessionId: input.sessionId,
      terminalId: null,
      windowId: input.windowId,
      by: "person",
      from: null,
      version: 1,
      openAsked: true,
      shownAt: Date.now(),
      observedAt: null,
    }
    this.records.addProjectItem({ id: input.windowId, createdAt: Date.now() }, item)
    const window = this.records.window(input.windowId)!
    this.windowChanged(window)
    this.changed(item)
    return { item: wireItem(item), window: wireWindow(window) }
  }

  /**
   * Moves an item onto a terminal's bar of its session, from a bar or a window, which
   * goes with it; what that bar held under the same pointer is replaced.
   */
  move(itemId: string, terminalId: string): CompanionItem {
    if (this.stopping) throw new DomainError("CLOSING")
    const item = this.item(itemId)
    const place = this.place(terminalId)
    if (place.sessionId !== item.sessionId)
      throw new DomainError("CONFLICT", "The item belongs to another session.")
    this.keepInProject(item)
    if (item.terminalId === terminalId) return wireItem(item)
    const { item: moved, left, replaced } = this.records.dockItem(itemId, terminalId)
    if (replaced) this.removed(replaced, undefined)
    this.changed(moved)
    if (left) this.windowRemoved(left)
    return wireItem(moved)
  }

  /** Moves an item into a new window the client names; a taken id, or a project window's item, is a CONFLICT. */
  undock(itemId: string, windowId: string): CompanionWindow {
    if (this.stopping) throw new DomainError("CLOSING")
    this.keepInProject(this.item(itemId))
    if (this.options.terminal(windowId))
      throw new DomainError("CONFLICT", "Window id is already taken")
    const { item, left } = this.records.undockItem(itemId, { id: windowId, createdAt: Date.now() })
    const window = this.records.window(windowId)!
    this.windowChanged(window)
    this.changed(item)
    if (left) this.windowRemoved(left)
    return wireWindow(window)
  }

  /** Deletes an item and the window holding it; one already gone is let be. */
  close(itemId: string): void {
    if (this.stopping) throw new DomainError("CLOSING")
    const removed = this.records.removeItem(itemId)
    if (removed) {
      if (removed.item.plan !== null)
        this.dismissed.add(`${removed.item.sessionId}\0${removed.item.pointerKey}`)
      this.removed(removed.item, removed.window)
    }
  }

  /**
   * Gives a window the person's title, or with null its item's name again. A project
   * window is named by its file: CONFLICT.
   */
  renameWindow(windowId: string, title: string | null): void {
    if (this.stopping) throw new DomainError("CLOSING")
    if (this.records.window(windowId)?.home === "project")
      throw new DomainError("CONFLICT", "The project window is named by its file.")
    if (!this.records.renameWindow(windowId, title)) throw new DomainError("NOT_FOUND")
    const window = this.records.window(windowId)
    if (window) this.windowChanged(window)
  }

  /** A session's items and windows. */
  list(sessionId: string): { items: CompanionItem[]; windows: CompanionWindow[] } {
    return {
      items: this.records.items(sessionId).map(wireItem),
      windows: this.records.windows(sessionId).map(wireWindow),
    }
  }

  /** The items a terminal's bar holds, oldest shown first. */
  bar(terminalId: string): CompanionItem[] {
    return this.records.barItems(terminalId).map(wireItem)
  }

  /**
   * Every window and item across sessions, `synced`, then later changes, until `signal`
   * aborts, the owner is released or the runner shuts down.
   */
  async *watch(ownerId: string, signal?: AbortSignal): AsyncGenerator<CompanionChange> {
    if (this.stopping) throw new DomainError("CLOSING")
    const watcher = new KeyedChanges<string, CompanionChange>(
      [
        ...this.records
          .windows()
          .map(
            (window) =>
              [`window:${window.id}`, { type: "window", window: wireWindow(window) }] as const,
          ),
        ...this.records
          .items()
          .map((item) => [`item:${item.id}`, { type: "item", item: wireItem(item) }] as const),
      ],
      { type: "synced" },
    )
    this.watchers.set(watcher, ownerId)
    const abort = () => watcher.finish()
    signal?.addEventListener("abort", abort, { once: true })
    if (signal?.aborted) watcher.finish()
    try {
      while (true) {
        // eslint-disable-next-line no-await-in-loop -- Changes are delivered in order.
        const change = await watcher.next()
        if (change === undefined) return
        yield change
      }
    } finally {
      signal?.removeEventListener("abort", abort)
      watcher.finish()
      this.watchers.delete(watcher)
    }
  }

  /** Ends the watch streams of an owner, as its connection goes. */
  release(ownerId: string): void {
    this.looks.release(ownerId)
    for (const [watcher, owner] of this.watchers) if (owner === ownerId) watcher.finish()
  }

  /** What an item points at, read now; NOT_FOUND for one not kept. */
  async load(itemId: string, reveal: boolean): Promise<ItemContent> {
    const item = this.item(itemId)
    return this.read(item, reveal, this.live(item))
  }

  /**
   * What an item points at, read now, then again each time it changes, until it is
   * deleted or `signal` aborts. A file that may hold secrets is `secret` unless `reveal` is
   * the path the item points at: a reveal is for the file the person chose, so an item
   * pointed at another since (a project window re-pointed) shows its gate again, and the
   * file revealed again if pointed back.
   */
  async *content(
    itemId: string,
    reveal: string | undefined,
    signal?: AbortSignal,
    within?: string,
  ): AsyncGenerator<ItemContent> {
    if (this.stopping) throw new DomainError("CLOSING")
    this.item(itemId)
    const reader = new AbortController()
    const readers = this.readers.get(itemId) ?? new Set()
    this.readers.set(itemId, readers.add(reader))
    const abort = () => reader.abort()
    signal?.addEventListener("abort", abort, { once: true })
    if (signal?.aborted) reader.abort()
    try {
      let probed: string | undefined
      let sent: string | undefined
      // How long a change's last read took, which sets the wait for the next, and how many
      // reads in a row failed to read it (one that fails now and then keeps the last good).
      let took = 0
      let failed = 0
      while (!reader.signal.aborted) {
        const item = this.records.item(itemId)
        if (!item) return
        // A folder is listed as it changes until the item is something else (a path shown again
        // as a file, or the reverse), when what was read of it before is read afresh.
        if (item.kind === "folder") {
          yield* this.folderContent(itemId, within ?? "", reader.signal)
          probed = undefined
          sent = undefined
          continue
        }
        const live = this.live(item)
        const lines = item.lines ? `${item.lines.from}-${item.lines.to}` : ""
        // A change has no one file to stat, nor have shells (their files are several): both
        // are read afresh each time.
        const probing = item.kind !== "changes" && item.kind !== "shells"
        // eslint-disable-next-line no-await-in-loop -- Each look follows the one before.
        const stamp = probing
          ? // eslint-disable-next-line no-await-in-loop -- As above.
            `${await probe(item, live)}${item.kind === "model" ? await this.besideStamps(item, reveal) : ""}${await this.pageStamp(item)}`
          : String(Date.now())
        const now = probing ? `${item.version}|${item.path}|${lines}|${stamp}` : stamp
        if (now !== probed) {
          const began = Date.now()
          // eslint-disable-next-line no-await-in-loop -- As above.
          const content = await this.read(item, reveal !== undefined && reveal === item.path, live)
          if (reader.signal.aborted) return
          took = Date.now() - began
          probed = now
          // A change that could not be read once or twice (git timed out under load) is not
          // told as unavailable while an earlier read stands; a repository gone, or a third
          // failure, is.
          if (item.kind === "changes") {
            const fails = content.state === "unavailable" && content.reason === "unreadable"
            failed = fails ? failed + 1 : 0
            if (fails && failed <= changesFailures && sent !== undefined) {
              // eslint-disable-next-line no-await-in-loop -- As above.
              await sleep(this.changesWait(took), undefined, { signal: reader.signal }).catch(
                () => {},
              )
              continue
            }
          }
          const key = `${item.version}|${keyOf(content)}`
          if (key !== sent) {
            sent = key
            yield content
          }
        }
        // eslint-disable-next-line no-await-in-loop -- As above.
        await sleep(item.kind === "changes" ? this.changesWait(took) : this.pollMs, undefined, {
          signal: reader.signal,
        }).catch(() => {})
      }
    } finally {
      signal?.removeEventListener("abort", abort)
      reader.abort()
      readers.delete(reader)
      if (readers.size === 0 && this.readers.get(itemId) === readers) this.readers.delete(itemId)
    }
  }

  /**
   * A folder item's listing of the folder `within` names, read again as the folder changes: its
   * own watch, a few events as one, and at most about four reads in a second; where the
   * watch tells nothing (a network share), every few seconds. Files that came to its top since
   * it was first read make the item new, which the taskbar marks.
   */
  private async *folderContent(
    itemId: string,
    within: string,
    signal: AbortSignal,
  ): AsyncGenerator<ItemContent> {
    const watcher = new FolderWatch()
    let sent: string | undefined
    try {
      while (!signal.aborted) {
        const item = this.records.item(itemId)
        if (item?.kind !== "folder") return
        const began = Date.now()
        // The watch is armed before the folder is read, so a change in between is told; read again
        // where what is read is not what was armed (replaced meanwhile).
        // eslint-disable-next-line no-await-in-loop -- Each read follows the change before it.
        const place = await placeOfFolder(item, within, this.environment())
        if (signal.aborted) return
        watcher.follow(place?.dir, place?.ino)
        this.options.folderSteps?.afterPlacing?.()
        // Only a read of the top counts what came (a subfolder's read is another folder's), and
        // of those only the newest, so two followers of the top can't count one file twice.
        const top = within === ""
        const read = top ? (this.folderReads.get(itemId) ?? 0) + 1 : 0
        if (top) this.folderReads.set(itemId, read)
        // eslint-disable-next-line no-await-in-loop -- As above.
        const { content, ino } = await loadFolder(item, within, this.environment())
        if (signal.aborted) return
        this.options.folderSteps?.afterReading?.()
        // Replaced meanwhile: what is read isn't what the watch was armed on, so it is armed anew.
        // A folder that couldn't be read (no permission) says no folder, which isn't another one.
        const replaced = ino !== undefined && ino !== place?.ino
        if (replaced) watcher.follow(undefined)
        if (top && this.folderReads.get(itemId) === read) this.folderArrivals(item, content)
        const key = `${item.version}|${item.path}|${keyOf(content)}`
        if (key !== sent) {
          sent = key
          yield content
        }
        // eslint-disable-next-line no-await-in-loop -- As above.
        await sleep(Math.max(0, folderGapMs - (Date.now() - began)), undefined, { signal }).catch(
          () => {},
        )
        if (replaced) continue
        // eslint-disable-next-line no-await-in-loop -- As above.
        await watcher.wait(this.folderPolls, signal)
      }
    } finally {
      watcher.close()
    }
  }

  /** Makes a folder item new, as an item shown again is, once files came to its top. */
  private folderArrivals(item: ItemRecord, content: ItemContent): void {
    if (content.state !== "ready" || content.content.kind !== "folder") return
    const { entries, truncated } = content.content
    const names = new Set(entries.map(({ name }) => name))
    const known = this.folderNames.get(item.id)
    this.folderNames.set(item.id, names)
    if (known === undefined || truncated) return
    if (![...names].some((name) => !known.has(name))) return
    const now = this.records.item(item.id)
    if (!now) return
    this.save({ ...now, version: now.version + 1, openAsked: false, shownAt: Date.now() })
  }

  private changesWait(took: number): number {
    return waitAfter(took, this.changesMs)
  }

  /**
   * An agent session's plan, as its terminal observed it: the item mirroring that slot
   * on the terminal's own bar is pointed at it and renamed, with a later version only
   * when the observation is newer than the one it holds, so a replay marks nothing new.
   * Without one there, as when it was moved away or the plan is new, one is added,
   * unless one elsewhere already holds this observation. `path` is the plan's file, or
   * for one presented as text, the transcript or rollout recording it.
   */
  planObserved(
    place: TerminalPlace,
    slot: PlanSlot,
    plan: { readonly source: PlanSource; readonly path: string },
    at: number,
  ): Promise<void> {
    const observed = this.observing.then(() => this.observe(place, slot, plan, at))
    this.observing = observed.catch((error: unknown) => {
      log.error("companions.plan-failed", "Novadeck could not keep a plan beside its terminal", {
        err: error,
      })
    })
    return this.observing
  }

  /**
   * A terminal's agent session is now `agentSession`: the plans its own bar mirrored of
   * other sessions go. Those placed here from elsewhere, and those moved away, stay.
   */
  sessionBound(terminalId: string, agentSession: string): void {
    if (this.stopping) return
    this.bound.set(terminalId, agentSession)
    // The shells listed were another session's, or this one's before it began again.
    this.dropShells(terminalId)
    for (const item of this.records.barItems(terminalId))
      if (
        item.plan !== null &&
        item.from?.terminalId === terminalId &&
        item.plan.session !== agentSession
      )
        this.delete(item.id)
  }

  /**
   * A terminal moved to another session of its project, and its bar's items with it (the
   * store moved them with the terminal's row): watchers hear each in its new session.
   */
  terminalMoved(terminalId: string): void {
    if (this.stopping) return
    for (const item of this.records.barItems(terminalId)) this.changed(item)
  }

  /** A terminal is closed: the items on its bar go with it. Windows stay. */
  terminalClosed(terminalId: string): void {
    if (this.stopping) return
    this.bound.delete(terminalId)
    this.dropShells(terminalId)
    for (const item of this.records.barItems(terminalId)) this.delete(item.id)
  }

  /**
   * Sessions are being deleted with their project: every item and window they still keep
   * goes, as closing it would, so watchers hear of each and its content readers end. Their
   * terminals closed first, which already took their bars' items and what each bound.
   */
  sessionsRemoved(sessionIds: readonly string[]): void {
    if (this.stopping) return
    for (const sessionId of sessionIds)
      for (const item of this.records.items(sessionId)) this.delete(item.id)
  }

  /** Ends every stream; nothing changes afterwards. Resolves once the folders of reads are gone. */
  shutdown(): Promise<void> {
    this.stopping = true
    // Nothing is read after, and the folders go once what is running ends.
    const closed = this.layers.close().then(() => this.ownSnapshots?.close())
    this.looks.finish()
    for (const watcher of this.watchers.keys()) watcher.finish()
    for (const readers of this.readers.values()) for (const reader of readers) reader.abort()
    return closed
  }

  /**
   * The background shells of a terminal's agent changed (or its agent went): the shells
   * item on its bar follows them. One is made as the first shell starts, not asked to open;
   * a shell started since shows it again, a later version the client takes as news, and
   * another one's end only changes its detail. When the agent lists no shells, as it ended
   * or began another session, the item goes. A failure is logged, never thrown into the
   * fact that told of the shells.
   */
  shellsObserved(place: TerminalPlace): void {
    if (this.stopping || !this.options.terminal(place.terminalId)) return
    try {
      this.followShells(place)
    } catch (error) {
      log.error(
        "companions.shells-failed",
        "Novadeck could not keep shells beside their terminal",
        {
          err: error,
        },
      )
    }
  }

  private followShells(place: TerminalPlace): void {
    const shells = place.shells?.shells ?? []
    if (shells.length === 0) return this.dropShells(place.terminalId)
    const ids = new Set(shells.map(({ id }) => id))
    const known = this.shellIds.get(place.terminalId)
    const started = known === undefined || [...ids].some((id) => !known.has(id))
    const key = shellsKey(place.terminalId)
    const detail = tail(shellsDetail(shells), companionLimits.detail)
    const own = this.shown(place, key)
    // The ids are counted once the item is saved, so a save that failed is tried again by the
    // next fact, which still finds a shell started.
    if (own) {
      if (started || own.detail !== detail)
        this.save({
          ...own,
          detail,
          ...(started && {
            version: own.version + 1,
            openAsked: false,
            shownAt: Date.now(),
          }),
        })
      this.shellIds.set(place.terminalId, ids)
      return
    }
    // The person closed it, or it is gone: only a shell started since brings it back.
    if (!started) {
      this.shellIds.set(place.terminalId, ids)
      return
    }
    this.save({
      pointerKey: key,
      kind: "shells",
      path: null,
      url: null,
      lines: null,
      plan: null,
      name: "Shells",
      detail,
      secret: false,
      id: randomUUID(),
      sessionId: place.sessionId,
      terminalId: place.terminalId,
      windowId: null,
      by: "agent",
      from: { terminalId: place.terminalId, handle: place.handle },
      version: 1,
      openAsked: false,
      shownAt: Date.now(),
      observedAt: null,
    })
    this.shellIds.set(place.terminalId, ids)
  }

  /** The shells item of a terminal goes, wherever the person moved it, and what it counted. */
  private dropShells(terminalId: string): void {
    this.shellIds.delete(terminalId)
    const key = shellsKey(terminalId)
    for (const item of this.records.items())
      if (item.kind === "shells" && item.pointerKey === key) this.delete(item.id)
  }

  /**
   * Shells items kept from an earlier run go: their agents' activity began again empty, and
   * nothing would tell them gone until the agent starts a shell, or never.
   */
  private dropStaleShells(): void {
    try {
      for (const item of this.records.items())
        if (item.kind === "shells") this.records.removeItem(item.id)
    } catch (error) {
      log.error("companions.shells-failed", "Novadeck could not clear earlier shells items", {
        err: error,
      })
    }
  }

  private async observe(
    place: TerminalPlace,
    slot: PlanSlot,
    plan: { readonly source: PlanSource; readonly path: string },
    at: number,
  ): Promise<void> {
    const title = await planTitle(plan.source)
    if (this.stopping || !this.options.terminal(place.terminalId)) return
    // Another session bound there meanwhile: this plan is no longer its terminal's.
    const bound = this.bound.get(place.terminalId)
    if (bound !== undefined && bound !== slot.agentSession) return
    const key = planKey(slot)
    const format = plan.source.kind
    const pointer: Pointer = {
      pointerKey: key,
      kind: "plan",
      path: plan.path,
      url: null,
      lines: null,
      plan: { agent: slot.agent, session: slot.agentSession, actor: slot.actor, format },
      name: tail(title ?? `${agentLabel(slot.agent)} plan`, companionLimits.name),
      detail: tail(
        format === "file" ? plan.path : `In ${agentLabel(slot.agent)}'s conversation`,
        512,
      ),
      secret: false,
    }
    // Only a root agent's plan first seen just now, and not closed by the person before,
    // opens on its own (a rewrite only refreshes it); one read back from an older record
    // (a restart, a resumed session) is kept quietly.
    const live = Date.now() - at <= LIVE_PLAN_MS && slot.actor === null
    const own = this.shown(place, key)
    if (own) {
      // An older observation, as a replay, changes nothing it already has.
      if (own.observedAt !== null && at <= own.observedAt) {
        if (own.path === null) this.save({ ...own, path: pointer.path })
        return
      }
      this.save({
        ...own,
        ...pointer,
        version: own.version + 1,
        openAsked: false,
        shownAt: Date.now(),
        observedAt: at,
      })
      return
    }
    // A replay of what an item of another terminal already holds, as one its session ran
    // in before, adds nothing.
    const kept = this.records.itemsAt(place.sessionId, key)
    if (kept.some((item) => item.observedAt !== null && item.observedAt >= at)) return
    this.save({
      ...pointer,
      id: randomUUID(),
      sessionId: place.sessionId,
      terminalId: place.terminalId,
      windowId: null,
      by: "agent",
      from: { terminalId: place.terminalId, handle: place.handle },
      version: 1,
      openAsked: live && !this.dismissed.has(`${place.sessionId}\0${key}`),
      shownAt: Date.now(),
      observedAt: at,
    })
  }

  /** What a request points at, or why it can't be an item. */
  private async pointer(
    place: TerminalPlace,
    request: ShowRequest,
  ): Promise<
    | { readonly ok: true; readonly pointer: Pointer; readonly tooLarge: boolean }
    | { readonly ok: false; readonly reason: string }
  > {
    if ("page" in request) {
      const page = pageAt(request.page.url)
      if (!page.ok) return page
      const { href, host } = page.url
      return {
        ok: true,
        tooLarge: false,
        pointer: {
          pointerKey: pageKey(href),
          kind: "page",
          path: null,
          url: href,
          lines: null,
          plan: null,
          name: tail(request.title ?? host, companionLimits.name),
          detail: tail(href, companionLimits.detail),
          secret: false,
        },
      }
    }
    if ("changes" in request) {
      const root = await repositoryOf(resolve(place.cwd, request.changes.path ?? "."))
      if (!root.ok) return root
      const compare = await compareOf(root.root, request.changes)
      if (compare !== undefined && "ok" in compare) return compare
      // A compare of remote refs is as old as the last fetch: made current first, for a moment.
      if (compare) await this.freshen(root.root, compare)
      // As the agent left it, not as a snapshot of a moment ago.
      const read = await this.layers.read(root.root, true, compare)
      if (!read.ok) return read
      const { detail } = read.change
      // A compare is named by its head, as the header says what it is against.
      const branch = compare
        ? compare.head
        : request.title === undefined
          ? await worktreeBranch(root.root)
          : undefined
      const name = branch === undefined ? read.change.name : `${read.change.name} · ${branch}`
      return {
        ok: true,
        tooLarge: false,
        pointer: {
          pointerKey: changesKey(root.root, compare),
          kind: "changes",
          compare,
          path: root.root,
          url: null,
          lines: null,
          plan: null,
          name: tail(request.title ?? name, companionLimits.name),
          detail: tail(detail, companionLimits.detail),
          secret: false,
        },
      }
    }
    const { path, lines, at } = request.file
    const pointed = await pointAt(path, place.cwd, this.environment())
    if (!pointed.ok) return pointed
    if (at !== undefined && pointed.kind !== "video" && pointed.kind !== "audio")
      return failure(
        "Only a video or a recording starts at a second; give at only for a video or audio file.",
      )
    if (lines !== undefined && pointed.kind === "folder")
      return failure("A folder has no lines to point at; give lines only for a text file.")
    return {
      ok: true,
      tooLarge:
        (pointed.kind === "image" && pointed.size > imageLimitOf(pointed.path)) ||
        ((pointed.kind === "video" || pointed.kind === "audio") &&
          pointed.size > videoLimits.bytes) ||
        (pointed.kind === "pdf" && pointed.size > pdfLimits.bytes) ||
        (pointed.kind === "model" && pointed.size > modelLimits.bytes),
      pointer: this.filePointer(pointed, path, place.cwd, place.project, {
        ...(request.title !== undefined && { title: request.title }),
        ...(lines && { lines }),
      }),
    }
  }

  /** What a file points at, given as `given` from `cwd`, and what it says of it. */
  private filePointer(
    pointed: Pointed,
    given: string,
    cwd: string,
    project: string | undefined,
    shown: {
      readonly title?: string
      readonly lines?: { readonly from: number; readonly to: number }
    } = {},
  ): Pointer {
    // A held file goes by its own name, so the person sees what they would open.
    const name = pointed.secret
      ? basename(pointed.path)
      : (shown.title ?? (basename(resolve(cwd, given)) || pointed.path))
    return {
      pointerKey: pointed.path,
      kind: pointed.kind,
      path: pointed.path,
      url: null,
      lines: shown.lines ?? null,
      plan: null,
      name: tail(name, companionLimits.name),
      detail: this.detail(pointed, project, given, shown.lines),
      secret: pointed.secret,
    }
  }

  /**
   * The key a `close` request names, as `show` keyed the item: a page's `pageKey`, or a
   * file's real path; once the file is gone, its real path still, from the
   * deepest folder of it that remains, so a symlinked folder on the way still matches. A
   * plan's key (`plan:…`) is never a path or an address, so no request reaches one.
   */
  private async keyOf(
    place: TerminalPlace,
    request: CloseShownRequest,
  ): Promise<{ readonly ok: true; readonly key: string; readonly given: string } | RequestFailure> {
    if ("page" in request) {
      const page = pageAt(request.page.url)
      return page.ok ? { ok: true, key: pageKey(page.url.href), given: page.url.href } : page
    }
    if ("changes" in request) {
      const folder = resolve(place.cwd, request.changes.path ?? ".")
      const root = await repositoryOf(folder)
      if (root.ok) {
        const compare = await compareOf(root.root, request.changes)
        if (compare !== undefined && "ok" in compare) return compare
        return { ok: true, key: changesKey(root.root, compare), given: root.root }
      }
      if (root.kind !== "missing") return root
      // The folder is gone (a worktree removed): the change shown from it is still on the
      // bar, found by where it was shown from, as a file's is by the folders that remain, and
      // by the compare named, if one was.
      const { base, head } = request.changes
      const compared = base !== undefined || head !== undefined
      const shown = this.records
        .barItems(place.terminalId)
        .find(
          (item) =>
            item.kind === "changes" &&
            item.path !== null &&
            (samePlace(item.path, folder) || inside(item.path, folder)) &&
            (compared
              ? item.compare !== undefined &&
                (base === undefined || item.compare.base === base) &&
                item.compare.head === (head ?? "HEAD")
              : item.compare === undefined),
        )
      return shown ? { ok: true, key: shown.pointerKey, given: shown.path ?? folder } : root
    }
    const key = await realPath(resolve(place.cwd, request.file.path))
    return { ok: true, key, given: request.file.path }
  }

  /**
   * How a file is described: an image, a video, a recording or a PDF by its size and format,
   * a 3D model by its format and size, a text file by its path and lines.
   */
  private detail(
    pointed: Pointed,
    project: string | undefined,
    given: string,
    lines: { readonly from: number; readonly to: number } | undefined,
  ): string {
    if (
      pointed.kind === "image" ||
      pointed.kind === "video" ||
      pointed.kind === "audio" ||
      pointed.kind === "pdf" ||
      pointed.kind === "model"
    ) {
      return `${bytesText(pointed.size)} ${formatOf(pointed.path)}`
    }
    if (pointed.kind === "folder") return tail(pointed.path, companionLimits.detail)
    const shown = project && inside(project, pointed.path) ? relative(project, pointed.path) : given
    const range = lines ? ` · lines ${lines.from}–${lines.to}` : ""
    return `${tail(shown, companionLimits.detail - range.length)}${range}`
  }

  /**
   * Keeps a pointer on a terminal's own bar: updating the item it holds under it, or for
   * its agent the one it showed that the person moved since, or adding one. Undefined once
   * the terminal is gone; TERMINAL_NOT_FOUND once its record is, and any other failure to
   * keep it as it is.
   */
  private keep(
    place: TerminalPlace,
    pointer: Pointer,
    origin: { readonly by: ItemRecord["by"]; readonly openAsked: boolean },
  ): { item: ItemRecord; again: boolean } | undefined {
    if (this.stopping || !this.options.terminal(place.terminalId)) return undefined
    const own =
      origin.by === "agent"
        ? this.shown(place, pointer.pointerKey)
        : this.records
            .barItems(place.terminalId)
            .find((item) => item.pointerKey === pointer.pointerKey)
    const item: ItemRecord = own
      ? {
          ...own,
          ...pointer,
          // The person picking a file an agent showed makes it theirs (and a held one open);
          // an agent showing what the person picked leaves it theirs, so it can't close it.
          by: origin.by === "person" ? "person" : own.by,
          version: own.version + 1,
          openAsked: origin.openAsked,
          shownAt: Date.now(),
        }
      : {
          ...pointer,
          id: randomUUID(),
          sessionId: place.sessionId,
          terminalId: place.terminalId,
          windowId: null,
          by: origin.by,
          from: { terminalId: place.terminalId, handle: place.handle },
          version: 1,
          openAsked: origin.openAsked,
          shownAt: Date.now(),
          observedAt: null,
        }
    this.save(item)
    // What the pane told of its earlier show is no longer news.
    if (own) this.sink?.gone(own)
    return { item, again: own !== undefined }
  }

  /**
   * What a terminal's agent showed under a pointer, which showing it again updates: the
   * item its bar holds under it, else the latest the agent showed there that the person
   * moved into a window or onto another bar.
   */
  private shown(place: TerminalPlace, pointerKey: string): ItemRecord | undefined {
    return (
      this.records.barItems(place.terminalId).find((item) => item.pointerKey === pointerKey) ??
      this.records
        .itemsAt(place.sessionId, pointerKey)
        .findLast((item) => item.by === "agent" && item.from?.terminalId === place.terminalId)
    )
  }

  /** Where the person moved an item away from its bar, as its agent reads it. */
  private whereMoved(item: ItemRecord): string {
    if (item.terminalId === null) return "into a window of its own"
    const handle = this.options.terminal(item.terminalId)?.handle
    return `to ${handle === undefined ? "another terminal" : mention(handle)}`
  }

  private save(item: ItemRecord): void {
    const before = this.records.item(item.id)
    this.records.saveItem(item)
    this.changed(item)
    // A window goes by its item's name until the person names it.
    if (item.windowId !== null && before !== undefined && before.name !== item.name) {
      const window = this.records.window(item.windowId)
      if (window) this.windowChanged(window)
    }
  }

  private delete(itemId: string): void {
    const removed = this.records.removeItem(itemId)
    if (removed) this.removed(removed.item, removed.window)
  }

  /** An item of a project window stays in it: CONFLICT. */
  private keepInProject(item: ItemRecord): void {
    if (item.windowId !== null && this.records.window(item.windowId)?.home === "project")
      throw new DomainError("CONFLICT", "The project window's file stays in its window.")
  }

  private item(itemId: string): ItemRecord {
    const item = this.records.item(itemId)
    if (!item) throw new DomainError("NOT_FOUND", "Item not found")
    return item
  }

  private place(terminalId: string): TerminalPlace {
    const place = this.options.terminal(terminalId)
    if (!place) throw new DomainError("TERMINAL_NOT_FOUND")
    return place
  }

  private live(item: ItemRecord): PlanText | undefined {
    return item.plan?.format === "text" ? this.options.livePlan?.(item) : undefined
  }

  // A change, read afresh; its item's detail follows the totals it finds, unless the item
  // went or was shown again meanwhile. A repository gone is `missing`, any other failure
  // `unreadable`.
  private async readChange(item: ItemRecord): Promise<ItemContent> {
    if (item.path === null) return unavailable("missing")
    const found = await findRepository(item.path)
    if (!found.ok) return unavailable(found.missing ? "missing" : "unreadable")
    const read = await this.layers.read(found.root, false, item.compare)
    if (!read.ok) return unavailable("unreadable")
    const { content, detail } = read.change
    const now = this.records.item(item.id)
    if (now && now.version === item.version && now.detail !== detail) this.save({ ...now, detail })
    // A compare of remote refs says how current they are, so a fetch that landed is read again.
    const common = await this.remoteOf(item)
    if (common === undefined || content.state !== "ready" || content.content.kind !== "changes")
      return content
    const origin = this.options.origin?.status(common) ?? {}
    return {
      ...content,
      stamp: hashOf(`${content.stamp}\n${JSON.stringify(origin)}`),
      content: { ...content.content, origin },
    }
  }

  // The compares' remote-ness, found once per item where git could tell: the common git dir of a
  // compare that reads a remote-tracking ref, null for one that does not.
  private readonly remotes = new Map<string, string | null>()

  private async remoteOf(item: ItemRecord): Promise<string | undefined> {
    if (item.kind !== "changes" || item.compare === undefined || item.path === null)
      return undefined
    const known = this.remotes.get(item.pointerKey)
    if (known !== undefined) return known ?? undefined
    const found = await findRepository(item.path)
    if (!found.ok) return undefined
    const common = await remoteCompare(found.root, item.compare)
    // A probe that failed is tried again on the next read.
    if (common !== undefined) this.remotes.set(item.pointerKey, common)
    return common ?? undefined
  }

  /**
   * The repositories (common git dirs) whose compares read remote refs: kept fetched on the
   * runner's schedule for as long as such a compare is on a bar.
   */
  async remoteRepositories(): Promise<readonly string[]> {
    const shown = this.records.items().filter((item) => item.compare !== undefined)
    const live = new Set(shown.map((item) => item.pointerKey))
    for (const key of this.remotes.keys()) if (!live.has(key)) this.remotes.delete(key)
    const found = await Promise.all(shown.map((item) => this.remoteOf(item)))
    return [...new Set(found.filter((each) => each !== undefined))]
  }

  /** Makes a compare's remote refs current, if it reads any: a fetch that outlasts the wait goes on. */
  private async freshen(root: string, compare: Compare): Promise<void> {
    if (!this.options.origin) return
    const common = await remoteCompare(root, compare).catch(() => undefined)
    if (typeof common === "string")
      await this.options.origin.fetchBriefly(common, this.options.fetchWaitMs ?? 5000)
  }

  /**
   * The background shells of the agent now bound in the terminal the item is about, each
   * with the end of its output; unavailable once no agent is bound there.
   */
  private async readShells(item: ItemRecord): Promise<ItemContent> {
    const terminalId = item.from?.terminalId ?? item.terminalId
    const shells = terminalId === null ? undefined : this.options.terminal(terminalId)?.shells
    if (!shells) return unavailable("missing")
    return this.tails.content(shells)
  }

  /**
   * The changes item's repository, and the compare it is if it is one, for a call about it;
   * NOT_FOUND where there is none.
   */
  private async changeRoot(
    itemId: string,
  ): Promise<{ readonly root: string; readonly compare: Compare | undefined }> {
    if (this.stopping) throw new DomainError("CLOSING")
    const item = this.item(itemId)
    if (item.kind !== "changes" || item.path === null)
      throw new DomainError("NOT_FOUND", "Item is no change")
    const found = await findRepository(item.path)
    if (!found.ok) throw new DomainError("NOT_FOUND", "The repository is gone")
    return { root: found.root, compare: item.compare }
  }

  /**
   * One file of a changes item as a selection of its layers changed it (see
   * `companions.changeFile`). NOT_FOUND for an unknown item or one that is no change.
   */
  async changeFile(input: {
    readonly itemId: string
    readonly path: string
    readonly layers: readonly string[]
  }): Promise<ChangeFileDiff> {
    const { root, compare } = await this.changeRoot(input.itemId)
    const read = await this.layers.file(root, input.path, input.layers, compare)
    if (!read.ok) throw new Error(read.reason)
    return read.diff
  }

  /**
   * A part of an item's file (see `companions.part`), of a kind read in parts: read only
   * while the file is as `stamp` names it, and one that may hold secrets only once the person
   * chose to show the path the item points at. NOT_FOUND for an unknown item or one of
   * another kind.
   */
  async part(input: {
    readonly itemId: string
    readonly stamp: string
    readonly offset: number
    readonly reveal?: string | undefined
    readonly file?: string | undefined
    readonly path?: string | undefined
  }): Promise<FilePart> {
    if (this.stopping) throw new DomainError("CLOSING")
    const item = this.item(input.itemId)
    if (input.path !== undefined) {
      if (item.kind !== "folder") throw new DomainError("NOT_FOUND", "That item isn't a folder")
      return readFolderPart(item, { ...input, path: input.path }, this.environment())
    }
    // A file beside a web page, by its name from the page's folder.
    if (
      input.file !== undefined &&
      item.kind === "file" &&
      item.path !== null &&
      isHtmlPath(item.path)
    ) {
      const { part, path } = await readPageFile(item, input.file, input.offset, this.environment())
      if (path !== undefined) this.pageRead(item, path)
      return part
    }
    // A picture a Markdown document shows, by the address it writes.
    if (
      input.file !== undefined &&
      item.kind === "file" &&
      item.path !== null &&
      isMarkdownPath(item.path)
    ) {
      const { part, path } = await readMarkdownPicture(
        item,
        input.file,
        input.offset,
        this.environment(),
      )
      if (path !== undefined) this.pageRead(item, path)
      return part
    }
    const largest =
      item.kind === "image" && item.path !== null ? imageLimitOf(item.path) : partsOf[item.kind]
    if (largest === undefined) throw new DomainError("NOT_FOUND", "That item isn't read in parts")
    const reveal = input.reveal !== undefined && input.reveal === item.path
    if (input.file !== undefined) {
      const beside =
        item.kind === "model" ? await this.modelFile(item, input.file, reveal) : undefined
      if (!beside) throw new DomainError("NOT_FOUND", "That file isn't one the model names")
      // Never shown when it may hold secrets, as the model's own reveal doesn't reach it.
      return readPart(
        { path: beside.path, secret: false },
        input,
        false,
        largest,
        this.environment(),
      )
    }
    return readPart(item, input, reveal, largest, this.environment())
  }

  /**
   * A file a model's content lists, by its name there: kept while the model is as it was when
   * it was read, and read again once it isn't. A model read with the person's yes is kept
   * apart from one read without, so a held model's files are never reached by the other.
   */
  private async modelFile(
    item: ItemRecord,
    name: string,
    reveal: boolean,
  ): Promise<{ readonly path: string } | undefined> {
    const kept = this.modelFiles.get(modelKey(item.id, reveal))
    if (kept?.content.state === "ready" && kept.content.stamp === (await modelStamp(item)))
      return kept.files.get(name)
    const model = await discoverModel(item, reveal, this.environment())
    if (model.content.state !== "ready") return undefined
    this.modelFiles.set(modelKey(item.id, reveal), model)
    return model.files.get(name)
  }

  /**
   * Notes that a web page's pane read `path` from beside it, or a Markdown document's asked for
   * a picture there, so its changes are the file's.
   */
  private pageRead(item: ItemRecord, path: string): void {
    if (item.path === null) return
    const known = this.pageFiles.get(item.id)
    const held = known?.page === item.path ? known : { page: item.path, paths: new Set<string>() }
    this.pageFiles.set(item.id, held)
    if (held.paths.size < pageLimits.files) held.paths.add(path)
  }

  /** The stamps of the files a web page's or Markdown document's pane read, as they are now. */
  private async pageStamp(item: ItemRecord): Promise<string> {
    const held = this.pageFiles.get(item.id)
    if (item.kind !== "file" || held?.page !== item.path || held.paths.size === 0) return ""
    return `|${(await pageStamps(held.paths)).join(",")}`
  }

  /** The stamps of the files beside a model as its last read listed them, as they are now. */
  private async besideStamps(item: ItemRecord, reveal: string | undefined): Promise<string> {
    const kept = this.modelFiles.get(
      modelKey(item.id, reveal !== undefined && reveal === item.path),
    )
    if (!kept) return ""
    return `|${(await filesStamps(kept.files)).join(",")}`
  }

  /**
   * The person read a file of a changes item (see `companions.changeRead`): it reads as read
   * until it changes again. A file the change did not list as a whole when last read is not
   * marked. NOT_FOUND for an unknown item or one that is no change.
   */
  async changeRead(input: { readonly itemId: string; readonly path: string }): Promise<void> {
    const { root, compare } = await this.changeRoot(input.itemId)
    const listed = this.layers.listedFile(root, input.path, compare)
    if (!listed) return
    // A compare's reads are its own: the checkout's are kept only for what its work changes.
    if (compare) this.layers.markCompare(root, compare, listed.path, listed.blob)
    else await this.options.reads?.mark(root, listed.path, listed.blob)
  }

  /** The files a selection of layers changed as one range (see `companions.changeRange`). */
  async changeRange(input: {
    readonly itemId: string
    readonly layers: readonly string[]
  }): Promise<ChangeRange> {
    const { root, compare } = await this.changeRoot(input.itemId)
    const read = await this.layers.range(root, input.layers, compare)
    if (!read.ok) throw new Error(read.reason)
    return read.range
  }

  private read(
    item: ItemRecord,
    reveal: boolean,
    live: PlanText | undefined,
  ): Promise<ItemContent> {
    if (item.kind === "changes") return this.readChange(item)
    if (item.kind === "shells") return this.readShells(item)
    const cue = this.cues.get(item.id)
    const cued = cue?.version === item.version ? cue : undefined
    if (item.kind === "page") {
      const scroll = cued?.scroll
      return Promise.resolve({
        state: "ready",
        // Each show is content of its own.
        stamp: hashOf(`${item.version} ${item.url ?? ""}`),
        content: {
          kind: "page",
          url: item.url ?? "",
          shown: item.version,
          ...(scroll !== undefined && { scroll }),
        },
      })
    }
    if (item.kind === "plan") return loadPlan(item, live)
    if (item.kind === "video" || item.kind === "audio")
      return loadPlayed(item, reveal, { shown: item.version, at: cued?.at }, this.environment())
    if (item.kind === "pdf") return loadPdf(item, reveal, this.environment())
    if (item.kind === "model")
      return discoverModel(item, reveal, this.environment()).then((model) => {
        if (model.content.state === "ready") this.modelFiles.set(modelKey(item.id, reveal), model)
        return model.content
      })
    if (item.kind === "folder")
      return loadFolder(item, "", this.environment()).then(({ content }) => content)
    return this.readFile(item, reveal)
  }

  /**
   * A file as it reads now. A web page's stamp carries those of the files its pane drew it with
   * (a digest of them, as a stamp is short), so a stylesheet saved beside it reads as a change;
   * a Markdown document's, those of the pictures it shows, so a screenshot saved again does.
   */
  private async readFile(item: ItemRecord, reveal: boolean): Promise<ItemContent> {
    const content = await loadFile(item, reveal, this.environment())
    const beside = content.state === "ready" ? await this.pageStamp(item) : ""
    return beside === "" || content.state !== "ready"
      ? content
      : { ...content, stamp: `${content.stamp}|${hashOf(beside)}` }
  }

  private changed(item: ItemRecord): void {
    this.emit(`item:${item.id}`, { type: "item", item: wireItem(item) }, false)
  }

  private removed(item: ItemRecord, window: WindowRecord | undefined): void {
    this.cues.delete(item.id)
    this.modelFiles.delete(modelKey(item.id, false))
    this.modelFiles.delete(modelKey(item.id, true))
    this.pageFiles.delete(item.id)
    this.folderNames.delete(item.id)
    this.folderReads.delete(item.id)
    this.sink?.gone(item)
    for (const reader of this.readers.get(item.id) ?? []) reader.abort()
    this.emit(
      `item:${item.id}`,
      { type: "itemRemoved", itemId: item.id, sessionId: item.sessionId },
      true,
    )
    if (window) this.windowRemoved(window)
  }

  private windowChanged(window: WindowRecord): void {
    this.emit(`window:${window.id}`, { type: "window", window: wireWindow(window) }, false)
  }

  private windowRemoved(window: Pick<WindowRecord, "id" | "sessionId">): void {
    this.emit(
      `window:${window.id}`,
      { type: "windowRemoved", windowId: window.id, sessionId: window.sessionId },
      true,
    )
  }

  private emit(key: string, change: CompanionChange, removal: boolean): void {
    for (const watcher of this.watchers.keys())
      if (removal) watcher.removed(key, change)
      else watcher.changed(key, change)
  }
}
