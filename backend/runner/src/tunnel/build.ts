// The web build a release signs (architecture/signed-builds-rfc.md, §2): the page's folder,
// `web/`, and beside it, never in it, the two files that say exactly what it holds:
//
//   build.manifest    the bytes a release signs over, through the statement: every file a phone
//                     may ask for, by the `path` it asks with and the `file` of `web/` that
//                     answers, with its size, hash and headers. `index.html` is answered by
//                     `index.tunnel.html`, the index's tunnel form, written here too.
//   build.statement   the format on a line, then on the next the version, the commit and the
//                     manifest's hash. Its SHA-256 is the build's id.
//   build.sig         a release's signature over the statement, as 64 bytes; a build from source
//                     has none.
//
// They are written once, where the page is built (scripts/build-server/web.ts), and every
// package carries them as they are: nothing here depends on the slot a phone comes through.
import { createHash } from "node:crypto"
import { lstat, readFile, realpath, rm, stat, writeFile } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"

import { outside, pageHeaders, pagePolicy, tunnelIndexFile } from "../page.js"
import {
  connecting,
  indexWith,
  listed,
  maxBytes,
  maxFileBytes,
  maxFiles,
  maxManifestBytes,
  pathOk,
} from "./page.js"

/** The statement's first line: what it states, and the format it states it in. */
export const statementFormat = "novadeck-web-build/1"

/** The files beside `web/`. */
export const manifestFile = "build.manifest"
export const statementFile = "build.statement"
export const signatureFile = "build.sig"

/** What the tunnel form of the index connects to: the slot it is served at, and sockets. */
export const signedSources = "'self' wss:"

/** A file of the build, as the signed manifest lists it. */
export type BuildFile = {
  /** The path a phone asks for. */
  readonly path: string
  /** The file of `web/` that answers it. */
  readonly file: string
  readonly size: number
  readonly sha256: string
  readonly headers: Readonly<Record<string, string>>
}

/** The manifest's own shape, once parsed. */
export type BuildManifest = {
  readonly files: readonly BuildFile[]
  /** The viewers' frame page's SHA-256, which the relay serves at `/loader/viewer-frame/<hash>.html`. */
  readonly viewerFrame?: string
}

/** What a build is of. */
export type BuildSource = { readonly version: string; readonly commit: string }

/** A build as its files beside `web/` say it, their bytes kept exactly as read. */
export type Build = BuildSource &
  BuildManifest & {
    /** The SHA-256 of the statement's bytes, in hex. */
    readonly id: string
    readonly statement: Uint8Array
    readonly manifest: Uint8Array
    /** A release's signature, as P1363: 64 bytes. */
    readonly signature?: Uint8Array
  }

export type Refused = { readonly refused: string }

const sha256 = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex")

const utf8 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, "utf8"))

const beside = (web: string, name: string): string => join(dirname(resolve(web)), name)

/**
 * The index's tunnel form: its policy connecting only to `signedSources` and posting no form,
 * the transport's meta tag, and the viewers' frame's address where the build has one. None for a
 * page with no meta policy.
 */
export const signedIndex = (html: string, viewerFrame: string | undefined): string | undefined =>
  indexWith(html, (policy) => connecting(policy, signedSources), viewerFrame)

// An object's entries in the order of their names, so the same headers are the same bytes.
const sorted = (record: Readonly<Record<string, string>>): Record<string, string> =>
  Object.fromEntries(Object.entries(record).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))

/** The statement's bytes for a manifest's. */
export const statementOf = (source: BuildSource, manifest: Uint8Array): Uint8Array =>
  utf8(
    `${statementFormat}\n${JSON.stringify({
      version: source.version,
      commit: source.commit,
      manifest: sha256(manifest),
    })}\n`,
  )

/**
 * Writes the build of the page in `web`: `index.tunnel.html` in it, and `build.manifest` and
 * `build.statement` beside it, with no signature. It throws, in words, for a folder that isn't
 * a page a phone could load: the build fails rather than a phone's visit.
 */
export const writeBuild = async (web: string, source: BuildSource): Promise<Build> => {
  const root = await realpath(resolve(web))
  // The last build's own index, which is made again from this one's.
  await rm(join(root, tunnelIndexFile), { force: true })
  const read = async (path: string): Promise<Uint8Array> => {
    const file = join(root, ...path.split("/"))
    // A link's bytes are another file's: a package may carry the link, not what it led to.
    if (!(await lstat(file)).isFile()) throw new Error(`${path} is a link, not a file.`)
    return readFile(file)
  }
  const paths = await listed(root)
  if (!paths.includes("index.html")) throw new Error(`No index.html in ${root}.`)
  const viewerFrame = paths.includes("viewer-frame.html")
    ? sha256(await read("viewer-frame.html"))
    : undefined
  const html = signedIndex(Buffer.from(await read("index.html")).toString("utf8"), viewerFrame)
  if (html === undefined) throw new Error("index.html sets no policy of its own.")
  const index = Buffer.from(html, "utf8")
  await writeFile(join(root, tunnelIndexFile), index)

  const files: BuildFile[] = []
  let total = 0
  for (const path of paths) {
    // The page's own index is never a phone's: its tunnel form answers `index.html`.
    const tunnel = path === "index.html"
    // eslint-disable-next-line no-await-in-loop -- One file at a time, to bound memory.
    const body = tunnel ? index : await read(path)
    const file = tunnel ? tunnelIndexFile : path
    let headers = pageHeaders(root, join(root, ...file.split("/")), body)
    // An HTML page with no policy of its own isn't served, as servePage refuses one.
    if (headers === undefined) continue
    if (tunnel) {
      headers = {
        ...headers,
        // frame-ancestors says it, as only a header can, in place of X-Frame-Options.
        "Content-Security-Policy": `${pagePolicy(html)}; frame-ancestors 'none'`,
        "Cross-Origin-Opener-Policy": "same-origin",
      }
      delete headers["X-Frame-Options"]
    }
    if (body.byteLength > maxFileBytes)
      throw new Error(`${path} is over the 40 MiB a phone takes in one file.`)
    total += body.byteLength
    files.push({
      path,
      file,
      size: body.byteLength,
      sha256: sha256(body),
      headers: sorted(headers),
    })
  }
  if (files.length > maxFiles) throw new Error("The web build has over 4096 files.")
  if (total > maxBytes) throw new Error("The web build is over 256 MiB.")

  const manifest = utf8(
    `${JSON.stringify({ files, ...(viewerFrame !== undefined && { viewerFrame }) })}\n`,
  )
  const statement = statementOf(source, manifest)
  // What a phone is sent in one answer: both, and a signature's 64 bytes.
  if (manifest.byteLength + statement.byteLength + 64 > maxManifestBytes)
    throw new Error("The web build's manifest is over the 4 MiB a phone takes.")
  // Beside `web` as it was named, where a reader looks, even when that is a link to the folder.
  await writeFile(beside(web, manifestFile), manifest)
  await writeFile(beside(web, statementFile), statement)
  // A signature is of another build's statement.
  await rm(beside(web, signatureFile), { force: true })
  return {
    ...source,
    id: sha256(statement),
    statement,
    manifest,
    files,
    ...(viewerFrame !== undefined && { viewerFrame }),
  }
}

const hash = /^[0-9a-f]{64}$/

/** What a statement's bytes state, or none for bytes that are no statement. */
export const readStatement = (
  bytes: Uint8Array,
): (BuildSource & { readonly manifest: string }) | undefined => {
  const text = Buffer.from(bytes).toString("utf8")
  const start = `${statementFormat}\n`
  if (!text.startsWith(start) || !text.endsWith("\n")) return undefined
  let stated: unknown
  try {
    stated = JSON.parse(text.slice(start.length, -1))
  } catch {
    return undefined
  }
  if (typeof stated !== "object" || stated === null) return undefined
  const { version, commit, manifest } = stated as Record<string, unknown>
  if (typeof version !== "string" || typeof commit !== "string") return undefined
  if (typeof manifest !== "string" || !hash.test(manifest)) return undefined
  return { version, commit, manifest }
}

/** What a manifest's bytes list, or none for bytes that are no manifest a phone would take. */
export const readManifest = (bytes: Uint8Array): BuildManifest | undefined => {
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(bytes).toString("utf8"))
  } catch {
    return undefined
  }
  if (typeof parsed !== "object" || parsed === null) return undefined
  const { files, viewerFrame } = parsed as Record<string, unknown>
  if (!Array.isArray(files) || files.length > maxFiles) return undefined
  if (viewerFrame !== undefined && (typeof viewerFrame !== "string" || !hash.test(viewerFrame)))
    return undefined
  const paths = new Set<string>()
  const entries: BuildFile[] = []
  let total = 0
  for (const entry of files as unknown[]) {
    if (typeof entry !== "object" || entry === null) return undefined
    const { path, file, size, sha256: sum, headers } = entry as Record<string, unknown>
    if (typeof path !== "string" || !pathOk(path) || paths.has(path)) return undefined
    if (typeof file !== "string" || !pathOk(file)) return undefined
    if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) return undefined
    if (size > maxFileBytes) return undefined
    if (typeof sum !== "string" || !hash.test(sum)) return undefined
    if (typeof headers !== "object" || headers === null || Array.isArray(headers)) return undefined
    if (Object.values(headers).some((value) => typeof value !== "string")) return undefined
    paths.add(path)
    total += size
    entries.push({ path, file, size, sha256: sum, headers: headers as Record<string, string> })
  }
  if (total > maxBytes || !paths.has("index.html")) return undefined
  return { files: entries, ...(typeof viewerFrame === "string" && { viewerFrame }) }
}

/**
 * The build the files beside `web` state, or why, in words, they state none: a statement and
 * the manifest it names, and a release's signature where there is one. The folder's own files
 * aren't read: `buildFiles` checks them.
 */
export const readBuild = async (web: string): Promise<Build | Refused> => {
  const bytes = (name: string): Promise<Uint8Array | undefined> =>
    readFile(beside(web, name)).then(
      (read) => new Uint8Array(read),
      () => undefined,
    )
  const [statement, manifest, signature] = await Promise.all([
    bytes(statementFile),
    bytes(manifestFile),
    bytes(signatureFile),
  ])
  if (statement === undefined) return { refused: `There's no ${statementFile} beside ${web}.` }
  if (manifest === undefined) return { refused: `There's no ${manifestFile} beside ${web}.` }
  if (manifest.byteLength + statement.byteLength + 64 > maxManifestBytes)
    return { refused: `${manifestFile} is over the 4 MiB a phone takes.` }
  const stated = readStatement(statement)
  if (stated === undefined) return { refused: `${statementFile} isn't a build's statement.` }
  if (stated.manifest !== sha256(manifest))
    return { refused: `${statementFile} names another ${manifestFile} than the one beside it.` }
  const contents = readManifest(manifest)
  if (contents === undefined) return { refused: `${manifestFile} isn't a build's manifest.` }
  if (signature !== undefined && signature.byteLength !== 64)
    return {
      refused: `${signatureFile} isn't a signature: it holds ${signature.byteLength} bytes.`,
    }
  return {
    version: stated.version,
    commit: stated.commit,
    ...contents,
    id: sha256(statement),
    statement,
    manifest,
    ...(signature !== undefined && { signature }),
  }
}

/**
 * The folder check: every file `build` lists, read from `web` and held to its size and hash, by
 * the path a phone asks for; or the first one that is missing or isn't the bytes the build
 * names, in words.
 */
export const buildFiles = async (
  web: string,
  build: BuildManifest,
): Promise<Map<string, Uint8Array> | Refused> => {
  const root = await realpath(resolve(web)).catch(() => undefined)
  if (root === undefined) return { refused: `The web build's folder isn't there: ${web}` }
  const files = new Map<string, Uint8Array>()
  for (const entry of build.files) {
    const file = join(root, ...entry.file.split("/"))
    // eslint-disable-next-line no-await-in-loop -- One file at a time, to bound memory.
    const real = await realpath(file).catch(() => undefined)
    if (real === undefined || outside(root, real))
      return { refused: `The web build has no ${entry.file}.` }
    // A file of another size is refused before it is read.
    // eslint-disable-next-line no-await-in-loop -- As above.
    const size = await stat(real).then(
      (info) => (info.isFile() ? info.size : undefined),
      () => undefined,
    )
    if (size === undefined) return { refused: `The web build has no ${entry.file}.` }
    if (size !== entry.size)
      return { refused: `${entry.file} isn't the file this build was made with.` }
    // eslint-disable-next-line no-await-in-loop -- As above.
    const body = await readFile(real).catch(() => undefined)
    if (body === undefined) return { refused: `${entry.file} can't be read.` }
    if (body.byteLength !== entry.size || sha256(body) !== entry.sha256)
      return { refused: `${entry.file} isn't the file this build was made with.` }
    files.set(entry.path, new Uint8Array(body))
  }
  return files
}
