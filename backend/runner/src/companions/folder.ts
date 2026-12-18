import { watch, type FSWatcher, type Stats } from "node:fs"
import { lstat, readdir, realpath, stat } from "node:fs/promises"
import { basename, extname, isAbsolute, join, relative, sep } from "node:path"

import {
  folderLimits,
  imageLimits,
  modelLimits,
  pdfLimits,
  videoLimits,
  type FilePart,
  type FolderEntry,
  type ItemContent,
} from "@novadeck/protocol"

import { DomainError } from "../errors.js"
import { tail } from "../text.js"
import {
  hashOf,
  isAudio,
  isCompiledObject,
  isImage,
  isJpegXr,
  isModel,
  isPdf,
  isVideo,
  readPart,
  stampOf,
} from "./content.js"
import type { ItemRecord } from "./records.js"
import { folderSecrets, linkHops, secrets } from "./secrets.js"

// A folder item lists a folder read-only: what is in it, never what it holds, except through
// `readFolderPart`, which reads a file by the rules its kind has anywhere else. Nothing here
// goes outside the folder the item points at, its top: a link that leaves it is listed as a
// link and neither entered nor read, and a folder that may hold secrets is never listed.

type Unavailable = Extract<ItemContent, { state: "unavailable" }>
const unavailable = (reason: Unavailable["reason"]): Unavailable => ({
  state: "unavailable",
  reason,
  size: null,
})

// What is told as text, by extension: what an editor opens as one.
const texts = new Set([
  ".txt",
  ".md",
  ".markdown",
  ".mdx",
  ".json",
  ".jsonc",
  ".jsonl",
  ".ndjson",
  ".yaml",
  ".yml",
  ".toml",
  ".ini",
  ".cfg",
  ".conf",
  ".log",
  ".csv",
  ".tsv",
  ".xml",
  ".html",
  ".htm",
  ".css",
  ".scss",
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
  ".ts",
  ".mts",
  ".cts",
  ".tsx",
  ".py",
  ".rb",
  ".rs",
  ".go",
  ".java",
  ".kt",
  ".swift",
  ".c",
  ".h",
  ".cc",
  ".cpp",
  ".hpp",
  ".cs",
  ".php",
  ".sh",
  ".bash",
  ".zsh",
  ".ps1",
  ".sql",
  ".diff",
  ".patch",
  ".svelte",
  ".vue",
  ".astro",
  ".lock",
])

/** How a file is listed, by its name's extension. */
export const entryKindOf = (name: string): Exclude<FolderEntry["kind"], "folder"> =>
  isImage(name)
    ? "image"
    : isVideo(name)
      ? "video"
      : isAudio(name)
        ? "audio"
        : isPdf(name)
          ? "pdf"
          : isModel(name)
            ? "model"
            : texts.has(extname(name).toLowerCase())
              ? "text"
              : "other"

// What each .obj listed was found to be, by its stamp and real path, so a folder listed again as
// it changes doesn't read each one again: a file rewritten has another stamp. One that couldn't be
// read is tried again, as being locked changes no stamp. Emptied once full.
const objects = new Map<string, boolean>()
const maxObjects = 4096

/**
 * How a file is listed, by its real path and its stamp: as `entryKindOf` tells it by name, but a
 * compiled object file named .obj, which its start tells (`isCompiledObject`), is no model.
 */
const fileKindOf = async (
  path: string,
  stamp: string,
): Promise<Exclude<FolderEntry["kind"], "folder">> => {
  const kind = entryKindOf(basename(path))
  if (kind !== "model" || extname(path).toLowerCase() !== ".obj") return kind
  const key = `${stamp}\0${path}`
  const compiled = objects.get(key) ?? (await isCompiledObject(path))
  if (compiled !== undefined && !objects.has(key)) {
    if (objects.size >= maxObjects) objects.clear()
    objects.set(key, compiled)
  }
  return compiled === true ? "other" : kind
}

/** Whether `path` is `top` or under it, both real paths. */
const within = (top: string, path: string): boolean => {
  const way = relative(top, path)
  return way === "" || (way !== ".." && !way.startsWith(`..${sep}`) && !isAbsolute(way))
}

/** The names a path from the top is made of, or undefined when it can't stay inside it. */
const segmentsOf = (path: string): readonly string[] | undefined => {
  const segments = path.split("/").filter((segment) => segment !== "")
  return segments.some((segment) => segment === "." || segment === ".." || /[\\\0]/.test(segment))
    ? undefined
    : segments
}

/** What says a file, or a folder, may hold secrets (see `secrets.ts`). */
type Checks = {
  readonly file: (path: string) => boolean
  readonly folder: (path: string) => boolean
}

const checksOf = (env: NodeJS.ProcessEnv | undefined): Checks => ({
  file: secrets(env),
  folder: folderSecrets(env),
})

type Walked =
  | { readonly ok: true; readonly top: string; readonly path: string }
  | { readonly ok: false; readonly reason: "missing" | "secret" | "unreadable" }

/**
 * The real path of `way` (from the top of the folder item, "/" between names), step by step:
 * each step resolved through links, which must stay inside the top, and may not hold secrets.
 */
const walk = async (folder: string, way: string, checks: Checks): Promise<Walked> => {
  let top: string
  try {
    top = await realpath(folder)
  } catch (error) {
    return { ok: false, reason: errnoOf(error) === "EACCES" ? "unreadable" : "missing" }
  }
  if (checks.folder(top) || (await linkHops(folder)).some(checks.folder))
    return { ok: false, reason: "secret" }
  const segments = segmentsOf(way)
  if (!segments) return { ok: false, reason: "missing" }
  let path = top
  for (const segment of segments) {
    // A step is judged by its name, each name its links lead through, and where it leads, as a
    // folder's entries are.
    const named = join(path, segment)
    // eslint-disable-next-line no-await-in-loop -- As below.
    if ((await linkHops(named)).some(checks.folder)) return { ok: false, reason: "secret" }
    try {
      // eslint-disable-next-line no-await-in-loop -- Each step begins where the last ended.
      path = await realpath(named)
    } catch (error) {
      return { ok: false, reason: errnoOf(error) === "EACCES" ? "unreadable" : "missing" }
    }
    if (!within(top, path)) return { ok: false, reason: "missing" }
    if (checks.folder(path)) return { ok: false, reason: "secret" }
  }
  return { ok: true, top, path }
}

const errnoOf = (error: unknown): string | undefined =>
  typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined

// How many entries are statted at once.
const concurrency = 16

/** Runs `work` over `items`, a few at a time, in their order. */
const mapBounded = async <Item, Result>(
  items: readonly Item[],
  work: (item: Item) => Promise<Result>,
): Promise<Result[]> => {
  const results: Result[] = []
  let next = 0
  const run = async (): Promise<void> => {
    for (;;) {
      const index = next
      next += 1
      if (index >= items.length) return
      // eslint-disable-next-line no-await-in-loop -- Each runner takes the next one.
      results[index] = await work(items[index]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, run))
  return results
}

// What folders held when last counted, by path, with the change time of the folder then: a
// folder whose time is the same holds what it did, so a listing counts only what changed.
const counted = new Map<
  string,
  { readonly changed: number; readonly at: number; readonly count: number | null }
>()
const countedMost = 4000
const coarseMs = 2000

/** How many entries a folder holds, or null where it can't be read; `changed` is its mtime. */
const countOf = async (path: string, changed: number): Promise<number | null> => {
  const known = counted.get(path)
  // A count taken within what a coarse file system rounds a time to of that time may not have seen
  // all of the folder's changes in that tick: it is trusted only once it was taken after it.
  if (known?.changed === changed && known.at - changed >= coarseMs) return known.count
  const at = Date.now()
  const count = await readdir(path).then(
    (names) => names.length,
    () => null,
  )
  counted.delete(path)
  counted.set(path, { changed, at, count })
  for (const oldest of counted.keys()) {
    if (counted.size <= countedMost) break
    counted.delete(oldest)
  }
  return count
}

/** One entry of a folder as it is listed; undefined where it vanished meanwhile. */
const entryOf = async (
  top: string,
  folder: string,
  name: string,
  checks: Checks,
): Promise<FolderEntry | undefined> => {
  const full = join(folder, name)
  const own = await lstat(full).catch(() => undefined)
  if (!own) return undefined
  let real = full
  let stats = own
  // A link's name, and each its links lead through: any may say a secret.
  const hops = own.isSymbolicLink() ? await linkHops(full) : [full]
  if (own.isSymbolicLink()) {
    // A link that leaves the top, or leads nowhere, is listed as itself.
    const target = await realpath(full).catch(() => undefined)
    const targeted =
      target && within(top, target) ? await stat(target).catch(() => undefined) : undefined
    if (!target || !targeted)
      return {
        name,
        kind: "other",
        size: own.size,
        modifiedAt: own.mtimeMs,
        children: null,
        secret: hops.some(checks.file),
        link: true,
        stamp: "",
      }
    real = target
    stats = targeted
  }
  const held = stats.isDirectory()
    ? [...hops, real].some(checks.folder)
    : [...hops, real].some(checks.file)
  const base = {
    name,
    size: stats.size,
    modifiedAt: stats.mtimeMs,
    secret: held,
    link: false,
    // A link that stays in the top is its target's by another name, never a file of its own.
    ...(own.isSymbolicLink() && { linked: true as const }),
  }
  if (stats.isDirectory())
    return {
      ...base,
      kind: "folder",
      size: 0,
      children: held ? null : await countOf(real, stats.mtimeMs),
      stamp: "",
    }
  // A link inside the top is its target's, by its name, as `readFolderPart` reads it. A secret
  // file is told by its name alone: nothing of it is read.
  const kind = !stats.isFile()
    ? "other"
    : held
      ? entryKindOf(basename(real))
      : await fileKindOf(real, stampOf(stats))
  return {
    ...base,
    kind,
    children: null,
    ...(!stats.isFile() && { plain: false as const }),
    stamp: held || !stats.isFile() ? "" : stampOf(stats),
  }
}

/**
 * Where the folder `inside` names is, to be watched before it is read: its real path and which
 * folder it is; undefined where it can't be read (gone, secret, outside the top).
 */
export const placeOfFolder = async (
  item: Pick<ItemRecord, "path">,
  inside: string,
  env?: NodeJS.ProcessEnv,
): Promise<{ readonly dir: string; readonly ino: string } | undefined> => {
  if (item.path === null) return undefined
  const walked = await walk(item.path, inside, checksOf(env))
  if (!walked.ok) return undefined
  const own = await stat(walked.path).catch(() => undefined)
  return own?.isDirectory() ? { dir: walked.path, ino: `${own.ino}:${own.birthtimeMs}` } : undefined
}

/**
 * The folder `inside` names, from the top the item points at, as it is now: its entries, sorted
 * by name, the first `folderLimits.entries` of them. The folder where it is read is `dir`,
 * which a watcher follows. A top that is gone is `gone`; a folder inside that is gone, or that
 * a link takes out of the top, is `missing`; one that may hold secrets is `secret`, and is
 * never read.
 */
export const loadFolder = async (
  item: Pick<ItemRecord, "path">,
  inside: string,
  env?: NodeJS.ProcessEnv,
): Promise<{
  readonly content: ItemContent
  readonly dir: string | undefined
  // Which folder it is (its file and when it was made), so a folder deleted and made again is
  // not taken for the one watched, though a file system may give it the same number.
  readonly ino: string | undefined
}> => {
  const checks = checksOf(env)
  if (item.path === null) return { content: unavailable("gone"), dir: undefined, ino: undefined }
  const walked = await walk(item.path, inside, checks)
  if (!walked.ok) {
    const top = inside === "" || inside === "/"
    return {
      content: unavailable(walked.reason === "missing" && top ? "gone" : walked.reason),
      dir: undefined,
      ino: undefined,
    }
  }
  const { top, path: dir } = walked
  let names: string[]
  let ino: string
  try {
    const own = await stat(dir)
    if (!own.isDirectory())
      return {
        content: unavailable(inside === "" ? "gone" : "missing"),
        dir: undefined,
        ino: undefined,
      }
    ino = `${own.ino}:${own.birthtimeMs}`
    names = (await readdir(dir)).toSorted()
  } catch (error) {
    const reason = errnoOf(error) === "EACCES" ? "unreadable" : inside === "" ? "gone" : "missing"
    return { content: unavailable(reason), dir: undefined, ino: undefined }
  }
  const listed = names.slice(0, folderLimits.entries)
  const found = await mapBounded(listed, (name) => entryOf(top, dir, name, checks))
  const entries = found.filter((entry): entry is FolderEntry => entry !== undefined)
  const truncated = names.length > folderLimits.entries
  const path = tail(dir, 4096)
  return {
    dir,
    ino,
    content: {
      state: "ready",
      // What it holds past those listed changes its count, so its stamp too.
      stamp: hashOf(JSON.stringify([path, inside, truncated, names.length, entries])),
      content: {
        kind: "folder",
        path,
        within: segmentsOf(inside)?.join("/") ?? "",
        entries,
        total: names.length,
        truncated,
      },
    },
  }
}

/** The largest file a listed file of a kind is read to, for what it is read for. */
const partLimits: { readonly [kind in FolderEntry["kind"]]?: number } = {
  image: folderLimits.thumbnail,
  video: videoLimits.bytes,
  audio: videoLimits.bytes,
  pdf: pdfLimits.bytes,
  // A model is read whole for its still, which the grid draws of it alone, as a peek would.
  model: modelLimits.bytes,
}

/**
 * A part of a file of the folder item (see `companions.part`), by its path from the top: read
 * as its kind is anywhere, against the stamp its listing gave. NOT_FOUND for a kind not read
 * in parts. A path that leaves the top, through a link too, is `missing`; a secret file, or one
 * in a secret folder, `secret`.
 */
export const readFolderPart = async (
  item: Pick<ItemRecord, "path">,
  part: { readonly path: string; readonly stamp: string; readonly offset: number },
  env?: NodeJS.ProcessEnv,
): Promise<FilePart> => {
  const name = segmentsOf(part.path)?.at(-1)
  if (item.path === null || name === undefined) return { state: "unavailable", reason: "missing" }
  const walked = await walk(item.path, part.path, checksOf(env))
  if (!walked.ok) return { state: "unavailable", reason: walked.reason }
  // By what the file is, as `entryOf` lists it: the kind its real name tells, not a link's, and
  // for an .obj, its start.
  const listed = entryKindOf(basename(walked.path))
  const largest =
    extname(walked.path).toLowerCase() === ".png" || isJpegXr(walked.path)
      ? imageLimits.thumbnail
      : partLimits[
          listed === "model" && (await isCompiledObject(walked.path)) === true ? "other" : listed
        ]
  if (largest === undefined) throw new DomainError("NOT_FOUND", "That file isn't read in parts")
  // The file opened is the one found inside the top: a folder on the way swapped for a link
  // between finding it and opening it would open another.
  const same = async (opened: Stats): Promise<boolean> => {
    const again = await walk(item.path!, part.path, checksOf(env))
    if (!again.ok) return false
    const now = await stat(again.path).catch(() => undefined)
    return now !== undefined && now.dev === opened.dev && now.ino === opened.ino
  }
  return readPart({ path: walked.path, secret: false }, part, false, largest, env, same)
}

/** How soon after a change the folder is read again, so a burst of writes is read once. */
const settle = 200
/** The longest a steady stream of changes holds a read back. */
const longest = 1000
/**
 * How soon after a watch is made the folder is read once more, unless the watch told of a change
 * by then: a watch can start working only after it is made, telling nothing of what landed
 * before. By libuv's code, macOS's does: it makes and starts its FSEvents stream later, on
 * another thread, for events from then on, and makes it anew whenever any watch starts or stops.
 */
const starting = 1000

/**
 * Tells when a folder may have changed: the file system's own watch, a few events together as
 * one, and never later than `longest` after the first of them. A watch can work and tell
 * nothing: a share, a mount of another system's disk, a link retargeted under a folder in view, a
 * file written in a folder inside the one watched. So a wait ends after `safety` milliseconds
 * even where it works, and after the shorter `unwatched` where it doesn't (a folder that is gone,
 * a limit of watches reached): that is how such changes are found. A folder deleted and made
 * again is another one (its `ino`): the watch moves onto it. A new watch that has told nothing
 * yet ends its first wait `starting` after it was made, as it may have started late.
 */
export class FolderWatch {
  private watcher: FSWatcher | undefined
  private dir: string | undefined
  private ino: string | undefined
  private first: number | undefined
  private wake: (() => void) | undefined
  /** When the watch was made, until it tells of a change or a wait has read past its start. */
  private made: number | undefined

  /** Whether the file system is telling of changes now. */
  get working(): boolean {
    return this.watcher !== undefined
  }

  /** Watches `dir`, in place of the folder watched before, and again if that one is gone or was closed. */
  follow(dir: string | undefined, ino?: string): void {
    if (dir === this.dir && ino === this.ino && this.watcher) return
    this.watcher?.close()
    this.watcher = undefined
    this.dir = dir
    this.ino = ino
    this.first = undefined
    this.made = undefined
    if (dir === undefined) return
    try {
      const watcher = watch(dir, { persistent: false }, (_event, name) => {
        // It tells, so it has started.
        this.made = undefined
        // The folder itself deleted or moved: what is watched is gone, whatever comes in its place.
        if (name === basename(dir)) {
          watcher.close()
          if (this.watcher === watcher) this.watcher = undefined
        }
        this.first ??= Date.now()
        this.wake?.()
      })
      watcher.on("error", () => {
        watcher.close()
        if (this.watcher === watcher) this.watcher = undefined
        // A waiting caller now has only the poll to rely on.
        this.wake?.()
      })
      this.watcher = watcher
      this.made = Date.now()
    } catch {
      this.watcher = undefined
    }
  }

  /** Resolves when the folder changed and settled, after the poll that applies, or when `signal` aborts. */
  wait(
    polls: { readonly safety: number; readonly unwatched: number },
    signal: AbortSignal,
  ): Promise<void> {
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const done = (): void => {
        clearTimeout(timer)
        signal.removeEventListener("abort", done)
        this.wake = undefined
        this.first = undefined
        resolve()
      }
      const arm = (): void => {
        clearTimeout(timer)
        if (this.first === undefined) {
          const made = this.watcher ? this.made : undefined
          this.made = undefined
          timer = setTimeout(
            done,
            made !== undefined
              ? Math.max(0, made + starting - Date.now())
              : this.watcher
                ? polls.safety
                : polls.unwatched,
          )
          return
        }
        const left = Math.max(0, this.first + longest - Date.now())
        timer = setTimeout(done, Math.min(settle, left))
      }
      this.wake = arm
      signal.addEventListener("abort", done, { once: true })
      if (signal.aborted) return done()
      arm()
    })
  }

  close(): void {
    this.watcher?.close()
    this.watcher = undefined
    this.dir = undefined
    this.ino = undefined
    this.made = undefined
  }
}
