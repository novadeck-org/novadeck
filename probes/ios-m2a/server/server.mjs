// The probe's test origin server. One process answers for every host name the probe uses (the
// runner's /etc/hosts points them all at 127.0.0.1), over TLS with a certificate from a CA made in
// the job and trusted only by the job's simulator. It serves the pages in ./pages and nothing else:
// - /__server/ping        200, to check that a host name and the CA work before WebKit is involved;
// - /__sw/*               404 here, so only a page's service worker can answer it;
// - everything in ./pages with no-store, so a result never comes from a cache.
// Every request is appended to the log as one JSON line (host, path, user agent): the probe's raw
// evidence that a load reached the server, and of the user-agent token.
//
// Usage: node server.mjs --port 8443 --cert cert.pem --key key.pem --log requests.jsonl
//        node server.mjs --port 8480 --http            (local page checks, no TLS)

import { appendFileSync, readFileSync } from "node:fs"
import http from "node:http"
import https from "node:https"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const args = process.argv.slice(2)
const arg = (name, fallback) => {
  const at = args.indexOf(`--${name}`)
  return at === -1 ? fallback : args[at + 1]
}
const port = Number(arg("port", "8443"))
const plain = args.includes("--http")
const logFile = arg("log", "")
const pages = join(dirname(fileURLToPath(import.meta.url)), "pages")

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
}

// The pages the server knows, by path. Nothing is read from the request's path itself.
const files = {
  "/slot.html": "slot.html",
  "/channel.html": "channel.html",
  "/frame.html": "frame.html",
  "/viewer-frame.html": "viewer-frame.html",
  "/lib.js": "lib.js",
  "/sw.js": "sw.js",
}

// The real viewer frame's page allows no network and no other script. This one needs its inline
// script and nothing else, so it gets the same shape of policy.
const viewerPolicy = "default-src 'none'; script-src 'unsafe-inline'"

function log(entry) {
  if (!logFile) return
  appendFileSync(logFile, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`)
}

function handle(req, res) {
  const url = new URL(req.url, `https://${req.headers.host ?? "unknown"}`)
  const send = (status, type, body, extra = {}) => {
    res.writeHead(status, { "content-type": type, "cache-control": "no-store", ...extra })
    res.end(body)
    log({
      host: req.headers.host,
      method: req.method,
      path: url.pathname,
      query: url.search,
      status,
      ua: req.headers["user-agent"],
      dest: req.headers["sec-fetch-dest"],
      worker: req.headers["service-worker"],
    })
  }
  if (url.pathname === "/__server/ping") {
    return send(200, types[".json"], JSON.stringify({ server: true, host: req.headers.host }), {
      "access-control-allow-origin": "*",
    })
  }
  if (url.pathname.startsWith("/__sw/"))
    return send(404, types[".json"], JSON.stringify({ sw: false }))
  const name = files[url.pathname]
  if (!name) return send(404, "text/plain", "not found")
  const body = readFileSync(join(pages, name))
  const extra = name === "viewer-frame.html" ? { "content-security-policy": viewerPolicy } : {}
  return send(200, types[name.slice(name.lastIndexOf("."))], body, extra)
}

const server = plain
  ? http.createServer(handle)
  : https.createServer({ cert: readFileSync(arg("cert")), key: readFileSync(arg("key")) }, handle)

server.listen(port, "127.0.0.1", () => {
  console.log(`m2a probe server on ${plain ? "http" : "https"}://127.0.0.1:${port}`)
})
