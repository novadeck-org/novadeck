// The app a phone loads over the tunnel (architecture/tunnel-design.md, §6): the runner's own web
// build, fetched over a bootstrap connection (`page.manifest`, `page.file`) and cached by the
// relay-served service worker under `/app/`. The runner declares tunnel mode and keeps its own
// policy: it serves the tunnel form of its `index.html`, and the manifest carries each file's
// headers as `servePage` would set them, which the service worker applies per file.
import { createHash } from "node:crypto"
import { readdir, readFile, realpath, stat } from "node:fs/promises"
import { join, relative, resolve, sep } from "node:path"

import { outside, pageHeaders, pagePolicy, tunnelIndexFile } from "../page.js"

/** A file of the build, as the manifest lists it (the channel library's `ManifestFile`). */
export type ManifestFile = {
  readonly path: string
  readonly size: number
  readonly sha256: string
  readonly headers: Readonly<Record<string, string>>
}

/** The build a phone loads (the channel library's `Manifest`). */
export type Manifest = {
  /** The build's id: a hash over every file's path and hash. */
  readonly build: string
  readonly files: readonly ManifestFile[]
  /** The viewers' frame page's SHA-256, which the relay serves at `/loader/viewer-frame/<hash>.html`. */
  readonly viewerFrame?: string
}

/** The meta tag that tells the app it runs over the tunnel, and imports `/client.js`. */
export const transportMeta = '<meta name="novadeck-transport" content="tunnel" />'

/** Where the relay serves the viewers' frame page of a hash. */
export const viewerFramePath = (hash: string): string => `/loader/viewer-frame/${hash}.html`

// The most files and bytes a build may hold to be served over the tunnel, as the loader takes.
export const maxFiles = 4096
export const maxBytes = 256 * 1024 * 1024
// The most one file may hold: a phone's bootstrap connection takes 40 MiB a message, less room for
// the answer's own header (the channel library's bootstrapMaxReceive).
export const maxFileBytes = 40 * 1024 * 1024 - 64 * 1024
// The most the manifest's JSON may hold (contract 1, §2.10; the guest's manifestMax).
export const maxManifestBytes = 4 * 1024 * 1024
// The longest path the loader takes (its readManifest's pathOk).
const maxPath = 512

/**
 * Whether the loader takes `path` (readManifest's pathOk): at most 512 characters, no empty part
 * or one starting with ".", and no `?`, `#`, `\` or NUL. A file named otherwise is left out, as
 * one name would fail the whole manifest.
 */
export const pathOk = (path: string): boolean =>
  path.length <= maxPath &&
  !/[?#\\\0]/.test(path) &&
  path.split("/").every((part) => part !== "" && !part.startsWith("."))

/**
 * A policy with `connect-src` narrowed to the slot's origin alone, and its sockets (the channel
 * is all the app talks to), and `form-action 'none'` added; every other directive, the build's `frame-src`
 * included, as the build wrote it.
 */
export const tunnelPolicy = (policy: string, origin: string): string =>
  // The slot's origin and its sockets' form: browsers differ on whether `https:` covers `wss:`.
  connecting(policy, `${origin} ${origin.replace(/^http/, "ws")}`)

/**
 * A policy that connects only to `sources` and posts no form: its own `connect-src`,
 * `form-action` and `frame-ancestors` (which only a header can say) taken out, every other
 * directive as the build wrote it.
 */
export const connecting = (policy: string, sources: string): string => {
  const directives = policy
    .split(";")
    .map((directive) => directive.trim())
    .filter(Boolean)
    .filter((directive) => {
      const name = directive.split(/\s+/)[0]!.toLowerCase()
      return name !== "connect-src" && name !== "form-action" && name !== "frame-ancestors"
    })
  return [...directives, `connect-src ${sources}`, "form-action 'none'"].join("; ")
}

const escaped = (text: string): string =>
  text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

/**
 * The tunnel form of the build's `index.html`: its meta policy narrowed (`tunnelPolicy`), the
 * transport's meta tag, and the viewers' frame's address where the build has one. None for a
 * page with no meta policy, which is never served.
 */
export const tunnelIndex = (
  html: string,
  origin: string,
  viewerFrame: string | undefined,
): string | undefined => indexWith(html, (policy) => tunnelPolicy(policy, origin), viewerFrame)

/**
 * A page's tunnel form under the policy `narrow` makes of its own: that policy in its meta tag,
 * then the transport's meta tag and the viewers' frame's address. None for a page with no meta
 * policy.
 */
export const indexWith = (
  html: string,
  narrow: (policy: string) => string,
  viewerFrame: string | undefined,
): string | undefined => {
  const policy = pagePolicy(html)
  if (policy === undefined) return undefined
  const narrowed = narrow(policy)
  // The first meta tag that sets a policy, wherever its attributes stand; one in a comment is
  // left as it is, as a browser and `pagePolicy` skip it.
  let replaced = false
  const out = html.replace(/<!--[\s\S]*?-->|<meta\b[^>]*>/gi, (tag) => {
    if (tag.startsWith("<!--")) return tag
    if (replaced || !/http-equiv\s*=\s*["']?content-security-policy/i.test(tag)) return tag
    replaced = true
    const tags = [
      `<meta http-equiv="Content-Security-Policy" content="${escaped(narrowed)}" />`,
      transportMeta,
    ]
    if (viewerFrame !== undefined)
      tags.push(`<meta name="novadeck-viewer-frame" content="${viewerFramePath(viewerFrame)}" />`)
    return tags.join("\n    ")
  })
  return replaced && pagePolicy(out) === narrowed ? out : undefined
}

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex")

/**
 * The build under `folder` as a phone loads it over the tunnel at `origin`: every file but hidden
 * ones, `index.html` in its tunnel form with its policy as a header too, `frame-ancestors 'none'`
 * and COOP `same-origin`, and the viewers' frame page named by its hash. None for a folder with no
 * page to serve.
 */
export class TunnelPage {
  // The build as read for an origin (its index names it), and a read under way, by origin.
  private built:
    | {
        readonly origin: string
        readonly stamp: number | undefined
        readonly manifest: Manifest
        readonly files: Map<string, Uint8Array>
      }
    | undefined
  private building:
    | { readonly origin: string; readonly stamp: number | undefined; readonly read: Promise<Built> }
    | undefined

  /** Why the last read served nothing, in words for the log; a phone reads only that it failed. */
  why: string | undefined

  constructor(private readonly folder: string | undefined) {}

  /** The manifest for the slot at `origin`, or none without a build to serve. */
  async manifest(origin: string): Promise<Manifest | undefined> {
    return (await this.build(origin, await this.stamp()))?.manifest
  }

  /**
   * A file of the manifest, by its path, as it was hashed; none for any other path. The build the
   * last manifest named, so a phone's files match the manifest it was given.
   */
  async file(origin: string, path: string): Promise<Uint8Array | undefined> {
    const stamp = this.built?.origin === origin ? this.built.stamp : await this.stamp()
    return (await this.build(origin, stamp))?.files.get(path)
  }

  // When the build's index.html last changed: a rebuild in place is read again.
  private async stamp(): Promise<number | undefined> {
    if (this.folder === undefined) return undefined
    return stat(join(resolve(this.folder), "index.html")).then(
      (info) => info.mtimeMs,
      () => undefined,
    )
  }

  /** The build for `origin`, read once per origin and build: a new slot or relay reads it again. */
  private build(origin: string, stamp: number | undefined): Promise<Built> {
    if (this.built?.origin === origin && this.built.stamp === stamp)
      return Promise.resolve(this.built)
    if (this.building?.origin === origin && this.building.stamp === stamp) return this.building.read
    const read = this.read(origin).then(
      (built) => {
        if (this.building?.read === read) {
          this.built = built && { origin, stamp, ...built }
          this.building = undefined
        }
        return built
      },
      (error: unknown) => {
        if (this.building?.read === read) this.building = undefined
        throw error
      },
    )
    this.building = { origin, stamp, read }
    return read
  }

  private async read(origin: string): Promise<Built> {
    const refuse = (why: string): undefined => {
      this.why = why
      return undefined
    }
    if (this.folder === undefined) return refuse("This runner has no web build.")
    const root = await realpath(resolve(this.folder)).catch(() => undefined)
    if (root === undefined) return refuse(`The web build's folder isn't there: ${this.folder}`)
    const paths = await listed(root)
    const files = new Map<string, Uint8Array>()
    const entries: ManifestFile[] = []
    let total = 0
    // A file of the folder, by its path as listed (never decoded: these are names on disk); none
    // for a link that leads outside it or a file that can't be read, which is left out as
    // servePage would 404 it alone.
    const readIn = async (
      path: string,
    ): Promise<{ file: string; body: Uint8Array } | { refused: string } | undefined> => {
      const file = join(root, ...path.split("/"))
      const real = await realpath(file).catch(() => undefined)
      if (real === undefined || outside(root, real)) return undefined
      // A build too big to serve is refused before the file is read.
      const size = await stat(real).then(
        (info) => info.size,
        () => undefined,
      )
      if (size === undefined) return undefined
      if (size > maxFileBytes)
        return { refused: `${path} is over the 40 MiB a phone takes in one file.` }
      if (total + size > maxBytes) return { refused: "The web build is over 256 MiB." }
      return readFile(real).then(
        (body) => ({ file, body }),
        () => undefined,
      )
    }
    const frame = paths.includes("viewer-frame.html")
      ? await readIn("viewer-frame.html")
      : undefined
    if (frame !== undefined && "refused" in frame) return refuse(frame.refused)
    const viewerFrame = frame === undefined ? undefined : sha256(frame.body)
    for (const path of paths) {
      // The index's signed form (./build.ts), which this form never serves: it makes its own.
      if (path === tunnelIndexFile) continue
      // eslint-disable-next-line no-await-in-loop -- One file at a time, to bound memory.
      const read = await readIn(path)
      if (read !== undefined && "refused" in read) return refuse(read.refused)
      if (read === undefined) {
        if (path === "index.html") return refuse("The web build's index.html can't be read.")
        continue
      }
      const { file } = read
      let body = read.body
      let headers = pageHeaders(root, file, body)
      if (path === "index.html") {
        const html = tunnelIndex(Buffer.from(body).toString("utf8"), origin, viewerFrame)
        if (html === undefined || headers === undefined)
          return refuse("The web build's index.html sets no policy of its own.")
        body = Buffer.from(html, "utf8")
        headers = {
          ...headers,
          "Content-Security-Policy": `${pagePolicy(html)}; frame-ancestors 'none'`,
          "Cross-Origin-Opener-Policy": "same-origin",
        }
        // frame-ancestors says it now, as only a header can.
        delete headers["X-Frame-Options"]
      }
      // An HTML page with no policy of its own isn't served, as servePage refuses one.
      if (headers === undefined) continue
      total += body.byteLength
      if (entries.length >= maxFiles) return refuse("The web build has over 4096 files.")
      if (total > maxBytes) return refuse("The web build is over 256 MiB.")
      files.set(path, body)
      entries.push({ path, size: body.byteLength, sha256: sha256(body), headers })
    }
    if (!files.has("index.html")) return refuse("The web build has no index.html.")
    const build = createHash("sha256")
    for (const entry of entries) build.update(`${entry.path}\0${entry.sha256}\n`)
    const manifest: Manifest = {
      build: build.digest("hex").slice(0, 32),
      files: entries,
      ...(viewerFrame !== undefined && { viewerFrame }),
    }
    if (Buffer.byteLength(JSON.stringify(manifest)) > maxManifestBytes)
      return refuse("The web build's manifest is over the 4 MiB a phone takes.")
    this.why = undefined
    return { manifest, files }
  }
}

type Built = { readonly manifest: Manifest; readonly files: Map<string, Uint8Array> } | undefined

// Every regular file under `root`, by its path from there with `/` between parts, sorted; hidden
// files and folders (the build's `.vite/` manifest) left out.
export const listed = async (root: string): Promise<string[]> => {
  const out: string[] = []
  const walk = async (folder: string): Promise<void> => {
    // A folder that can't be read is left out, as its files would 404 alone.
    const entries = await readdir(folder, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue
      const full = join(folder, entry.name)
      // eslint-disable-next-line no-await-in-loop -- A folder at a time, in order.
      if (entry.isDirectory()) await walk(full)
      // A link that leads nowhere (or round in a loop) is left out, not the whole build.
      else if (
        entry.isFile() ||
        (entry.isSymbolicLink() &&
          // eslint-disable-next-line no-await-in-loop -- As above.
          (await stat(full).then(
            (info) => info.isFile(),
            () => false,
          )))
      ) {
        const path = relative(root, full).split(sep).join("/")
        if (pathOk(path)) out.push(path)
      }
    }
  }
  await walk(root)
  return out.toSorted()
}
