// The runner's own page (architecture/multi-runner-frontend.md, "Step 3b", 3b.1): the web build
// a phone or browser signs in on and follows machines from, served at `/` on the runner's
// listener while the person's Experimental Machines switch is on there, and 404 otherwise.
//
// The page's Content Security Policy is the build's own: each HTML file says it in a meta tag
// (build-kit's `contentSecurityPolicy`; a build for a runner to serve reaches `'self' wss:`), and
// the runner sends that policy as the response's header too, so the two can't drift and no
// policy is written twice. A page that says none isn't served.
import { readFile, stat } from "node:fs/promises"
import { extname, isAbsolute, relative, resolve, sep } from "node:path"

import type { Context, Hono } from "hono"

export type PageOptions = {
  /** The folder the web build is in, with its index.html at the top; none serves nothing. */
  readonly folder: string | undefined
  /** Whether the page is served now: the Machines switch, read at each request. */
  readonly enabled: () => boolean
}

// The files a web build holds, by extension; anything else is sent as bytes.
const types: Readonly<Record<string, string>> = {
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

// A meta tag that sets a policy, its attributes in either order.
const metaTag = /<meta\b[^>]*>/gi
const attribute = (tag: string, name: string): string | undefined =>
  new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(tag)?.slice(2).find(Boolean)

/** The Content Security Policy an HTML page sets in its own meta tag, as it says it. */
export const pagePolicy = (html: string): string | undefined => {
  for (const tag of html.match(metaTag) ?? []) {
    if (attribute(tag, "http-equiv")?.toLowerCase() !== "content-security-policy") continue
    const content = attribute(tag, "content")
      ?.replace(/&#39;|&apos;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&amp;/g, "&")
      .replace(/\s+/g, " ")
      .trim()
    if (content) return content
  }
  return undefined
}

// The file under `folder` a request's path names, or none for one that leaves it, names a
// hidden file or folder (the build's `.vite/` manifest), or can't be read as a path.
const fileOf = (folder: string, path: string): string | undefined => {
  let decoded: string
  try {
    decoded = decodeURIComponent(path)
  } catch {
    return undefined
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return undefined
  const parts = decoded.split("/").filter(Boolean)
  if (parts.some((part) => part.startsWith("."))) return undefined
  const file = resolve(folder, ...(parts.length === 0 ? ["index.html"] : parts))
  const inside = relative(folder, file)
  if (inside === "" || inside.startsWith(`..${sep}`) || inside === ".." || isAbsolute(inside))
    return undefined
  return file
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
      body = await readFile(file)
    } catch {
      return context.notFound()
    }
    const type = types[extname(file).toLowerCase()] ?? "application/octet-stream"
    const html = type.startsWith("text/html")
    const headers: Record<string, string> = {
      "Content-Type": type,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      // A page is the newest build at each load; its assets are named by their contents.
      "Cache-Control":
        html || !file.includes(`${sep}assets${sep}`)
          ? "no-store"
          : "public, max-age=31536000, immutable",
    }
    if (html) {
      const policy = pagePolicy(body.toString("utf8"))
      if (policy === undefined) return context.notFound()
      headers["Content-Security-Policy"] = policy
      // Its viewers' frames are its own; no other site frames it.
      headers["X-Frame-Options"] = "SAMEORIGIN"
    }
    // Hono answers a HEAD without the body, as Node's server does.
    return context.body(new Uint8Array(body), 200, headers)
  }
  app.on(["GET", "HEAD"], "*", serve)
}
