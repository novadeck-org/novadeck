import { cpSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

import { HttpResponse, http } from "msw"
import { afterEach } from "vitest"

import { describe, expect, it } from "../test"
import { server } from "../test/server"
import { differences, type Source } from "./check.ts"

const vector = resolve(import.meta.dirname, "../../backend/runner/src/tunnel/vector")
const source = JSON.parse(readFileSync(join(vector, "source.json"), "utf8")) as Source
const api = "https://api.github.test"
const raw = "https://raw.github.test"

const folders: string[] = []
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})
const copy = (): string => {
  const folder = mkdtempSync(join(tmpdir(), "novadeck-vector-copy-"))
  folders.push(folder)
  cpSync(vector, folder, { recursive: true })
  return folder
}

// The commit as GitHub would answer for it: the copy's own files, and those it leaves out.
const upstream = (more: Record<string, string> = {}, status = 200): void => {
  const files = [
    "build.manifest",
    "build.sig",
    "build.statement",
    "expected.json",
    "public-key.json",
    "web/assets/app.js",
    "web/assets/worker.js",
    "web/index.tunnel.html",
  ]
  server.use(
    http.get(`${api}/repos/${source.repository}/git/trees/${source.commit}`, ({ request }) =>
      status !== 200
        ? new HttpResponse(null, { status })
        : HttpResponse.json({
            // The token goes to GitHub's API alone.
            token: request.headers.get("authorization"),
            truncated: false,
            tree: [
              { path: source.folder, type: "tree" },
              { path: "README.md", type: "blob" },
              ...[...files, ...source.without, ...Object.keys(more)].map((path) => ({
                path: `${source.folder}/${path}`,
                type: "blob",
              })),
            ],
          }),
    ),
    http.get(`${raw}/${source.repository}/${source.commit}/${source.folder}/*`, ({ request }) => {
      expect(request.headers.get("authorization")).toBeNull()
      const path = new URL(request.url).pathname.split(`${source.folder}/`)[1]!
      const bytes = more[path] ?? readFileSync(join(vector, ...path.split("/")))
      return new HttpResponse(new Uint8Array(Buffer.from(bytes)))
    }),
  )
}

describe("the runner's copy of the shared signed-build vector", () => {
  it("pins a commit of novadeck-link, and leaves out only the key that signed it", () => {
    expect(source).toEqual({
      repository: "novadeck-org/novadeck-link",
      commit: expect.stringMatching(/^[0-9a-f]{40}$/),
      folder: "loader/test/signed/vector",
      without: ["build.sig.der", "test-only-private-key.pem"],
    })
  })

  it("is the commit's folder, byte for byte", async () => {
    upstream()
    expect(await differences(copy(), "token", api, raw)).toEqual([])
  })

  it("says each file that differs, is missing or is its own", async () => {
    const folder = copy()
    writeFileSync(join(folder, "build.manifest"), "{}\n")
    unlinkSync(join(folder, "web", "assets", "worker.js"))
    writeFileSync(join(folder, "web", "extra.js"), "")
    upstream({ "web/new.js": "new" })
    expect(await differences(folder, undefined, api, raw)).toEqual([
      "web/extra.js is in the copy alone.",
      "build.manifest isn't the commit's.",
      "web/assets/worker.js is in the commit alone.",
      "web/new.js is in the commit alone.",
    ])
  })

  it("says a line ending changed on the way as a difference", async () => {
    const folder = copy()
    const statement = readFileSync(join(folder, "build.statement"), "utf8")
    writeFileSync(join(folder, "build.statement"), statement.replaceAll("\n", "\r\n"))
    upstream()
    expect(await differences(folder, undefined, api, raw)).toEqual([
      "build.statement isn't the commit's.",
    ])
  })

  it("concludes nothing from a commit it can't find or a pin that names none", async () => {
    upstream({}, 404)
    expect(await differences(copy(), undefined, api, raw)).toEqual([
      `${source.repository} has no commit ${source.commit} (404).`,
    ])
    const folder = copy()
    writeFileSync(join(folder, "source.json"), JSON.stringify({ ...source, commit: "main" }))
    expect(await differences(folder, undefined, api, raw)).toEqual([
      "source.json pins no commit: it must name all 40 characters of one.",
    ])
  })
})
