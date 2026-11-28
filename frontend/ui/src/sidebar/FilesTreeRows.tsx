import type { FileChange, RepoSync } from "@novadeck/core/files"
import { ContextMenu } from "@novadeck/toolkit/ContextMenu"
import { HandleChip } from "@novadeck/toolkit/HandleChip"
import {
  ArrowUpFromLine,
  ChevronRight,
  File,
  FileCode,
  FileJson,
  FileMinus,
  FilePen,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  GitMerge,
  PanelRight,
  type LucideIcon,
} from "lucide-react"
import { useCallback } from "react"

import { dimmedBy } from "./files-agents"
import { asksLook, cardKindOf, lookWords } from "./files-sync"
import {
  expandable,
  fileIconOf,
  indent,
  latestWrite,
  noteIndent,
  trailGone,
  trailLifeMs,
  trailOpacity,
  type Chips as ChipSet,
  type FileIcon,
  type FilesNote,
  type FilesRow,
} from "./files-tree"
import type { Place } from "./files-window"
import { RepoIcon, SyncDot, type SyncCardKind } from "./FilesSync"

const plainIcons: Readonly<Record<FileIcon, LucideIcon>> = {
  code: FileCode,
  json: FileJson,
  text: FileText,
  file: File,
}

const changedIcons: Readonly<Record<FileChange, LucideIcon>> = {
  modified: FilePen,
  added: FilePlus,
  deleted: FileMinus,
}

// The chip under the pointer: an agent's handle on one row.
export type Pointed = { readonly path: string; readonly handle: string }

const noteTexts: Readonly<Record<FilesNote["note"], string>> = {
  failed: "Can't read this folder",
  truncated: "More not shown",
  empty: "Empty",
}

// A quiet line at the end of an open folder that couldn't be read in full.
export const NoteRow = ({ line, place }: { line: FilesNote; place: Place }): React.JSX.Element => (
  <div role="none" className="files-note-row">
    {Array.from({ length: line.depth }, (_, level) => (
      <span
        key={level}
        className="files-guide"
        aria-hidden="true"
        style={{ left: 12 + indent * level }}
      />
    ))}
    <div
      role="treeitem"
      aria-level={line.depth + 1}
      aria-setsize={place.size}
      aria-posinset={place.position}
      aria-disabled="true"
      className="files-note text-caption"
      data-note={line.note}
      title={noteTexts[line.note]}
      style={{ paddingLeft: noteIndent(line.depth) }}
    >
      {noteTexts[line.note]}
    </div>
  </div>
)

// Who worked a row, as the chips on its right: two agents at most, or one where the row is too
// narrow to keep its name whole beside two, the rest folded into a count. Pointing at a chip
// lights that agent across the tree; chips are no tab stops, the row's label names everyone, and
// only the kept or selected agents rank first.
const Chips = ({
  row,
  chips,
  lit,
  onLight,
}: {
  row: FilesRow
  chips: ChipSet
  lit: ReadonlySet<string>
  onLight: (handle: string | undefined) => void
}): React.JSX.Element | null => {
  const { node } = row
  const { shown, more, everyone } = chips
  if (shown.length === 0) return null
  return (
    // The row's own label names everyone who changed it, so the chips stay out of what a
    // screen reader reads, and out of the tree, which holds only treeitems and groups.
    <span className="files-agent-chips" aria-hidden="true">
      {shown.map((handle) => (
        <span
          key={handle}
          className="files-chip"
          data-writing={node.writing.includes(handle)}
          data-lit={lit.has(handle)}
          onPointerEnter={() => onLight(handle)}
          onPointerLeave={() => onLight(undefined)}
        >
          <HandleChip handle={handle} className="handle-plain" />
        </span>
      ))}
      {more > 0 && (
        <span
          className="files-more"
          title={`${everyone.map((handle) => `@${handle}`).join(", ")} · latest first`}
        >
          +{more}
        </span>
      )}
    </span>
  )
}

// A hollow block fading from a file's latest write, by a CSS animation started part-way by a
// negative delay, so nothing renders again as the time passes. It reads the clock when it
// attaches, not while rendering. One too old to show turns invisible but keeps its box, so the
// room a row reserves for it never depends on the time.
const Trail = ({ latest }: { latest: number }): React.JSX.Element => {
  const start = useCallback(
    (element: HTMLSpanElement | null): void => {
      if (!element) return
      const age = Math.max(0, Date.now() - latest)
      element.style.visibility = trailOpacity(age) < trailGone ? "hidden" : ""
      element.style.setProperty("--files-trail-delay", `${-age}ms`)
      element.style.setProperty("--files-trail-life", `${trailLifeMs}ms`)
      element.style.setProperty("--files-trail-opacity", String(trailOpacity(age)))
    },
    [latest],
  )
  return <span ref={start} className="files-trail" aria-hidden="true" />
}

// The marks after a file's name: a block for each agent writing it now, or, once none is, its
// trail. A new write starts the trail over, and so does the panel being shown again: a hidden
// panel's animations restart on display, so the trail is made anew to read its true age.
const Marks = ({
  row,
  shownTimes,
}: {
  row: FilesRow
  shownTimes: number
}): React.JSX.Element | null => {
  const { node } = row
  if (node.folder) return null
  if (node.writing.length > 0)
    return (
      <>
        {node.writing.map((handle) => (
          <span key={handle} className="files-cursor" aria-hidden="true" />
        ))}
      </>
    )
  const latest = latestWrite(node)
  return latest === 0 ? null : <Trail key={`${latest}/${shownTimes}`} latest={latest} />
}

const rowLabel = (row: FilesRow, everyone: readonly string[], sync: RepoSync | undefined): string =>
  [
    row.node.name,
    row.node.kind,
    everyone.map((handle) => `@${handle}`).join(" "),
    sync ? lookWords(sync) : "",
  ]
    .filter(Boolean)
    .join(", ")

// One file or folder of the tree: its twisty, icon and name, the marks of the agents writing it,
// and the chips of who worked it.
export const TreeRow = ({
  row,
  place,
  chips,
  lit,
  selected,
  tabStop,
  pulse,
  shownTimes,
  onActivate,
  onOpenFolder,
  onFocus,
  onLight,
  sync,
  syncOpen,
  dot,
  hidden,
  ring,
  onRang,
  onSync,
}: {
  row: FilesRow
  // Where the row stands among its siblings: the tree draws only some of its rows, and a screen
  // reader learns the rest from this.
  place: Place
  // The chips the row shows, or undefined for none (an open folder names nobody: its files do).
  chips: ChipSet | undefined
  lit: ReadonlySet<string>
  selected: boolean
  // The tree's one Tab stop.
  tabStop: boolean
  pulse: number | undefined
  shownTimes: number
  // A click: opens a file, folds a folder.
  onActivate: (row: FilesRow) => void
  // Opens a folder row in the pane; absent where the backend can't.
  onOpenFolder: ((row: FilesRow) => void) | undefined
  onFocus: (path: string) => void
  onLight: (pointed: Pointed | undefined) => void
  // The git repository this folder is, with how it stands against its origin's main.
  sync?: RepoSync | undefined
  // The card that hangs off this row now.
  syncOpen?: SyncCardKind | undefined
  // The attention dot on its icon: its repository asks a look the person hasn't taken, or, closed,
  // it hides a repository that does. `ring` flares it as it arrives, and `onRang` says it played.
  dot?: boolean
  // The dot is one a closed folder hides, not its own repository's.
  hidden?: boolean
  ring?: boolean
  onRang?: () => void
  // Its row was pressed while its repository asks a look, or its menu asked: its card opens.
  onSync?: ((repo: RepoSync, kind: SyncCardKind, anchor: HTMLElement) => void) | undefined
}): React.JSX.Element => {
  const { node, depth, open } = row
  const fileIcon = node.kind ? changedIcons[node.kind] : plainIcons[fileIconOf(node.name)]
  const Icon = node.folder ? (open ? FolderOpen : Folder) : fileIcon
  const everyone = chips?.everyone ?? []
  const branch = expandable(node)
  const openable = node.folder && onOpenFolder !== undefined
  // While its repository's icon shows, the whole row opens its card (a small icon is a hard
  // target), and only the twisty folds it.
  const opens = sync && onSync && asksLook(sync) && !hidden ? cardKindOf(sync) : undefined
  const line = (
    <div
      role="none"
      className="item files-row"
      data-kind={node.kind}
      data-folder={node.folder}
      data-ignored={node.ignored}
      data-dim={dimmedBy(node, lit)}
      data-pulse={pulse === undefined ? undefined : pulse % 2 === 1 ? "a" : "b"}
      data-selected={selected}
      data-pointed={syncOpen !== undefined || undefined}
      // Focus anywhere in the row, the pane button too, keeps the row drawn.
      onFocus={() => onFocus(node.path)}
    >
      {Array.from({ length: depth }, (_, level) => (
        <span
          key={level}
          className="files-guide"
          aria-hidden="true"
          style={{ left: 12 + indent * level }}
        />
      ))}
      <button
        type="button"
        role="treeitem"
        className="files-row-select"
        style={{ paddingLeft: 6 + indent * depth }}
        aria-level={depth + 1}
        aria-setsize={place.size}
        aria-posinset={place.position}
        data-path={node.path}
        tabIndex={tabStop ? 0 : -1}
        aria-expanded={branch ? open : undefined}
        aria-selected={node.folder ? undefined : selected}
        aria-label={rowLabel(row, everyone, sync)}
        aria-haspopup={opens === undefined ? undefined : "dialog"}
        onClick={(event) => {
          if (sync && onSync && opens !== undefined) {
            // A double click's second click is no second press: the card stays open.
            if (event.detail > 1) return
            const icon = event.currentTarget.querySelector<HTMLElement>("[data-sync-mark]")
            onSync(sync, opens, icon ?? event.currentTarget)
          }
          // A double click's second click doesn't open the file again.
          else if (node.folder || event.detail <= 1) onActivate(row)
        }}
      >
        <span
          className="files-twisty"
          aria-hidden="true"
          data-folds={(opens !== undefined && branch) || undefined}
          onClick={(event) => {
            if (opens === undefined) return
            event.stopPropagation()
            if (branch) onActivate(row)
          }}
        >
          {branch && <ChevronRight size={12} strokeWidth={1.5} data-open={open} />}
        </span>
        {sync && opens !== undefined ? (
          <RepoIcon repo={sync}>
            <Icon size={14} strokeWidth={1.5} />
            {dot && <SyncDot ring={ring ?? false} {...(onRang && { onRang })} />}
          </RepoIcon>
        ) : (
          <span className="files-icon" aria-hidden="true">
            <Icon size={14} strokeWidth={1.5} />
            {dot && <SyncDot ring={ring ?? false} {...(onRang && { onRang })} />}
          </span>
        )}
        <span className="files-name text-body">{node.name}</span>
        <Marks row={row} shownTimes={shownTimes} />
      </button>
      {chips?.shown.length ? (
        <span className="files-chips text-caption" aria-hidden="true">
          {chips && (
            <Chips
              row={row}
              chips={chips}
              lit={lit}
              onLight={(handle) =>
                onLight(handle === undefined ? undefined : { path: node.path, handle })
              }
            />
          )}
        </span>
      ) : null}
    </div>
  )
  // What the row's menu offers, the only way in for pointers and keyboards alike: the pane (a
  // folder unfolds in the tree on a click), and its repository's card.
  const kind = sync ? cardKindOf(sync) : undefined
  const items = [
    ...(openable
      ? [
          {
            value: "open-in-pane",
            label: "Open in the pane",
            icon: <PanelRight size={14} strokeWidth={1.75} aria-hidden />,
            onSelect: () => onOpenFolder(row),
          },
        ]
      : []),
    ...(sync && onSync && kind !== undefined
      ? [
          {
            value: `sync-${kind}`,
            label:
              kind === "new"
                ? "See what came in"
                : kind === "behind"
                  ? "See what is behind"
                  : sync.behind
                    ? "See what is behind and to push"
                    : "See what isn't on origin",
            icon:
              kind === "ahead" ? (
                <ArrowUpFromLine size={14} strokeWidth={1.75} aria-hidden />
              ) : (
                <GitMerge size={14} strokeWidth={1.75} aria-hidden />
              ),
            onSelect: () =>
              onSync(
                sync,
                kind,
                document.querySelector<HTMLElement>(
                  `[data-sync-mark="${CSS.escape(sync.path)}"]`,
                ) ??
                  document.querySelector<HTMLElement>(
                    `.files-row-select[data-path="${CSS.escape(sync.path)}"]`,
                  ) ??
                  document.body,
              ),
          },
        ]
      : []),
  ]
  return items.length > 0 ? (
    <ContextMenu label={`${node.name} actions`} trigger={line} items={items} />
  ) : (
    line
  )
}
