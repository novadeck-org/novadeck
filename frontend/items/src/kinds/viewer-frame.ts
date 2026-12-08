import { useEffect, useState } from "react"

// The viewers' frame page. The app serves it beside its own page
// (frontend/ui/public/viewer-frame.html). Over the tunnel (architecture/tunnel-design.md, §6),
// the relay serves it instead, by its hash, at the path the page's meta tag names: no browser
// routes a sandboxed frame through the app's service worker. The runner's tunnel form of
// index.html adds that tag.

const named = (page: Document): string | undefined =>
  page.querySelector('meta[name="novadeck-viewer-frame"]')?.getAttribute("content")?.trim() ||
  undefined

/** The viewers' frame page's address: where the page's meta tag names it, else beside the app's. */
export const viewerFrameUrl = (page: Document = document): string =>
  new URL(named(page) ?? "viewer-frame.html", page.baseURI).href

// Whether the frame is there, asked once a page, and how long the relay has to say.
const askMs = 8_000
const asked = new WeakMap<Document, Promise<boolean>>()

/**
 * Whether the page's frame is there to load. It's false only where a relay answers that it has
 * no frame at the path named, as an old self-hosted relay without this release's hash does. A
 * frame the app serves itself, or one whose relay can't be reached now, counts as there: the
 * viewer's own start says what went wrong then.
 */
export const frameServed = (
  page: Document = document,
  fetcher: typeof fetch = fetch,
): Promise<boolean> => {
  const path = named(page)
  if (path === undefined) return Promise.resolve(true)
  const known = asked.get(page)
  if (known) return known
  const answer = fetcher(new URL(path, page.baseURI), {
    method: "HEAD",
    cache: "no-store",
    signal: AbortSignal.timeout(askMs),
  }).then(
    (response) => response.status !== 404,
    () => {
      // No answer now: the next viewer asks again.
      if (asked.get(page) === answer) asked.delete(page)
      return true
    },
  )
  asked.set(page, answer)
  return answer
}

/**
 * The demo's relay without this release's frame: every viewer opened next on `page` says the
 * relay needs an update, with its file to download, till the page loads again.
 */
export const missViewerFrame = (page: Document = document): void => {
  if (named(page) === undefined) {
    const meta = page.createElement("meta")
    meta.name = "novadeck-viewer-frame"
    meta.content = `/loader/viewer-frame/${"0".repeat(64)}.html`
    page.head.append(meta)
  }
  asked.set(page, Promise.resolve(false))
}

/** Whether the viewers' frame is there: undefined while that's being asked. */
export const useFrameServed = (page: Document = document): boolean | undefined => {
  const [served, setServed] = useState<boolean | undefined>(named(page) === undefined || undefined)
  useEffect(() => {
    let live = true
    void frameServed(page).then((answer) => live && setServed(answer))
    return () => {
      live = false
    }
  }, [page])
  return served
}
