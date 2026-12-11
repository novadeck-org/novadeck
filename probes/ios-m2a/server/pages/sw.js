// The probe's service worker. It stands in for a slot's worker: it takes control of its pages,
// answers one path the server never answers (so an answer proves the worker did it), and serves a
// whole page itself, as the real worker serves /app/. Its id is made once, at install, and kept in
// the Cache API, so a second start of the same store answers with the same id.

const ID_PATH = "/__swid"

async function workerId() {
  const cache = await caches.open("m2a")
  const hit = await cache.match(ID_PATH)
  if (hit) return hit.text()
  const id = crypto.randomUUID()
  await cache.put(ID_PATH, new Response(id))
  return id
}

self.addEventListener("install", (event) => {
  event.waitUntil(workerId().then(() => self.skipWaiting()))
})

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim())
})

const json = (value) =>
  new Response(JSON.stringify(value), {
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  })

// The page the worker serves on its own. It reports like every other probe page.
const appPage = (id) => `<!doctype html>
<meta charset="utf-8">
<title>starting</title>
<script>
  document.title = "M2A:" + JSON.stringify({
    id: new URLSearchParams(location.search).get("id") || "",
    host: location.host,
    swpage: true,
    swid: ${JSON.stringify(id)},
    ctl: !!navigator.serviceWorker.controller,
  })
</script>`

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname === "/__sw/ping") {
    event.respondWith(
      workerId().then((id) => json({ sw: true, swid: id, scope: self.registration.scope })),
    )
  } else if (url.pathname === "/__sw/app") {
    event.respondWith(
      workerId().then(
        (id) =>
          new Response(appPage(id), {
            headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
          }),
      ),
    )
  }
})
