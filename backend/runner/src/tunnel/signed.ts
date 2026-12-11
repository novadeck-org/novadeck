// The build a phone loads over the tunnel, answered as its release made it
// (architecture/signed-builds-rfc.md, §3): `page.signed` gives the exact bytes of the
// `build.statement` and `build.manifest` beside the web folder, and a release's `build.sig`, and
// each `page.file` of that connection is answered from the files that manifest lists, by the
// build's id. The folder is held to the manifest before any of it is given (the folder check,
// ./build.ts): a phone is never handed bytes its manifest doesn't name, and an install whose
// files have changed is said on the computer, in words.
import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { readFile, stat } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"

import { tunnelIndexFile } from "../page.js"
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
  // The last check, and one under way, each for the folder as it stood (`stamp`).
  private checked: { readonly stamp: string; readonly result: Held | Refused } | undefined
  private checking: { readonly stamp: string; readonly read: Promise<Held | Refused> } | undefined
  // The builds a connection may still be fetching: the folder's, and the one before it, which a
  // phone that began before the folder changed finishes from.
  private readonly held = new Map<string, Held>()

  constructor(private readonly folder: string | undefined) {}

  /**
   * Whether the folder comes with a build's statement at all. One without (a page built by
   * hand, or by a Novadeck from before builds were stated) is served in the old form alone.
   */
  stated(): boolean {
    return (
      this.folder !== undefined && existsSync(join(dirname(resolve(this.folder)), statementFile))
    )
  }

  /**
   * The folder check: the build the files beside the folder state, with every file it lists
   * read and held to its size and hash; or why, in words, the folder isn't that build. Made
   * again only once the folder has changed.
   */
  async check(): Promise<Held | Refused> {
    if (this.folder === undefined) return { refused: "This runner has no web build." }
    const stamp = await this.stamp(this.folder)
    if (this.checked?.stamp === stamp) return this.checked.result
    if (this.checking?.stamp === stamp) return this.checking.read
    const read = this.read(this.folder).then(
      (result) => {
        if (this.checking?.read === read) {
          this.checking = undefined
          this.checked = { stamp, result }
          if (!("refused" in result)) this.hold(result)
        }
        return result
      },
      (error: unknown) => {
        if (this.checking?.read === read) this.checking = undefined
        throw error
      },
    )
    this.checking = { stamp, read }
    return read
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
    const files = await buildFiles(folder, build)
    return "refused" in files ? files : { build, files }
  }

  // The folder as it stands, without reading it: the statement and the signature themselves
  // (a build's statement is its own, and both are small), and when the manifest, the two
  // indexes and the folders a file is added to, taken from or replaced in last changed.
  private async stamp(folder: string): Promise<string> {
    const web = resolve(folder)
    const beside = dirname(web)
    const read = [join(beside, statementFile), join(beside, signatureFile)].map((path) =>
      readFile(path).then(
        (bytes) => createHash("sha256").update(bytes).digest("hex"),
        () => "-",
      ),
    )
    const seen = [
      join(beside, manifestFile),
      web,
      join(web, "index.html"),
      join(web, tunnelIndexFile),
      join(web, "assets"),
    ].map((path) =>
      stat(path).then(
        (info) => `${info.ino}:${info.size}:${info.mtimeMs}`,
        () => "-",
      ),
    )
    return (await Promise.all([...read, ...seen])).join(" ")
  }
}
