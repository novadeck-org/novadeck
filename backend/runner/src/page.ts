// The runner's own page (architecture/multi-runner-frontend.md, "Step 3b", 3b.1): the web build
// a phone or browser signs in on and follows machines from, served at `/` on the runner's
// listener while the person's Experimental Machines switch is on there, and 404 otherwise.
//
// The page's Content Security Policy is the build's own: each HTML file says it in a meta tag
// (build-kit's `contentSecurityPolicy`; a build for a runner to serve reaches `'self' wss:`), and
// the runner sends that policy as the response's header too, so the two can't drift and no
// policy is written twice. A page that says none isn't served.
import { readFileSync, statSync } from "node:fs"
import { readFile, realpath, stat } from "node:fs/promises"
import { extname, isAbsolute, relative, resolve, sep } from "node:path"

import type { Context, Hono } from "hono"

export type PageOptions = {
  /** The folder the web build is in, with its index.html at the top; none serves nothing. */
  readonly folder: string | undefined
  /** Whether the page is served now: the Machines switch, read at each request. */
  readonly enabled: () => boolean
}

// The files a web build holds, by extension; anything else is sent as bytes.
export const types: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".map": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".webp": "image/webp",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".wasm": "application/wasm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".txt": "text/plain; charset=utf-8",
}

/**
 * The index a phone loads over the tunnel, written beside `index.html` when the page is built
 * (tunnel/build.ts). Only the tunnel serves it, as `index.html`: the page itself never does.
 */
export const tunnelIndexFile = "index.tunnel.html"

// A meta tag that sets a policy, its attributes in either order; an attribute's name stands
// after a space, so `data-content` is no `content`.
const metaTag = /<meta\b[^>]*>/gi
const attribute = (tag: string, name: string): string | undefined =>
  new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(tag)?.slice(2).find(Boolean)

// An attribute's text as the browser reads it: its character references decoded.
const decoded = (text: string): string =>
  text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, decimal: string) => String.fromCodePoint(Number(decimal)))
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")

/**
 * The Content Security Policy an HTML page sets in its own meta tag, as it says it: in its head,
 * outside comments, where the browser reads one.
 */
export const pagePolicy = (html: string): string | undefined => {
  const uncommented = html.replace(/<!--[\s\S]*?(?:-->|$)/g, "")
  const head = uncommented.split(/<\/head\s*>|<body\b/i)[0]!
  for (const tag of head.match(metaTag) ?? []) {
    const equiv = attribute(tag, "http-equiv")
    if (equiv === undefined || decoded(equiv).toLowerCase() !== "content-security-policy") continue
    const content = attribute(tag, "content")
    if (content === undefined) continue
    const policy = decoded(content).replace(/\s+/g, " ").trim()
    if (policy) return policy
  }
  return undefined
}

/** Whether `folder` holds a page to serve: an index.html that says its own policy. */
export const pageIn = (folder: string | undefined): boolean => {
  if (folder === undefined) return false
  const index = resolve(folder, "index.html")
  try {
    return statSync(index).isFile() && pagePolicy(readFileSync(index, "utf8")) !== undefined
  } catch {
    return false
  }
}

// The file under `folder` a request's path names, or none for one that leaves it, names a
// hidden file or folder (the build's `.vite/` manifest) or the tunnel's index, or can't be read
// as a path.
export const fileOf = (folder: string, path: string): string | undefined => {
  let text: string
  try {
    text = decodeURIComponent(path)
  } catch {
    return undefined
  }
  if (text.includes("\0") || text.includes("\\")) return undefined
  const parts = text.split("/").filter(Boolean)
  if (parts.some((part) => part.startsWith("."))) return undefined
  // The tunnel's index is no page of this address, under whatever name the disk reads it by:
  // in another case, or, on Windows, with dots or spaces after it or as its unnamed stream.
  if (parts.length === 1 && diskName(parts[0]!) === tunnelIndexFile) return undefined
  const file = resolve(folder, ...(parts.length === 0 ? ["index.html"] : parts))
  return outside(folder, file) ? undefined : file
}

// A file's name as the least exact disk reads it: without a stream's name (`name::$DATA`) or
// the dots and spaces Windows drops from a name's end, in lower case.
const diskName = (name: string): string =>
  name
    .split(":")[0]!
    .replace(/[. ]+$/, "")
    .toLowerCase()

// Whether `file` is anywhere but under `folder`.
export const outside = (folder: string, file: string): boolean => {
  const inside = relative(folder, file)
  return inside === "" || inside.startsWith(`..${sep}`) || inside === ".." || isAbsolute(inside)
}

/**
 * The headers a file of the page under `folder` is served with: its type, and an HTML page's own
 * policy as a header too; none for an HTML page that says no policy, which isn't served.
 */
export const pageHeaders = (
  folder: string,
  file: string,
  body: Uint8Array,
): Record<string, string> | undefined => {
  const type = types[extname(file).toLowerCase()] ?? "application/octet-stream"
  const html = type.startsWith("text/html")
  const headers: Record<string, string> = {
    "Content-Type": type,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    // A page is the newest build at each load; its assets are named by their contents.
    "Cache-Control":
      html || relative(folder, file).split(sep)[0] !== "assets"
        ? "no-store"
        : "public, max-age=31536000, immutable",
  }
  if (html) {
    const policy = pagePolicy(Buffer.from(body).toString("utf8"))
    if (policy === undefined) return undefined
    headers["Content-Security-Policy"] = policy
    // Its viewers' frames are its own; no other site frames it.
    headers["X-Frame-Options"] = "SAMEORIGIN"
  }
  return headers
}

/** Serves the page at `/` on `app`, after its API routes, as `options` say. */
export const servePage = (app: Hono, options: PageOptions): void => {
  const folder = options.folder === undefined ? undefined : resolve(options.folder)
  const serve = async (context: Context) => {
    if (folder === undefined || !options.enabled()) return context.notFound()
    const file = fileOf(folder, context.req.path)
    if (file === undefined) return context.notFound()
    let body: Buffer
    try {
      if (!(await stat(file)).isFile()) return context.notFound()
      // A link in the folder leads nowhere outside it.
      const [real, root] = await Promise.all([realpath(file), realpath(folder)])
      if (outside(root, real)) return context.notFound()
      body = await readFile(real)
    } catch {
      return context.notFound()
    }
    const headers = pageHeaders(folder, file, body)
    if (headers === undefined) return context.notFound()
    const policy = headers["Content-Security-Policy"]
    const host = context.req.header("host")
    if (policy && host) {
      const httpOrigin = `http://${host}`
      const wsOrigin = `ws://${host}`
      if (!policy.includes(wsOrigin)) {
        headers["Content-Security-Policy"] = policy.replace(
          /connect-src ([^;]+)/,
          `connect-src $1 ${httpOrigin} ${wsOrigin}`,
        )
      }
    }
    let served = body
    if (headers["Content-Type"]?.startsWith("text/html")) {
      const polyfill = '<script src="/crypto-randomuuid-polyfill.js"></script>'
      let text = Buffer.from(body).toString("utf8")
      // Only the response header sets CSP; a meta tag would intersect with it in the browser.
      text = text.replace(/<meta\s+http-equiv=["']Content-Security-Policy["'][^>]*>\s*/gi, "")
      served = Buffer.from(text.replace(/<head(\s[^>]*)?>/i, (head) => `${head}${polyfill}`))
    }
    // Hono answers a HEAD without the body, as Node's server does.
    return context.body(new Uint8Array(served), 200, headers)
  }
  app.on(["GET", "HEAD"], "*", serve)
}
