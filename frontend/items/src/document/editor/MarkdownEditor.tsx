import { createKept, type Kept, type ViewerState } from "@novadeck/viewers"
import {
  loadPictures,
  mountMarkdown,
  samePictures,
  type ClassedRange,
  type MarkdownContent,
  type MarkdownOptions,
  type Pictures,
} from "@novadeck/viewers/markdown"
import { useViewer } from "@novadeck/viewers/react"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"

// What the reader can ask of the editor.
export type MarkdownEditorHandle = { readonly jumpTo: (at: number) => void }

// What a document's editor held when it closed, so the next one for that document, as a
// view switch or a tab Focus no longer keeps builds it again, opens as it was left: the
// parsed text, its undo history and selection, and where it was scrolled. One store for
// every plan, by the item showing it; a kind may keep its own (`kept`), as files do.
const savedEditors = createKept<ViewerState>(12)

const none: readonly ClassedRange[] = []
const plain: NonNullable<MarkdownOptions["extensions"]> = []
const ignore = (): void => {}

// Where a document's pictures come from: `read` gives one by its name (a path from the
// document's folder, or absolute), undefined where it can't, and each new `loaded`, as the file
// loaded again, reads them again, as one may have been saved since.
export type PictureSource = {
  readonly read: (name: string, signal: AbortSignal) => Promise<Uint8Array<ArrayBuffer> | undefined>
  readonly loaded: object
}

// The pictures before the first reading is in: each shows faintly, as one still read.
const unread: Pictures = new Map()

// The pictures `text` shows, read from `source` as the text and the source change: none to show
// without a source, and none read yet until the first reading is in. A reading that comes out
// the same as the one before keeps it, so nothing draws again.
const usePictures = (text: string, source: PictureSource | undefined): Pictures | undefined => {
  const [read, setRead] = useState<Pictures>()
  useEffect(() => {
    if (!source) return
    const stop = new AbortController()
    void loadPictures({
      text,
      read: (name) => source.read(name, stop.signal),
      signal: stop.signal,
    }).then((pictures) => {
      if (!pictures || stop.signal.aborted) return
      setRead((now) => (samePictures(now, pictures) ? now : pictures))
    })
    return () => stop.abort()
  }, [text, source])
  if (!source) return undefined
  return read ?? unread
}

// What a document's editor is given. `text` is the document; the person's edits go out
// through `onEdit`, and outside changes come in as changes to it. `id` names the document,
// whose editor opens again as the last one for it was left. What a kind adds to a
// document, as a plan its notes, comes in as `extensions`, which it loads with its editor.
export type MarkdownEditorProps = {
  id: string
  text: string
  // How the editable text reads to assistive technology.
  label: string
  // Classes on lines, which edits move along with the text.
  ranges?: readonly ClassedRange[]
  extensions?: MarkdownOptions["extensions"]
  // The text, and the ranges moved along with the edit.
  onEdit?: (text: string, ranges: readonly ClassedRange[]) => void
  onReady: (handle: MarkdownEditorHandle) => void
  onClose?: () => void
  // The document can't be written: it reads, and takes no edits.
  readOnly?: boolean
  // Where its editor is kept as it closes, by `id`: the plans' store unless given.
  kept?: Kept<ViewerState>
  // Where the pictures it shows are read from: without it, they read as the text writes them.
  pictures?: PictureSource | undefined
  // Opens a file the document links to, by its name (a path from the document's folder, or
  // absolute): without it, such a link reads as its words.
  onOpenFile?: ((name: string) => void) | undefined
}

// A Markdown document, formatted where it's read: edited there, or read-only. It loads
// lazily (see ../MarkdownDocument.tsx), CodeMirror with it.
export const MarkdownEditor = ({
  id,
  text,
  label,
  ranges = none,
  extensions = plain,
  onEdit = ignore,
  onReady,
  onClose = ignore,
  readOnly = false,
  kept = savedEditors,
  pictures: source,
  onOpenFile,
}: MarkdownEditorProps): React.JSX.Element => {
  // The latest props, for the viewer's callbacks, which outlive a render.
  const latest = useRef({ onEdit, onReady, onClose, onOpenFile })
  useLayoutEffect(() => {
    latest.current = { onEdit, onReady, onClose, onOpenFile }
  })
  const pictures = usePictures(text, source)
  const content = useMemo(
    (): MarkdownContent => ({ text, ranges, ...(pictures && { pictures }) }),
    [text, ranges, pictures],
  )
  const edited = useCallback(
    (next: string, moved: readonly ClassedRange[]) => latest.current.onEdit(next, moved),
    [],
  )
  const openFile = useCallback((name: string) => latest.current.onOpenFile?.(name), [])
  const { ref, viewer } = useViewer(mountMarkdown, {
    id,
    content,
    label,
    kept,
    editable: !readOnly,
    onEdit: edited,
    ...(onOpenFile && { onOpenFile: openFile }),
    extensions,
  })
  // The document becoming writable, or not, keeps the editor, its history and its place.
  useEffect(() => viewer?.editable(!readOnly), [viewer, readOnly])
  useEffect(() => {
    if (!viewer) return
    latest.current.onReady({ jumpTo: (at) => viewer.jumpTo({ offset: at }) })
  }, [viewer])
  // Closing it leaves nothing behind: none of the editor's updates follow.
  useEffect(() => () => latest.current.onClose(), [])
  return (
    <div
      ref={ref}
      className="document-editor nodrag nopan nowheel"
      data-readonly={readOnly || undefined}
    />
  )
}
