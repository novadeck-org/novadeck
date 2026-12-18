import { pageKey } from "./items/pages"
import type { CompanionWindowMeta, WorkspaceTarget } from "./types"

// What agents put in front of the person beside their terminals: the plans they write,
// and images, project files and preview-browser pages they show. A backend reports
// them; each terminal's companion pane presents them. The content-preview demo
// implements this with sample agents; a runner reports the same from the agents' own
// files and hooks, and from what they present through Novadeck's MCP server.

// The kinds an agent shows (with `show`) or the person attaches: each points at a file, a
// page or a change. A video or a recording (`audio`) is a file played rather than read, and a
// PDF one drawn page by page, and a 3D model (`model`) one drawn in the round. A folder is
// listed, read-only, as a grid or a list. A plan is the one kind an agent writes rather than shows.
export type ShownKind =
  | "image"
  | "video"
  | "audio"
  | "pdf"
  | "model"
  | "file"
  | "folder"
  | "page"
  | "changes"

// What an agent showed or the person attached, as the backend keeps it: a pointer to a
// file or page, never a copy, held by exactly one terminal's bar or one undocked window.
// Its content loads when something shows it, so it shows what the file holds now.

// An item's id, as its backend names it: stable across restarts and unique in the app.
export type ItemId = string & { readonly __item: unique symbol }

export const itemIdOf = (id: string): ItemId => id as ItemId

// Who holds the item: a terminal's bar, or a window of its own.
export type ItemHolder = { readonly terminalId: string } | { readonly windowId: string }

// `newer` is a kind a newer Novadeck's runner shows that this one doesn't know: it keeps its
// tab and place, saying it needs a newer Novadeck to show it.
export type ItemKind = ShownKind | "plan" | "shells" | "newer"

export type Item = {
  readonly id: ItemId
  readonly holder: ItemHolder
  readonly kind: ItemKind
  readonly name: string
  readonly detail: string
  // A file's or plan's path, or the page's address.
  readonly path: string | null
  readonly url: string | null
  // The lines it points at, numbered from 1.
  readonly lines: { readonly from: number; readonly to: number } | null
  // A file that may hold secrets: shown only when the person picks it.
  readonly secret: boolean
  // Shown by an agent, or attached by the person.
  readonly by: "agent" | "person"
  // The terminal it was shown from, which a window docks back into; null for a file the
  // person opened in their project window, which came from no terminal.
  readonly from: { readonly terminalId: string; readonly handle: string } | null
  // Counts its shows; a higher version is something shown again.
  readonly version: number
  // The person asked to see it: it opens rather than waits.
  readonly openAsked: boolean
  readonly shownAt: number
  // A plan's agent, by the name the person knows it by, whose plan it is, and whether
  // it's a file or text in the agent's own conversation, which `path` then names.
  readonly plan: {
    readonly agent: string
    readonly role: "root" | "subagent"
    readonly source: "file" | "text"
  } | null
}

export const isOnBar = (
  item: Item,
  terminalId: string,
): item is Item & { readonly holder: { readonly terminalId: string } } =>
  "terminalId" in item.holder && item.holder.terminalId === terminalId

// The file the person can open for it, where it has one of its own: a text plan's path
// is its agent's conversation record, which isn't the plan.
export const pathOf = (item: Pick<Item, "path" | "plan">): string | null =>
  item.plan?.source === "text" ? null : item.path

export const windowOfItem = (item: Item): string | undefined =>
  "windowId" in item.holder ? item.holder.windowId : undefined

// What each kind of item means as data, apart from how it looks. A new kind adds its line.
type KindRule = {
  // What the kind points at, so showing the same thing again finds it: a file by its path, a
  // page by the runner's own key for its address, a change by its repository's folder. A
  // plan or a terminal's shells have none here: which agent's slot they fill is the backend's
  // to know.
  readonly pointer: "none" | "file" | "page" | "changes"
  // How long the pane follows its content: a plan is followed whether shown or not, anything
  // else only while something shows it.
  readonly follow: "always" | "shown"
  // What closing one does on its own terminal's bar: a plan hides until it's rewritten, and
  // the shells until a new one starts; anything else is gone.
  readonly close: "hide" | "remove"
}

export const kindRules: Record<ItemKind, KindRule> = {
  image: { pointer: "file", follow: "shown", close: "remove" },
  video: { pointer: "file", follow: "shown", close: "remove" },
  audio: { pointer: "file", follow: "shown", close: "remove" },
  pdf: { pointer: "file", follow: "shown", close: "remove" },
  model: { pointer: "file", follow: "shown", close: "remove" },
  file: { pointer: "file", follow: "shown", close: "remove" },
  // Followed whether shown or not: files landing in a folder behind another tab make it new.
  folder: { pointer: "file", follow: "always", close: "remove" },
  page: { pointer: "page", follow: "shown", close: "remove" },
  changes: { pointer: "changes", follow: "shown", close: "remove" },
  plan: { pointer: "none", follow: "always", close: "hide" },
  shells: { pointer: "none", follow: "shown", close: "hide" },
  newer: { pointer: "none", follow: "shown", close: "remove" },
}

type Pointer = Pick<Item, "kind" | "path" | "url">

// What a file, page or change item points at, so showing the same thing again finds it: a
// page by the runner's own key for it, a change by its folder.
export const pointerOf = (item: Pointer): string | null => {
  switch (kindRules[item.kind].pointer) {
    case "none":
      return null
    case "page":
      return `page:${pageKey(item.url ?? "")}`
    case "file":
      return `file:${item.path}`
    case "changes":
      return `changes:${item.path}`
  }
}

export const samePointer = (a: Pointer, b: Pointer): boolean => {
  const pointer = pointerOf(a)
  return pointer !== null && pointer === pointerOf(b)
}

// The item on terminal `terminalId`'s own bar that points where `pointer` does, which an
// agent showing it again updates rather than adding another.
export const ownItemWith = (
  items: readonly Item[],
  terminalId: string,
  pointer: Pointer,
): Item | undefined => items.find((item) => isOnBar(item, terminalId) && samePointer(item, pointer))

// What terminal `terminalId`'s agent showed that points where `pointer` does, which it
// updates by showing it again: the item on its own bar, else the latest it showed that
// the person moved into a window or onto another bar.
export const shownItemWith = (
  items: readonly Item[],
  terminalId: string,
  pointer: Pointer,
): Item | undefined =>
  ownItemWith(items, terminalId, pointer) ??
  items
    .toSorted((a, b) => a.shownAt - b.shownAt)
    .findLast(
      (item) =>
        item.by === "agent" && item.from?.terminalId === terminalId && samePointer(item, pointer),
    )

// What an item holds as it loads, from the file or page it points at now.

// An image the page can load directly, or one read in stamped parts for a larger PNG
// or a JPEG XR picture the page needs to decode first.
export type ImageContent =
  | { readonly kind: "image"; readonly src: string }
  | { readonly kind: "image"; readonly mime: "image/png" | "image/jxr"; readonly size: number }

// A video, played from its bytes, which `Companions.part` reads in parts while the file is
// as `stamp` (its content's) names it: its format as a MIME type and its size in bytes.
// `shown` counts the agent's shows of it, as its item's version: each later one that gives
// `at` starts it from that second.
export type VideoContent = {
  readonly kind: "video"
  readonly mime: string
  readonly size: number
  readonly shown: number
  readonly at?: number | undefined
}

// A recording (`.mp3`, `.wav`…), played as a video is, with nothing to see: the same facts.
export type AudioContent = Omit<VideoContent, "kind"> & { readonly kind: "audio" }

// A PDF, drawn from its bytes, which `Companions.part` reads in parts while the file is as
// `stamp` (its content's) names it, as a video's: its size in bytes.
export type PdfContent = { readonly kind: "pdf"; readonly size: number }

// The formats of 3D model the pane draws, by the file's extension.
export type ModelFormat = "glb" | "gltf" | "stl" | "obj" | "ply" | "3mf"

// Why a file a model names isn't read with it: an address of its own (`external`), a path out
// of the model's folder (`outside`), or as a part's.
export type ModelRefusal =
  | "external"
  | "outside"
  | "missing"
  | "not-a-file"
  | "secret"
  | "too-large"
  | "unreadable"

// A 3D model, drawn from its bytes, read in parts as a PDF's are, with the files beside it it
// names (a glTF's buffers and textures, an OBJ's materials): each it reads, by its name as the
// model writes it, which `Companions.part` reads as its own stamp names it, and each it doesn't
// with why.
export type ModelContent = {
  readonly kind: "model"
  readonly format: ModelFormat
  readonly size: number
  readonly files: readonly {
    readonly name: string
    readonly size: number
    readonly stamp: string
  }[]
  readonly refused: readonly { readonly name: string; readonly reason: ModelRefusal }[]
}

// One entry of a folder's listing, as the runner lists it (see the protocol's `folderEntry`):
// `children` counts what a folder holds, `secret` entries are named and never opened, a `link`
// leaves the folder and is never entered, and `stamp` names a file as `Companions.part` reads it.
export type FolderEntry = {
  readonly name: string
  readonly kind: "folder" | "image" | "video" | "audio" | "pdf" | "model" | "text" | "other"
  readonly size: number
  readonly modifiedAt: number
  readonly children: number | null
  readonly secret: boolean
  readonly link: boolean
  // A link that stays inside the top (listed as its target), or what is no regular file: neither
  // is a file of its own to step to.
  readonly linked?: true | undefined
  readonly plain?: false | undefined
  readonly stamp: string
}

// A folder's listing: the folder `within` its top (the one the item points at; "" is the top,
// "/" between names), at most what the runner lists of its `total` entries (`truncated` otherwise).
export type FolderContent = {
  readonly kind: "folder"
  readonly path: string
  readonly within: string
  readonly entries: readonly FolderEntry[]
  readonly total: number
  readonly truncated: boolean
}

// A part of an item's file, from the offset asked for (fewer bytes at its end, none past it);
// `changed` when the file is no longer as the stamp named it, so it's read again from its new
// content; or why it can't be read now.
export type FilePart =
  | { readonly state: "part"; readonly bytes: Uint8Array<ArrayBuffer> }
  | { readonly state: "changed" }
  | {
      readonly state: "unavailable"
      readonly reason: "missing" | "unreadable" | "not-a-file" | "too-large" | "secret"
    }

// A text file, with the lines it pointed at. `firstLine` numbers the first of `lines`.
export type FileContent = {
  readonly kind: "file"
  readonly path: string
  readonly firstLine: number
  readonly lines: readonly string[]
  readonly from: number
  readonly to: number
  // How many lines the file has, once it was read to its end.
  readonly total: number | null
  // The file is long, so only its start was read.
  readonly truncated: boolean
  // The lines it pointed at ran past the file's end, which they now stop at.
  readonly clamped: boolean
}

// A web page, by its http(s) address. `live` when the app can load it in the
// pane, as the desktop app does; otherwise it shows as a link to open in the browser,
// with its `snapshot` image when the backend has one. `shown` counts the agent's shows of
// it, as its item's version: each later one loads it afresh, and brings `scroll`, a CSS
// selector the show gave, into view.
export type PageContent = {
  readonly kind: "page"
  readonly url: string
  readonly shown: number
  readonly scroll?: string
  readonly live: boolean
  readonly snapshot?: string
  // The machine whose own loopback serves it (localhost there), by its word, where that isn't
  // this computer: this computer can't open it, so it doesn't load and isn't offered to open.
  readonly servedOn?: string
}

// One file a layer of a change changed: how, and by how many lines. Lines that differ from
// their old ones by whitespace only are no change: `reindented` counts them apart. A `binary`
// file, or one that may hold secrets (`secret`), is listed by name; its content is never read.
export type ChangedFile = {
  readonly path: string
  readonly oldPath: string | null
  readonly status: "added" | "modified" | "deleted" | "renamed"
  readonly added: number
  readonly removed: number
  readonly reindented: number
  readonly binary: boolean
  readonly secret: boolean
}

// The id of the layer holding the work not committed yet; a commit's is its hash.
export const uncommittedLayer = "uncommitted"

// One layer of a change: a commit since the checkout's merge base with main, or the work not
// committed yet (`time` null). Its files up to the backend's bounds, `truncated` when more
// changed; `added` and `removed` count all of them.
export type ChangeLayer = {
  readonly id: string
  readonly kind: "commit" | "uncommitted"
  readonly subject: string
  readonly time: number | null
  readonly added: number
  readonly removed: number
  readonly files: readonly ChangedFile[]
  readonly truncated: boolean
  // A merge shown against its first parent (the backend's git can't merge in memory): what it
  // brought in from main shows as its work.
  readonly firstParent?: boolean | undefined
}

// A file's diff as hunks of lines. A hunk's line numbers count from its `oldStart` and
// `newStart`.
export type DiffHunk = {
  readonly oldStart: number
  readonly oldCount: number
  readonly newStart: number
  readonly newCount: number
  readonly lines: readonly {
    readonly kind: "context" | "add" | "remove"
    readonly text: string
  }[]
}

// One file as the layers selected changed it: one run, from the oldest layer's parent to the
// newest layer (`null` where the selection did not change it). A run has the diff (no hunks where it is `big`, past the backend's
// bounds, or the file is binary or may hold secrets) and the text of the file on each side of
// the range, null where it doesn't exist or isn't sent.
export type ChangeFileRun = {
  readonly layers: readonly string[]
  readonly file: ChangedFile
  readonly big: boolean
  // Its name is no valid text, so git can't be asked for it.
  readonly badName: boolean
  readonly hunks: readonly DiffHunk[]
  readonly before: string | null
  readonly after: string | null
}
export type ChangeFileDiff = { readonly run: ChangeFileRun | null }

// The files a selection of layers changed as one range, as git lists them from its start to its
// end: its own counts, not its layers' added up.
export type ChangeRange = { readonly files: readonly ChangedFile[]; readonly truncated: boolean }

// An agent's whole change: a checkout measured against its main branch (`base` names it, or
// is HEAD where there is none), as layers, newest first: the work not committed yet, then each
// commit since the merge base. Each layer lists the files it changed, not their diffs, which
// `Companions.changeFile` reads. `truncated` when the backend cut layers or files. `root` is
// the repository's folder, which the paths are from. `read` names the files of `files` the
// person read (`Companions.changeRead`) that are as they were then.
export type ChangesContent = {
  readonly kind: "changes"
  readonly root: string
  readonly base: string
  // The ref a compare an agent showed measures against `base`; absent for a checkout's own
  // change, which is its work against main.
  readonly head?: string | undefined
  readonly layers: readonly ChangeLayer[]
  // The files the change as a whole differs from main by, as git lists the range from main to
  // the newest layer: its own counts, not its layers' added up.
  readonly files: readonly ChangedFile[]
  readonly read: readonly string[]
  readonly truncated: boolean
}

export type ShownContent =
  | ImageContent
  | VideoContent
  | AudioContent
  | PdfContent
  | ModelContent
  | FolderContent
  | FileContent
  | PageContent
  | ChangesContent

// How a background shell's output stands: its last `lines` (numbered from `firstLine`) of
// `total` read; `none` where its harness writes it nowhere Novadeck can read; `unreadable`
// where its file is there and Novadeck can't read it now; `gone` where its file was there and
// no longer is.
export type ShellOutput =
  | {
      readonly state: "ready"
      readonly firstLine: number
      readonly lines: readonly string[]
      readonly total: number
    }
  | { readonly state: "none" }
  | { readonly state: "unreadable" }
  | { readonly state: "gone" }

// One background shell of a terminal's agent, as the shells item shows it: `since` and the
// `exit` (when, and with which code, null where it was stopped) are epoch milliseconds.
export type ShellEntry = {
  readonly id: string
  readonly command: string
  readonly since: number
  readonly exit: { readonly at: number; readonly code: number | null } | null
  readonly output: ShellOutput
}

// The background shells of the agent in an item's terminal, with the end of each one's output.
// `agent` is the name the person knows the agent by.
export type ShellsContent = {
  readonly kind: "shells"
  readonly agent: string
  readonly shells: readonly ShellEntry[]
}

// A plan's text as it stands. `writable` when `save` can write it: a plan that lives only
// in the agent's messages, or a backend that can't write plans yet, leaves it read-only.
// `skill` when Novadeck's skill is installed for its agent, which tells the agent to
// re-read the plan before acting on it and apply the notes left in it.
export type PlanContent = {
  readonly kind: "plan"
  readonly text: string
  // The backend sent only the start of a very long plan.
  readonly truncated: boolean
  readonly writable: boolean
  readonly skill: boolean
}

// Why an item can't show: its file is gone or can't be read, is no file, is too large or
// isn't text, may hold secrets and wasn't asked for, or its plan is gone; or what it holds is
// of a kind a newer Novadeck shows and this one doesn't know (`newer`).
export type UnavailableReason =
  | "missing"
  | "unreadable"
  | "not-a-file"
  | "too-large"
  | "binary"
  | "secret"
  | "gone"
  | "newer"

// What an item holds now. `stamp` names this exact content: it changes whenever the
// content does, and a plan's edit says which stamp it was made on. `size` is in bytes,
// where the backend knows it.
export type ItemContent =
  | {
      readonly state: "ready"
      readonly stamp: string
      readonly content: ShownContent | PlanContent | ShellsContent
    }
  | {
      readonly state: "unavailable"
      readonly reason: UnavailableReason
      readonly size: number | null
    }

// A plan as one stamp has it.
export type PlanVersion = { readonly stamp: string; readonly plan: PlanContent }

export const planVersionOf = (content: ItemContent): PlanVersion | undefined =>
  content.state === "ready" && content.content.kind === "plan"
    ? { stamp: content.stamp, plan: content.content }
    : undefined

// Saving an edit: the plan's new stamp, or, when the file changed since the stamp the
// edit was made on, the plan as it now stands, to merge the edit into.
export type PlanSaved =
  | { readonly saved: true; readonly stamp: string }
  | { readonly saved: false; readonly current: PlanVersion }

// Why a plan can't be written, which saving it again won't change until the plan or its
// folder does: its file is gone, Novadeck may not write in its folder or file, it lives in
// an agent's messages, it is past what Novadeck writes, or the item is no plan.
export type PlanUnwritableReason =
  | "gone"
  | "folder"
  | "transcript"
  | "too-large"
  | "not-a-plan"
  | "outside"

// What `save` rejects with when the plan can't be written for good. Any other rejection
// is a failure that may pass, which the pane tries again.
export class PlanUnwritableError extends Error {
  constructor(readonly reason: PlanUnwritableReason) {
    super(`The plan can't be written: ${reason}`)
    this.name = "PlanUnwritableError"
  }
}

// What went wrong on a live page, as the pane saw it: an error the page logged or threw,
// with the script and line it came from; a request of the page's own origin answered with an
// HTTP error `status` (0 for no answer), the page itself being `what: "page"`; or a load that
// failed outright.
export type PageTrouble =
  | {
      readonly kind: "error"
      readonly text: string
      readonly source: string
      readonly line: number
    }
  | {
      readonly kind: "request"
      readonly url: string
      readonly status: number
      readonly what: string
    }
  | { readonly kind: "load"; readonly text: string }

// How many troubles one `trouble` call carries at most.
export const pageTroublesPerCall = 20

// Where the items' content comes from. The items themselves reach the workspace store
// as the backend's seed and actions, like terminals.
// A folder a typed path may be: written as the person typed its parent, so it completes the text;
// its absolute path through links (`real`), as a folder item showing it holds it; how many entries
// it holds (`count`, and `more` when it holds more than were counted); whether a folder item shows
// it.
export type FolderMatch = {
  readonly path: string
  readonly real: string
  readonly count: number
  readonly more: boolean
  readonly open: boolean
}

// A folder outside the project that an agent wrote a file in, as it is told in a path field's
// suggestions: absolute, or led by `~`, with its absolute path through links (`real`, as
// `FolderMatch`'s), the terminal's handle, the harness's name and when.
export type WroteFolder = {
  readonly path: string
  readonly real: string
  readonly handle: string
  readonly harness: string
  readonly at: number
}

export type OpenInFileManager = (path: string, kind: "file" | "folder") => Promise<boolean>

export type Companions = {
  // Only for items on the desktop app's own computer. A linked machine's paths belong there.
  readonly fileManager?: (target: WorkspaceTarget) => OpenInFileManager | undefined
  // Reports what the item holds now, then again whenever that changes, until stopped.
  // One that may hold secrets reports `secret` unless `reveal` is the path the item points at:
  // the person's yes is to a file, not to whatever the item is pointed at when it's heard. A
  // folder item lists the folder `within` names, from its top (absent: the top).
  readonly follow: (
    target: WorkspaceTarget,
    itemId: ItemId,
    options: { readonly reveal: string | undefined; readonly within?: string | undefined },
    on: (content: ItemContent) => void,
  ) => () => void
  // One file of a changes item as a selection of its layers (ids) changed it, read when asked
  // for: see `ChangeFileDiff`. Rejects where the item or its repository is gone. Absent where
  // the backend can't: a change then lists its layers and files, but opens none.
  readonly changeFile?: (
    target: WorkspaceTarget,
    itemId: ItemId,
    path: string,
    layers: readonly string[],
  ) => Promise<ChangeFileDiff>
  // The files a selection of a changes item's layers changed as one range, with its own counts:
  // what the pane lists for a range of two or more layers. Absent where the backend can't, with
  // `changeFile`.
  readonly changeRange?: (
    target: WorkspaceTarget,
    itemId: ItemId,
    layers: readonly string[],
  ) => Promise<ChangeRange>
  // The person read a file of a changes item: its content names it in `read` until the file
  // changes again. Absent where the backend can't keep it: the pane then grays it for as
  // long as the content stays as it was.
  readonly changeRead?: (target: WorkspaceTarget, itemId: ItemId, path: string) => Promise<void>
  // An item's file from `offset`, for a kind read in parts (a video, a recording), while it
  // is as `stamp` names it (see `FilePart`). One
  // that may hold secrets is `secret` unless `reveal` is the path the item points at, as in
  // `follow`. With `file`, a model's, it is that file beside it, one its content lists, as its
  // own stamp names it, never shown when it may hold secrets; for an HTML file's (a web page's) item
  // it is a file beside the page by its name from the page's folder (a style, picture or font),
  // read as it is now. Rejects where the item is gone or
  // of a kind not read in parts. Absent where the backend can't: a video, a recording, a PDF or
  // a model then says it can't be shown here.
  readonly part?: (
    target: WorkspaceTarget,
    itemId: ItemId,
    part: {
      readonly stamp: string
      readonly offset: number
      readonly reveal: string | undefined
      readonly file?: string | undefined
      // A folder item's file, by its path from the folder's top, with the stamp its listing gave.
      readonly path?: string | undefined
    },
  ) => Promise<FilePart>
  // Attaches a file or a folder the person picked to a terminal's bar, by an absolute path, as
  // an agent's show of it would: it opens there, in its kind's group. Resolves with the item;
  // rejects when the path can't be shown. Absent where the backend can't.
  readonly attach?: (target: WorkspaceTarget, terminalId: string, path: string) => Promise<Item>
  // The folders a path being typed may be, by name, for a terminal (`path` is led by `~`, absolute,
  // or from the terminal's directory): see `FolderMatch`. Absent where the backend can't.
  readonly folders?: (
    target: WorkspaceTarget,
    terminalId: string,
    path: string,
  ) => Promise<readonly FolderMatch[]>
  // The folders outside the project that a terminal's session's agents wrote a file in, the latest
  // first: see `WroteFolder`. Absent where the backend can't.
  readonly wroteTo?: (
    target: WorkspaceTarget,
    terminalId: string,
  ) => Promise<readonly WroteFolder[]>
  // Points a file's item at another file of its own kind, by an absolute path, as stepping
  // through a folder's files does: the same item, holder and id, shown again. Resolves with
  // the item; rejects when the path is no file of that kind. Absent where the backend can't.
  readonly repoint?: (target: WorkspaceTarget, itemId: ItemId, path: string) => Promise<Item>
  // Writes the person's edit to the plan, unless it changed since `basedOn`. Rejects with
  // a `PlanUnwritableError` when the plan can't be written at all.
  readonly save: (
    target: WorkspaceTarget,
    itemId: ItemId,
    text: string,
    basedOn: string,
  ) => Promise<PlanSaved>
  // Tells what went wrong on a live page, which the item's show `shown` (its `version`)
  // loaded, so the agent that showed it can hear. Best effort: it never fails, and a
  // backend that can't tell anyone does nothing. At most `pageTroublesPerCall` at a time.
  readonly trouble: (
    target: WorkspaceTarget,
    itemId: ItemId,
    shown: number,
    troubles: readonly PageTrouble[],
  ) => void
  // Opens a file in the session's project window, by a path from the project's folder or
  // absolute: the item the window holds is pointed at it, or, when the session has none,
  // the window is made under `windowId`. Resolves with the item and its window as they now
  // are; rejects when the path is no file it can open. Absent where the backend can't.
  readonly openInProject?: (
    target: WorkspaceTarget,
    path: string,
    windowId: string,
  ) => Promise<{ readonly item: Item; readonly window: CompanionWindowMeta }>
  // A picture of what a live page shows now, by its view's web contents id, no wider than
  // `width` device pixels, which the pane shows in its place while the person isn't at it;
  // undefined when there's none to take. Absent where pages don't load live, or the app
  // can't picture them: they stay live.
  readonly picture?: (
    page: number,
    width?: number,
    forLook?: boolean,
  ) => Promise<string | undefined>
  // Makes a live page's view act as a phone's, by its web contents id, or as itself again:
  // touched, with a phone's screen and browser; false when it can't. Absent where pages
  // don't load live, or the app can't: a page at a phone's size is then only as narrow.
  readonly phone?: (page: number, phone: boolean) => Promise<boolean>
  // Zooms a live page's view, by its web contents id, by a factor of the app's own zoom, as
  // its viewer zooms it out to fit; false when it can't. Absent where pages don't load live.
  readonly zoom?: (page: number, factor: number) => Promise<boolean>
}

// Items with nothing to show, for a backend whose terminals have only their messages
// in the pane.
export const emptyCompanions = (): Companions => ({
  follow: () => () => {},
  save: () => Promise.reject(new Error("There are no plans")),
  trouble: () => {},
})

// A note as Novadeck writes it into the plan: an HTML comment, invisible once rendered,
// marked for the agent's skill to find.
export const noteOpen = "<!-- novadeck: "
export const noteClose = " -->"

export const notePattern = /<!-- novadeck: (.*?) -->/g

export const notesIn = (text: string): number => [...text.matchAll(notePattern)].length

// A note's text as the comment around it allows: one line, and no `-->`, which would
// end the comment early and spill the rest of the note into the plan.
export const noteSafe = (text: string): string => {
  let safe = text.replace(/\s*\n\s*/g, " ")
  while (safe.includes("-->")) safe = safe.replaceAll("-->", "->")
  return safe
}
