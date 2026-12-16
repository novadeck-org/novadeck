import type { Terminal } from "@novadeck/emulator/browser"

// Apple platforms, Windows or the others, which differ in their modifier keys and in what
// Ctrl+C and Ctrl+V do in a terminal. The screens read it for those keys, as a library
// cannot reach the owner's own.
export type Platform = "mac" | "windows" | "other"

export const currentPlatform = (): Platform =>
  /Mac|iPhone|iPad/.test(navigator.platform)
    ? "mac"
    : navigator.platform.startsWith("Win")
      ? "windows"
      : "other"

// Files pasted into a terminal reach its programs as paths: the host saves each one on
// its machine, and the terminal gets their paths as pasted text, as a native terminal
// does for a dropped file. Claude Code, Codex and Antigravity take a pasted image's path as the
// image. A drop of files goes in the same way (`pasteFiles`).

// The extension for clipboard bytes of a type, which come without a name.
const extensions: Partial<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/svg+xml": "svg",
  "image/bmp": "bmp",
  "image/tiff": "tiff",
  "application/pdf": "pdf",
  "text/plain": "txt",
}

// The files a paste carries: files copied in a file manager, or bytes such as an image
// copied from a page.
export const pastedFiles = (
  data: {
    readonly files: ArrayLike<File>
    readonly items: ArrayLike<Pick<DataTransferItem, "kind" | "getAsFile">>
  } | null,
): File[] => {
  if (!data) return []
  const files = Array.from(data.files)
  if (files.length > 0) return files
  return Array.from(data.items)
    .filter((item) => item.kind === "file")
    .map((item) => item.getAsFile())
    .filter((file) => file !== null)
}

// The folders among `files`, as `data` carries them beside each other: a folder copied or dropped
// from a file manager is a `File` too, which has no bytes to read. Its item names it where the
// browser says (`webkitGetAsEntry`); one it doesn't goes as a file.
export const foldersAmong = (
  data: {
    readonly items: ArrayLike<
      Pick<DataTransferItem, "kind"> & Partial<Pick<DataTransferItem, "webkitGetAsEntry">>
    >
  } | null,
  files: readonly File[],
): ReadonlySet<File> => {
  const items = Array.from(data?.items ?? []).filter((item) => item.kind === "file")
  if (items.length !== files.length) return new Set()
  return new Set(
    files.filter((_, at) => {
      try {
        return items[at]?.webkitGetAsEntry?.()?.isDirectory === true
      } catch {
        return false
      }
    }),
  )
}

// Whether a paste carries text, which is the emulator's to paste.
export const pastedText = (data: Pick<DataTransfer, "getData"> | null): boolean =>
  Boolean(data?.getData("text/plain"))

// The name a file is saved under: its own, or `pasted-<time>.<extension>` for bytes
// without one.
export const uploadName = (file: { readonly name: string; readonly type: string }, now: Date) => {
  if (file.name) return file.name
  const extension = extensions[file.type] ?? (file.type.split("/")[1] || "bin")
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\..+$/, "").replace("T", "-")
  return `pasted-${stamp}.${extension}`
}

// Whether a path is a Windows one: on a drive, or a share.
const windowsPath = (path: string): boolean => /^(?:[A-Za-z]:[\\/]|\\\\)/.test(path)

// What a Windows path may hold to go in as itself: letters, marks and digits, spaces, and
// `.`, `_`, `-`, `\`, `:`, which mean nothing to cmd or PowerShell wherever the quotes
// end up: PowerShell drops them around a word without a space as it runs a `.cmd`, and
// a paste into a quote already open pairs them wrongly. Not the spacing modifier letters
// (U+02B0 to U+02FF) or the combining diacritics (U+0300 to U+036F), some of which a
// conversion to the system's code page turns into a quote.
const windowsSafe = /^(?:(?![\u02b0-\u036f])[\p{L}\p{M}\p{N} ._\-\\:])+$/u

// A path as a shell reads it as one word: backslashes before its special characters,
// `^` among them for zsh's extended globs, or on Windows, where a backslash separates
// folders, in double quotes when it has a space or anything `windowsSafe` leaves out, as
// an upload's under a user folder such as `C:\R&D` has. Quotes keep cmd and PowerShell
// from acting on `&` and the like, though not every shell from expanding `%`, `!`, `$`
// or PowerShell's backtick, and PowerShell drops them as it runs a `.cmd`, whose cmd
// then splits the path.
export const shellPath = (path: string): string => {
  if (windowsPath(path)) return windowsSafe.test(path) && !/\s/.test(path) ? path : `"${path}"`
  return path.replace(/([ \t"'`\\()&;|<>$!*?[\]{}#~^])/g, "\\$1")
}

// A file's own path as a shell reads it as one word, or undefined where it can't go in
// safely, and a copy goes instead: one with a control character, and on Windows, whose
// cmd and PowerShell can't be escaped alike, one with anything `windowsSafe` leaves out
// or a space before a `-`.
export const ownPath = (path: string): string | undefined => {
  if (!path || /\p{Cc}/u.test(path)) return undefined
  // A space before `-` could make an option of the rest, were its quotes lost.
  if (windowsPath(path) && (!windowsSafe.test(path) || /\s-/.test(path))) return undefined
  return shellPath(path)
}

// The images on the clipboard. A paste into the emulator's text field leaves out what a
// text field can't hold, so a paste of an image alone arrives empty; the clipboard API
// still has it, once the page may read the clipboard. Undefined where it may not, or
// has no clipboard API.
export const clipboardImages = async (now: Date): Promise<File[] | undefined> => {
  try {
    return await imagesOf(await navigator.clipboard.read(), now)
  } catch {
    return undefined
  }
}

type ClipboardEntry = Pick<ClipboardItem, "types" | "getType">

// The images among a clipboard's items, as files.
const imagesOf = async (items: readonly ClipboardEntry[], now: Date): Promise<File[]> => {
  const images = await Promise.all(
    items.map(async (item) => {
      const type = item.types.find((name) => name.startsWith("image/"))
      if (!type) return undefined
      const blob = await item.getType(type)
      return new File([blob], uploadName({ name: "", type }, now), { type })
    }),
  )
  return images.filter((image) => image !== undefined)
}

// Why a paste failed, for the owner to word: the clipboard could not be read, or a file could
// not be saved (`tooLarge`: it was over `maxBytes` and never read; `folder`: it is a folder
// with no own path, which can't be uploaded; any other reason is in `error`, as the upload
// gave it).
export type PasteFailure =
  | { readonly kind: "clipboard" }
  | {
      readonly kind: "file"
      readonly type: string
      readonly tooLarge: boolean
      readonly folder?: boolean
      readonly error: unknown
    }

// The failure of a file over `maxBytes`, which is not read.
class FileTooLarge extends Error {
  constructor() {
    super("The file is over the size a paste may upload")
    this.name = "FileTooLarge"
  }
}

// The failure of a folder whose own path the page doesn't know: a folder has no bytes to upload.
class FolderNotUploaded extends Error {
  constructor() {
    super("A folder can't be uploaded")
    this.name = "FolderNotUploaded"
  }
}

export type PasteTarget = {
  // Saves a file on the host's machine and resolves with its path there.
  readonly upload: (file: { readonly name: string; readonly data: Uint8Array }) => Promise<string>
  // Pastes text into the terminal, as the emulator pastes the clipboard's.
  readonly paste: (text: string) => void
  // Tells the person why a paste failed, in a short notice.
  readonly failed: (notice: string) => void
  // The wording of that notice.
  readonly notice: (failure: PasteFailure) => string
  // The most a file may be to upload; a larger one is never read.
  readonly maxBytes: number
  // A file's own path on the host's machine, or "" for one that has none there. Only an
  // owner whose host runs on the page's own machine, as the desktop app's, knows it.
  readonly pathOf?: ((file: File) => string) | undefined
}

// A file's path as the shell reads it: its own, as of a file or folder copied in a file
// manager, where that is safe; otherwise a copy's, saved on the host's machine. One too
// large to copy is never read, nor is a folder, which has nothing to copy.
const save = async (
  file: File,
  target: PasteTarget,
  now: Date,
  folder: boolean,
): Promise<string> => {
  const own = ownPath(target.pathOf?.(file) ?? "")
  if (own) return own
  if (folder) throw new FolderNotUploaded()
  if (file.size > target.maxBytes) throw new FileTooLarge()
  const path = await target.upload({
    name: uploadName(file, now),
    data: new Uint8Array(await file.arrayBuffer()),
  })
  // Outside a bracketed paste a newline is Enter: a path the host kept one in would run
  // what follows it as a command.
  if (/\p{Cc}/u.test(path))
    throw new Error("The host saved the file under a path with a control character")
  return shellPath(path)
}

// Saves the files one after another, in their order, pasting the path of each one as it is,
// followed by a space, as a paste of its own: Codex takes a paste for an image only when
// it is one path. A file the host could not save is left out, and the first of them
// told of. `folders` names the folders among them. Answers how many went in. A paste and a
// drop of files both go in this way.
export const pasteFiles = async (
  files: readonly File[],
  target: PasteTarget,
  folders: ReadonlySet<File> = new Set(),
): Promise<number> => {
  const now = new Date()
  let notice: string | undefined
  let pasted = 0
  for (const file of files) {
    try {
      // eslint-disable-next-line no-await-in-loop -- One file in memory and in flight at a time.
      target.paste(`${await save(file, target, now, folders.has(file))} `)
      pasted += 1
    } catch (error) {
      if (!(error instanceof FolderNotUploaded))
        console.error("Could not save a pasted file on the host:", error)
      notice ??= target.notice({
        kind: "file",
        type: file.type,
        tooLarge: error instanceof FileTooLarge,
        ...(error instanceof FolderNotUploaded && { folder: true }),
        error,
      })
    }
  }
  if (notice) target.failed(notice)
  return pasted
}

// Takes the pastes into `container` that carry files and no text, before the emulator inside
// it sees them, and pastes the files' paths instead. A paste with text is the emulator's,
// even with an image beside it, as a spreadsheet's cells come; one with neither, as of
// an image alone, reads the clipboard's images, and says so when it can't. That empty
// paste goes to the program only when no image's path does, as some read the clipboard
// themselves on one, and would take the image twice. Returns the undo.
export const takeFilePastes = (container: HTMLElement, target: PasteTarget): (() => void) => {
  const listener = (event: ClipboardEvent): void => {
    if (pastedText(event.clipboardData)) return
    const files = pastedFiles(event.clipboardData)
    if (files.length > 0) {
      event.preventDefault()
      event.stopPropagation()
      void pasteFiles(files, target, foldersAmong(event.clipboardData, files))
      return
    }
    event.preventDefault()
    event.stopPropagation()
    void clipboardImages(new Date()).then(async (images) => {
      if (images && images.length > 0 && (await pasteFiles(images, target)) > 0) return
      target.paste("")
      if (!images) target.failed(target.notice({ kind: "clipboard" }))
    })
  }
  container.addEventListener("paste", listener, true)
  return () => container.removeEventListener("paste", listener, true)
}

type Key = Pick<
  KeyboardEvent,
  | "type"
  | "key"
  | "code"
  | "ctrlKey"
  | "shiftKey"
  | "altKey"
  | "metaKey"
  | "isComposing"
  | "keyCode"
>

// Whether a key press is Ctrl with `letter`, with Shift or without it as `shifted` says. AltGr
// reports Ctrl with Alt, and a key composing text belongs to the input method. The letter
// is the layout's, or the key's place where the layout has no Latin letters there.
const chord = (event: Key, letter: "c" | "v", shifted: boolean): boolean => {
  if (event.type !== "keydown" || event.isComposing || event.keyCode === 229) return false
  if (!event.ctrlKey || event.shiftKey !== shifted || event.altKey || event.metaKey) return false
  return /^[a-z]$/i.test(event.key)
    ? event.key.toLowerCase() === letter
    : event.code === `Key${letter.toUpperCase()}`
}

// What the copy and paste keys do on Linux and Windows, as in their own terminals: Ctrl+C
// copies a selection and reaches the program only without one; Ctrl+Shift+C copies a
// selection too, and without one does nothing, so it never interrupts the program ("swallow");
// Ctrl+V and Ctrl+Shift+V paste. On Apple platforms ⌘C and ⌘V copy and paste through the
// menu, and Ctrl+C and Ctrl+V stay the program's.
export const clipboardKey = (
  event: Key,
  platform: Platform,
  selected: boolean,
): "copy" | "swallow" | "paste" | undefined => {
  if (platform === "mac") return undefined
  if (chord(event, "c", false)) return selected ? "copy" : undefined
  if (chord(event, "c", true)) return selected ? "copy" : "swallow"
  return chord(event, "v", false) || chord(event, "v", true) ? "paste" : undefined
}

// Gives the copy and paste keys their meaning in a terminal (`clipboardKey`). A copy puts
// the selection on the clipboard through `copy` and clears it. A paste is left to the
// browser, whose paste event the emulator takes as text and `takeFilePastes` as files and
// images, so no key reaches the program. A key held down acts once: a repeat of a paste or
// of a copy is swallowed, while a repeat of a Ctrl+C that interrupted still reaches the program.
// A key `edits` claims is the on-screen keyboard's (soft-keyboard.ts), which the emulator leaves.
export const takeClipboardKeys = (
  xterm: Pick<
    Terminal,
    "attachCustomKeyEventHandler" | "hasSelection" | "getSelection" | "clearSelection"
  >,
  copy: (text: string) => void,
  {
    platform = currentPlatform(),
    edits = () => false,
  }: { platform?: Platform; edits?: (event: KeyboardEvent) => boolean } = {},
): void => {
  // Whether the key held down began as a copy, whose repeats must not reach the program.
  let copying = false
  xterm.attachCustomKeyEventHandler((event) => {
    if (event.type === "keydown" && !event.repeat) copying = false
    if (event.type === "keydown" && event.repeat && copying) {
      event.preventDefault()
      return false
    }
    const key = clipboardKey(event, platform, xterm.hasSelection())
    if (key === undefined) return !edits(event)
    if (key === "paste") {
      // A held key pastes once: the first press is the browser's, its repeats are swallowed.
      if (!event.repeat) return false
      event.preventDefault()
      return false
    }
    event.preventDefault()
    if (key === "copy") {
      copying = true
      copy(xterm.getSelection())
      xterm.clearSelection()
    }
    return false
  })
}
