// The build a phone loads over the tunnel, answered as its release made it
// (architecture/signed-builds-rfc.md, §3): `page.signed` gives the exact bytes of the
// `build.statement` and `build.manifest` beside the web folder, and a release's `build.sig`, and
// each `page.file` of that connection is answered from the files that manifest lists, by the
// build's id. The folder is held to the manifest before any of it is given (the folder check,
// ./build.ts): a phone is never handed bytes its manifest doesn't name, and an install whose
// files have changed is said on the computer, in words.
import { createHash } from "node:crypto"
import { readFile, stat } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"

import {
  buildFiles,
  manifestFile,
  readBuild,
  signatureFile,
  statementFile,
  type Build,
  type Refused,
} from "./build.js"

/** A build whose folder is the one its manifest names: its files, by the path a phone asks for. */
export type Held = { readonly build: Build; readonly files: ReadonlyMap<string, Uint8Array> }

export class SignedPage {
  // The build the folder was last found to be, with the folder as it stood then (`stamp`), and
  // a check under way. A folder found wrong isn't remembered: it is read again when next asked,
  // so one put right, or one that only couldn't be read for a moment, is seen at once.
  private checked: { readonly stamp: string; readonly held: Held } | undefined
  private checking: Promise<Held | Refused> | undefined
  // The builds a connection may still be fetching: the folder's, and the one before it, which a
  // phone that began before the folder changed finishes from.
  private readonly held = new Map<string, Held>()

  constructor(private readonly folder: string | undefined) {}

  /**
   * The folder check: the build the files beside the folder state, with every file it lists
   * read and held to its size and hash; or why, in words, the folder isn't that build. A folder
   * found right is read again only once it has changed, or when `fresh` asks.
   */
  async check(options: { readonly fresh?: boolean } = {}): Promise<Held | Refused> {
    const { folder } = this
    if (folder === undefined) return { refused: "This runner has no web build." }
    if (this.checking !== undefined) return this.checking
    if (options.fresh !== true && this.checked !== undefined) {
      const { stamp, held } = this.checked
      if ((await this.stamp(folder, held.build)) === stamp) return held
      // Callers that arrived together share one read.
      if (this.checking !== undefined) return this.checking
    }
    const read = this.read(folder).finally(() => {
      if (this.checking === read) this.checking = undefined
    })
    this.checking = read
    return read
  }

  /**
   * A look at the folder that reads none of the page's files: the build the files beside it
   * state, and each file it lists there, at its size. Why, in words, the folder isn't that
   * build; none where nothing shows. What a start can afford, where `check` reads every file.
   */
  async look(): Promise<Refused | undefined> {
    const { folder } = this
    if (folder === undefined) return { refused: "This runner has no web build." }
    const build = await readBuild(folder)
    if ("refused" in build) return build
    const sizes = await Promise.all(
      build.files.map((entry) =>
        stat(join(resolve(folder), ...entry.file.split("/"))).then(
          (info) => (info.isFile() ? info.size : undefined),
          () => undefined,
        ),
      ),
    )
    const at = build.files.findIndex((entry, index) => sizes[index] !== entry.size)
    if (at === -1) return undefined
    const { file } = build.files[at]!
    return {
      refused:
        sizes[at] === undefined
          ? `The web build has no ${file}.`
          : `${file} isn't the file this build was made with.`,
    }
  }

  /**
   * Whether `held` is the folder's build as last found: read whole while the folder stood
   * still. A build read while the folder changed under it is right in itself, and is what its
   * phone is given, but says nothing of the folder as it now is.
   */
  current(held: Held): boolean {
    return this.checked?.held === held
  }

  /**
   * The file that answers `path` in the build of `id`, as it was hashed; none for another path,
   * or for a build this runner didn't answer `page.signed` with.
   */
  file(id: string, path: string): Uint8Array | undefined {
    return this.held.get(id)?.files.get(path)
  }

  private hold(held: Held): void {
    const { id } = held.build
    // Its own place again, as the newest.
    this.held.delete(id)
    this.held.set(id, held)
    for (const older of [...this.held.keys()].slice(0, -2)) this.held.delete(older)
  }

  private async read(folder: string): Promise<Held | Refused> {
    const build = await readBuild(folder)
    if ("refused" in build) return build
    const before = await this.stamp(folder, build)
    const files = await buildFiles(folder, build)
    if ("refused" in files) return files
    const held = { build, files }
    // Kept for whoever was answered with it, whatever the folder holds by now.
    this.hold(held)
    // Remembered as the folder's only if the folder stood still while it was read.
    this.checked =
      (await this.stamp(folder, build)) === before ? { stamp: before, held } : undefined
    return held
  }

  // The folder as it stands, without reading the page: the statement and the signature
  // themselves (both small), and the manifest and every file `build` lists as the disk has
  // them now: which file, how long, and when it last changed.
  private async stamp(folder: string, build: Build): Promise<string> {
    const web = resolve(folder)
    const beside = dirname(web)
    const hash = createHash("sha256")
    const read = [join(beside, statementFile), join(beside, signatureFile)].map((path) =>
      readFile(path).then(
        (bytes) => createHash("sha256").update(bytes).digest("hex"),
        () => "-",
      ),
    )
    const seen = [
      join(beside, manifestFile),
      ...build.files.map((entry) => join(web, ...entry.file.split("/"))),
    ].map((path) =>
      stat(path).then(
        (info) => `${info.ino}:${info.size}:${info.mtimeMs}`,
        () => "-",
      ),
    )
    for (const part of await Promise.all([...read, ...seen])) hash.update(`${part}\n`)
    return hash.digest("hex")
  }
}
