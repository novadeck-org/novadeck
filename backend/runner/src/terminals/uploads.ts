import { randomUUID } from "node:crypto"
import {
  appendFile,
  mkdir,
  mkdtemp,
  open,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, isAbsolute, join, relative, sep } from "node:path"

import { maxUploadBytes } from "@novadeck/protocol"

import { DomainError } from "../errors.js"

// How long an upload stays before a later one sweeps it away: a pasted file is read
// within moments, but a prompt may wait a while before it is sent.
const keepMs = 7 * 24 * 60 * 60 * 1000
// How long a file being received waits for its next part.
const partMs = 60_000
// The folders the runner makes, one per upload: only these are ever swept away.
const ownFolder = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
// Names Windows keeps for devices, which no file can take, with or without an extension.
const device = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i

// The longest name a file system takes, in UTF-8 bytes.
const maxNameBytes = 255

/** A name cut to `maxNameBytes`, keeping its extension. */
const fitted = (name: string): string => {
  if (Buffer.byteLength(name) <= maxNameBytes) return name
  const extension = /\.[^.]{1,32}$/.exec(name)?.[0] ?? ""
  const stem = Array.from(name.slice(0, name.length - extension.length))
  while (stem.length > 0 && Buffer.byteLength(stem.join("") + extension) > maxNameBytes) stem.pop()
  return (stem.join("") || "upload") + extension
}

/**
 * A file name safe to save under and to paste into any shell: its last segment, with
 * every character but letters (with their marks), digits, `.`, `_`, `-` and spaces replaced
 * by `_`, cut to what a file system takes, or `upload` where nothing usable is left. A
 * name Windows keeps for a device gets a `_` before it. Spacing modifier letters and
 * combining diacritics left over once composed (U+02B0 to U+036F) go too, as a code
 * page may turn some into quotes.
 */
export const safeName = (name: string): string => {
  const last = name.normalize("NFC").split(/[/\\]/).pop() ?? ""
  const clean = last.replace(/[^\p{L}\p{M}\p{N}._\- ]|[\u02b0-\u036f]/gu, "_").trim()
  if (/^\.*$/.test(clean)) return "upload"
  return fitted(device.test(clean) ? `_${clean}` : clean)
}

// Whether the first bytes are one of the image formats the agents take: PNG, JPEG, GIF, WebP.
const isImage = (head: Buffer): boolean =>
  head.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) ||
  head.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ||
  head.subarray(0, 4).toString("latin1") === "GIF8" ||
  (head.subarray(0, 4).toString("latin1") === "RIFF" &&
    head.subarray(8, 12).toString("latin1") === "WEBP")

type Part = {
  name?: string | undefined
  path?: string | undefined
  data: string
  /** Where a later part's first byte goes in the file; without, after what came before. */
  at?: number | undefined
}

/**
 * Files pasted into terminals, each saved in a folder of its own under `folder`,
 * or under a fresh temporary folder without one, readable by the runner's owner only.
 * Starting the runner and starting a file sweep away uploads older than a week.
 */
export class Uploads {
  private root: Promise<string> | undefined
  /**
   * Files being received, by path: the bytes their parts brought so far, how far into the file
   * any of them reaches (where a part placed by its offset may leave a gap before it), and when
   * their last part came.
   */
  private readonly receiving = new Map<string, { size: number; end: number; at: number }>()

  constructor(
    private readonly folder: string | undefined,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Sweeps away old uploads now, as the runner starts, so a runner that is never pasted
   * into still lets go of last week's files. Nothing happens without a folder, and nothing
   * is made where there is none yet; a failure is left for the next sweep.
   */
  async sweepOld(): Promise<void> {
    if (this.folder === undefined) return
    await this.sweep(this.folder).catch(() => {})
  }

  /** Saves a part, starting a file with `name` or adding to the one at `path`; answers its path. */
  async save(part: Part): Promise<string> {
    const bytes = Buffer.from(part.data, "base64")
    if (part.path !== undefined) return this.add(part.path, bytes, part.at)
    if (bytes.length > maxUploadBytes) throw new DomainError("UPLOAD_TOO_LARGE")
    const root = await this.ready()
    await this.sweep(root)
    const path = join(root, randomUUID(), safeName(part.name ?? ""))
    try {
      // Recursive, so a root removed meanwhile, as by a temporary-file cleaner, returns.
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      await writeFile(path, bytes, { mode: 0o600, flag: "wx" })
    } catch (error) {
      await rm(dirname(path), { recursive: true, force: true })
      throw error
    }
    this.receiving.set(path, { size: bytes.length, end: bytes.length, at: this.now() })
    return path
  }

  /**
   * Checks that each path is an image file this runner saved: `<uploads>/<uuid>/<name>`, as
   * `save` answers, a regular file that is not a link out, in one of the formats agents take.
   * A prompt pastes these paths into an agent's box, so a client cannot have the runner paste
   * any other. Answers the checked paths as they really are, which are the ones to paste; throws
   * `PROMPT_REFUSED`, naming the first that fails, before anything is typed.
   */
  async checkImages(paths: readonly string[]): Promise<string[]> {
    // The folder is known without a save since this runner started: uploads last a week.
    const root = this.folder ?? (await this.root?.catch(() => undefined))
    const real = root && (await realpath(root).catch(() => undefined))
    const checked = await Promise.all(paths.map((path) => this.imageAt(real, path)))
    const fault = checked.find((one) => !("file" in one))
    if (fault && "fault" in fault)
      throw new DomainError("PROMPT_REFUSED", `An image of the prompt ${fault.fault}.`)
    return checked.flatMap((one) => ("file" in one ? [one.file] : []))
  }

  /**
   * The image file at `path` as it really is, where this runner saved it (as `checkImages` checks
   * one); undefined for any other path. A transcript names such a file where the runner pasted its
   * path for a harness that takes no image in its box.
   */
  async savedImage(path: string): Promise<string | undefined> {
    const root = this.folder ?? (await this.root?.catch(() => undefined))
    const real = root && (await realpath(root).catch(() => undefined))
    const found = await this.imageAt(real, path)
    return "file" in found ? found.file : undefined
  }

  /** The image file at `path` in `real`, the uploads folder as it really is; else why it is none. */
  private async imageAt(
    real: string | undefined,
    path: string,
  ): Promise<{ readonly file: string } | { readonly fault: string }> {
    const foreign = { fault: "is not a file this runner saved" }
    if (!real || !isAbsolute(path) || /\p{Cc}/u.test(path)) return foreign
    try {
      const file = await realpath(path).catch(() => undefined)
      if (file === undefined) return { fault: "is gone" }
      const parts = relative(real, file).split(sep)
      if (parts.length !== 2 || !ownFolder.test(parts[0]!) || parts[1] === "") return foreign
      if (!(await stat(file)).isFile()) return foreign
      const handle = await open(file, "r")
      const head = Buffer.alloc(12)
      const { bytesRead } = await handle.read(head, 0, 12, 0).finally(() => handle.close())
      return isImage(head.subarray(0, bytesRead))
        ? { file }
        : { fault: "is not a PNG, JPEG, GIF or WebP image" }
    } catch {
      return { fault: "can't be read" }
    }
  }

  /**
   * Adds a part to the file at `path`: at `at` where given, so parts a client sends at once land
   * in place in whatever order they come; else after what came before.
   */
  private async add(path: string, bytes: Buffer, at: number | undefined): Promise<string> {
    const file = this.receiving.get(path)
    if (!file || this.now() - file.at > partMs) {
      this.receiving.delete(path)
      throw new DomainError("NOT_FOUND", "No upload is being received at that path.")
    }
    const size = file.size + bytes.length
    // Added after what came before, a part goes past the furthest any reached.
    const end = Math.max(file.end, (at ?? file.end) + bytes.length)
    if (size > maxUploadBytes || end > maxUploadBytes) {
      this.receiving.delete(path)
      await rm(dirname(path), { recursive: true, force: true })
      throw new DomainError("UPLOAD_TOO_LARGE")
    }
    this.receiving.set(path, { size, end, at: this.now() })
    if (at === undefined) await appendFile(path, bytes)
    else {
      // A part that grew past the limit meanwhile took the file away with it.
      const handle = await open(path, "r+").catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
        throw new DomainError("NOT_FOUND", "No upload is being received at that path.")
      })
      try {
        await handle.write(bytes, 0, bytes.length, at)
      } finally {
        await handle.close()
      }
    }
    return path
  }

  private ready(): Promise<string> {
    const folder = this.folder
    this.root ??= (
      folder === undefined
        ? mkdtemp(join(tmpdir(), "novadeck-uploads-"))
        : mkdir(folder, { recursive: true, mode: 0o700 }).then(() => folder)
    ).catch((error: unknown) => {
      // The next upload tries again.
      this.root = undefined
      throw error
    })
    return this.root
  }

  /**
   * Removes uploads older than a week, and forgets files whose parts stopped coming. Only
   * the folders it made go: the uploads folder may sit beside a database anywhere.
   */
  private async sweep(root: string): Promise<void> {
    const now = this.now()
    for (const [path, file] of this.receiving)
      if (now - file.at > partMs) this.receiving.delete(path)
    const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
    await Promise.all(
      entries
        .filter((entry) => entry.isDirectory() && ownFolder.test(entry.name))
        .map(async (entry) => {
          const folder = join(root, entry.name)
          const { mtimeMs } = await stat(folder).catch(() => ({ mtimeMs: now }))
          if (now - mtimeMs > keepMs)
            await rm(folder, { recursive: true, force: true }).catch(() => {})
        }),
    )
  }
}
