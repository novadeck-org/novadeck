import { readFileSync } from "node:fs"

import { HttpResponse, http } from "msw"

import { context, describe, expect, it } from "../test"
import { server } from "../test/server"
import { compareVersions, ids, safeVersion, sources } from "./sources"
import { diff, seenKey, tick, type Env, type Seen } from "./watch"

const pins = JSON.parse(
  // Files are read as GitHub's API answers them, with LF, though a Windows checkout has CRLF.
  readFileSync(
    new URL("../../backend/runner/src/e2e/harnesses.json", import.meta.url),
    "utf8",
  ).replaceAll("\r\n", "\n"),
) as Record<string, { package?: string; releases?: Record<string, { manifest: string }> }>

const store = (initial?: Seen) => {
  const kept = new Map<string, string>()
  if (initial) kept.set(seenKey, JSON.stringify(initial))
  return {
    kept,
    get: async (key: string) => kept.get(key) ?? null,
    put: async (key: string, value: string) => {
      kept.set(key, value)
    },
  }
}

const latest: Record<string, string> = {
  claude: "2.1.337",
  codex: "0.174.0",
  agy: "1.5.24",
  opencode: "1.19.6",
  pi: "1.8.0",
}

// Each source answers its newest release; dispatches are recorded.
const sourcesAnswer = (versions: Record<string, string | number> = latest) => {
  const dispatched: unknown[] = []
  server.use(
    http.get("https://registry.npmjs.org/:name/latest", ({ params }) => {
      const id = ids.find(
        (each) =>
          sources[each].kind === "npm" &&
          (sources[each] as { package: string }).package ===
            decodeURIComponent(String(params.name)),
      )
      const version = id && versions[id]
      return version === 500 || !version
        ? new HttpResponse(null, { status: 500 })
        : HttpResponse.json({ name: params.name, version })
    }),
    http.get(
      "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json",
      () => HttpResponse.json({ version: versions.agy, url: "https://x.test/a", sha512: "0" }),
    ),
    http.post(
      "https://api.github.com/repos/test/repo/actions/workflows/harness-release.yml/dispatches",
      async ({ request }) => {
        dispatched.push(await request.json())
        return new HttpResponse(null, { status: 204 })
      },
    ),
  )
  return dispatched
}

const env = (seen?: Seen): Env & { SEEN: ReturnType<typeof store> } => ({
  SEEN: store(seen),
  GITHUB_TOKEN: "fixture-token",
  REPOSITORY: "test/repo",
  WORKFLOW: "harness-release.yml",
})

const deps = () => {
  const lines: string[] = []
  return { lines, fetch: globalThis.fetch, log: (line: string) => lines.push(line) }
}

describe("The harness release watch", () => {
  context("its sources", () => {
    it("read every pinned harness where harnesses.json says it is published", () => {
      expect([...ids].toSorted()).toEqual(Object.keys(pins).toSorted())
      for (const id of ids) {
        const source = sources[id]
        if (source.kind === "npm") expect(source.package).toBe(pins[id]?.package)
        else
          expect(Object.values(pins[id]?.releases ?? {}).map((each) => each.manifest)).toContain(
            source.url,
          )
      }
    })

    it("compare versions by their numbers, a pre-release before its release", () => {
      expect(compareVersions("1.10.0", "1.9.3")).toBeGreaterThan(0)
      expect(compareVersions("2.1.336", "2.1.337")).toBeLessThan(0)
      expect(compareVersions("1.5.24", "1.5.24")).toBe(0)
      expect(compareVersions("1.2.0-beta.1", "1.2.0")).toBeLessThan(0)
      expect(compareVersions("1.2.0-beta.10", "1.2.0-beta.9")).toBeGreaterThan(0)
    })

    it("take only plain versions, which go in branch names and inputs", () => {
      expect(safeVersion("0.175.0", "npm")).toBe("0.175.0")
      expect(() => safeVersion("1.0; rm -rf /", "npm")).toThrow(/no plain version/)
      expect(() => safeVersion(undefined, "npm")).toThrow(/no plain version/)
    })
  })

  context("diffing what it read against what it saw", () => {
    it("dispatches each harness whose newest release is newer than the one seen", () => {
      const result = diff(
        { claude: "2.1.336", codex: "0.174.0", pi: "1.8.0" },
        { claude: "2.1.337", codex: "0.174.0", pi: "1.9.0" },
      )
      expect(result.dispatch).toEqual([
        { harness: "claude", version: "2.1.337" },
        { harness: "pi", version: "1.9.0" },
      ])
      expect(result.seen).toEqual({ claude: "2.1.337", codex: "0.174.0", pi: "1.9.0" })
    })

    it("records a harness seen for the first time without dispatching it", () => {
      const result = diff({}, { claude: "2.1.337", agy: "1.5.24" })
      expect(result.dispatch).toEqual([])
      expect(result.seen).toEqual({ claude: "2.1.337", agy: "1.5.24" })
    })

    it("records a release that moved back, without dispatching it", () => {
      const result = diff({ opencode: "1.19.7" }, { opencode: "1.19.6" })
      expect(result.dispatch).toEqual([])
      expect(result.seen).toEqual({ opencode: "1.19.6" })
    })

    it("keeps what was seen of a harness it couldn't read", () => {
      const result = diff({ codex: "0.174.0" }, {})
      expect(result).toEqual({ dispatch: [], seen: { codex: "0.174.0" } })
    })
  })

  context("a tick", () => {
    it("dispatches Harness Release for a new release and records it", async () => {
      const dispatched = sourcesAnswer({ ...latest, claude: "2.1.338" })
      const watch = env(latest)

      await tick(watch, deps())

      expect(dispatched).toEqual([
        { ref: "main", inputs: { harness: "claude", version: "2.1.338" } },
      ])
      expect(JSON.parse(watch.SEEN.kept.get(seenKey)!)).toEqual({ ...latest, claude: "2.1.338" })
    })

    it("on its first run records every harness and dispatches none", async () => {
      const dispatched = sourcesAnswer()
      const watch = env()

      await tick(watch, deps())

      expect(dispatched).toEqual([])
      expect(JSON.parse(watch.SEEN.kept.get(seenKey)!)).toEqual(latest)
    })

    it("writes nothing when nothing changed", async () => {
      sourcesAnswer()
      const watch = env(latest)
      const put = watch.SEEN.put
      let writes = 0
      watch.SEEN.put = async (key, value) => {
        writes += 1
        await put(key, value)
      }
      const said = deps()

      await tick(watch, said)

      expect(writes).toBe(0)
      expect(said.lines.at(-1)).toMatch(/^Nothing new/)
    })

    it("skips a source that fails and keeps what it saw of it", async () => {
      const dispatched = sourcesAnswer({ ...latest, codex: 500, pi: "1.8.1" })
      const watch = env(latest)
      const said = deps()

      await tick(watch, said)

      expect(dispatched).toEqual([{ ref: "main", inputs: { harness: "pi", version: "1.8.1" } }])
      expect(JSON.parse(watch.SEEN.kept.get(seenKey)!)).toEqual({ ...latest, pi: "1.8.1" })
      expect(said.lines.some((line) => line.startsWith("codex: not read"))).toBe(true)
    })

    it("leaves a refused dispatch unseen, to try again, and fails the tick", async () => {
      sourcesAnswer({ ...latest, claude: "2.1.338", pi: "1.8.1" })
      server.use(
        http.post(
          "https://api.github.com/repos/test/repo/actions/workflows/harness-release.yml/dispatches",
          async ({ request }) => {
            const { inputs } = (await request.json()) as { inputs: { harness: string } }
            return inputs.harness === "claude"
              ? HttpResponse.json({ message: "Bad credentials" }, { status: 401 })
              : new HttpResponse(null, { status: 204 })
          },
        ),
      )
      const watch = env(latest)

      await expect(tick(watch, deps())).rejects.toThrow(
        /refused to dispatch.*claude 2\.1\.338.*401/,
      )
      expect(JSON.parse(watch.SEEN.kept.get(seenKey)!)).toEqual({ ...latest, pi: "1.8.1" })
    })

    it("sees every harness anew when its record can't be read", async () => {
      const dispatched = sourcesAnswer()
      const watch = env()
      watch.SEEN.kept.set(seenKey, "not json")

      await tick(watch, deps())

      expect(dispatched).toEqual([])
      expect(JSON.parse(watch.SEEN.kept.get(seenKey)!)).toEqual(latest)
    })
  })
})
