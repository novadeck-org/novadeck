import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"

import { HttpResponse, http } from "msw"

import { parseRegister } from "../flakes/match"
import { context, describe, expect, it } from "../test"
import { server } from "../test/server"
import { github } from "./github"
import { follow, pinsPath, type Deps } from "./main"
import { branchOf, labels, marker, type Issue, type Pull } from "./release"
import { compareVersions } from "./sources"

const api = "https://api.github.test"
const repo = "test/repo"
const base = `${api}/repos/${repo}`

// Files are read as GitHub's API answers them, with LF, though a Windows checkout has CRLF.
const pinsText = readFileSync(
  new URL("../../backend/runner/src/e2e/harnesses.json", import.meta.url),
  "utf8",
).replaceAll("\r\n", "\n")
const pinned = (JSON.parse(pinsText) as Record<string, { version: string }>).codex!.version
// A release just after the pin.
const next = pinned.replace(/\d+$/, (last) => String(Number(last) + 1))

type Fake = {
  issues: (Issue & { title?: string; labels?: unknown })[]
  pulls: (Pull & { title?: string; body?: string })[]
  /** Each attempt's conclusion, in turn. */
  conclusions: string[]
  attempt: number
  reruns: number
  dispatched: unknown[]
  comments: { issue: number; body: string }[]
  closed: number[]
  trees: unknown[]
  refs: unknown[]
  harness?: string
  version?: string
}

const log = (version: string, failing: boolean, harness = "codex") =>
  [
    `2026-12-04T10:00:00.0000000Z ${harness} ${version}: /cache/${harness}/bin`,
    ...(failing
      ? [
          " FAIL  src/e2e/codex.e2e.ts > Codex > answers a question",
          "AssertionError: expected 'idle' to be 'working'",
          "⎯⎯⎯⎯⎯⎯⎯",
        ]
      : []),
  ].join("\n")

// GitHub, as far as Harness Release reaches it: one E2E run, whose attempts end as
// `conclusions` say.
const fakeGitHub = (fake: Fake) => {
  const failing = () => fake.conclusions[fake.attempt - 1] !== "success"
  server.use(
    http.get(`${base}/contents/*`, ({ request }) => {
      const path = decodeURIComponent(new URL(request.url).pathname.split("/contents/")[1]!)
      const text =
        path === pinsPath
          ? pinsText
          : readFileSync(new URL(`../../${path}`, import.meta.url), "utf8").replaceAll("\r\n", "\n")
      return HttpResponse.json({ content: Buffer.from(text).toString("base64") })
    }),
    http.get(`${base}/issues`, () => HttpResponse.json(fake.issues)),
    http.get(`${base}/pulls`, ({ request }) => {
      const head = new URL(request.url).searchParams.get("head")
      const state = new URL(request.url).searchParams.get("state")
      return HttpResponse.json(
        fake.pulls.filter(
          (pull) =>
            (!head || head === `test:${pull.head.ref}`) &&
            (state === "all" || pull.state === state),
        ),
      )
    }),
    http.post(`${base}/actions/workflows/e2e.yml/dispatches`, async ({ request }) => {
      fake.dispatched.push(await request.json())
      fake.attempt = 1
      return HttpResponse.json({ workflow_run_id: 77 })
    }),
    http.get(`${base}/actions/runs/77`, () =>
      HttpResponse.json({
        id: 77,
        status: "completed",
        conclusion: fake.conclusions[fake.attempt - 1],
        run_attempt: fake.attempt,
        html_url: "https://github.test/runs/77",
        display_title: "E2E on the latest harnesses, only codex",
        created_at: "2026-12-04T10:00:00Z",
      }),
    ),
    http.post(`${base}/actions/runs/77/rerun-failed-jobs`, () => {
      fake.reruns += 1
      fake.attempt += 1
      return new HttpResponse(null, { status: 201 })
    }),
    http.get(`${base}/actions/runs/77/attempts/:attempt/jobs`, () =>
      HttpResponse.json({
        jobs: [
          { id: 1, name: "Plan", conclusion: "success", html_url: "https://github.test/jobs/1" },
          {
            id: 2,
            name: fake.harness === "pi" ? "Pi (1/2)" : "Codex (1/2)",
            conclusion: failing() ? "failure" : "success",
            html_url: "https://github.test/jobs/2",
          },
          {
            id: 3,
            name: "E2E",
            conclusion: failing() ? "failure" : "success",
            html_url: "https://github.test/jobs/3",
          },
        ],
      }),
    ),
    http.get(`${base}/actions/jobs/2/logs`, () =>
      HttpResponse.text(log(fake.version ?? next, failing(), fake.harness)),
    ),
    http.get(`${base}/actions/runs/77/artifacts`, () =>
      HttpResponse.json({
        artifacts: failing()
          ? [
              { id: 5, name: "e2e-traces-Codex-Linux-1" },
              { id: 6, name: "probes-codex-rest" },
            ]
          : [],
      }),
    ),
    http.post(`${base}/labels`, () =>
      HttpResponse.json({ message: "already_exists" }, { status: 422 }),
    ),
    http.post(`${base}/issues`, async ({ request }) => {
      const body = (await request.json()) as { title: string; body: string; labels: unknown }
      const made = { number: 40, state: "open", html_url: "https://github.test/issues/40", ...body }
      fake.issues.push(made)
      return HttpResponse.json(made)
    }),
    http.post(`${base}/issues/:number/comments`, async ({ params, request }) => {
      fake.comments.push({
        issue: Number(params.number),
        body: ((await request.json()) as { body: string }).body,
      })
      return HttpResponse.json({})
    }),
    http.post(`${base}/issues/:number/labels`, () => HttpResponse.json([])),
    http.patch(`${base}/issues/:number`, ({ params }) => {
      fake.closed.push(Number(params.number))
      return HttpResponse.json({})
    }),
    http.patch(`${base}/pulls/:number`, ({ params }) => {
      fake.closed.push(Number(params.number))
      return HttpResponse.json({})
    }),
    http.get(`${base}/git/ref/heads/main`, () =>
      HttpResponse.json({ object: { sha: "m".repeat(40) } }),
    ),
    http.post(`${base}/git/trees`, async ({ request }) => {
      fake.trees.push(await request.json())
      return HttpResponse.json({ sha: "t".repeat(40) })
    }),
    http.post(`${base}/git/commits`, () => HttpResponse.json({ sha: "c".repeat(40) })),
    http.post(`${base}/git/refs`, async ({ request }) => {
      fake.refs.push(await request.json())
      return HttpResponse.json({})
    }),
    http.post(`${base}/pulls`, async ({ request }) => {
      const body = (await request.json()) as { title: string; head: string; body: string }
      const made = {
        number: 41,
        state: "open",
        merged_at: null,
        html_url: "https://github.test/pull/41",
        head: { ref: body.head },
        title: body.title,
        body: body.body,
      }
      fake.pulls.push(made)
      return HttpResponse.json(made)
    }),
  )
}

const fakeOf = (overrides: Partial<Fake> = {}): Fake => ({
  issues: [],
  pulls: [],
  conclusions: ["success"],
  attempt: 0,
  reruns: 0,
  dispatched: [],
  comments: [],
  closed: [],
  trees: [],
  refs: [],
  ...overrides,
})

const deps = (): Deps => {
  let now = Date.parse("2026-12-04T10:00:00Z")
  return {
    repo,
    gh: github("actions-token", globalThis.fetch, api),
    pr: github("app-token", globalThis.fetch, api),
    fetch: globalThis.fetch,
    register: parseRegister({ aggregates: ["E2E"], flakes: [] }),
    sleep: async (ms) => {
      now += ms
    },
    now: () => now,
    log: () => {},
  }
}

const facts = { harness: "codex" as const, version: next, force: false, minutes: 300 }

describe("Harness Release", () => {
  context("for a release reported before", () => {
    it("runs nothing", async () => {
      const fake = fakeOf({
        issues: [
          { number: 9, state: "closed", body: marker("codex", next, "fails"), html_url: "u" },
        ],
      })
      fakeGitHub(fake)

      const said = await follow(deps(), facts)

      expect(fake.dispatched).toEqual([])
      expect(said.lines).toEqual([
        `Codex ${next}: nothing to run. #9 (closed) reports Codex ${next} already.`,
      ])
    })
  })

  context("for a release whose E2E fails twice", () => {
    it("reruns the failed jobs once, then opens the release's issue", async () => {
      const fake = fakeOf({ conclusions: ["failure", "failure"] })
      fakeGitHub(fake)

      await follow(deps(), facts)

      expect(fake.dispatched).toEqual([
        {
          ref: "main",
          inputs: { harness: "latest", harnesses: "codex" },
          return_run_details: true,
        },
      ])
      expect(fake.reruns).toBe(1)
      expect(fake.issues).toHaveLength(1)
      const [issue] = fake.issues
      expect(issue).toMatchObject({ title: `Codex ${next} fails the E2E`, labels: [labels.fails] })
      expect(issue!.body).toContain(marker("codex", next, "fails"))
      expect(issue!.body).toContain("attempt 2, after a rerun of its failed jobs")
      expect(issue!.body).toContain("[Codex (1/2)](https://github.test/jobs/2)")
      expect(issue!.body).not.toContain("[E2E]")
      expect(issue!.body).toContain("AssertionError: expected 'idle' to be 'working'")
      expect(issue!.body).toContain(
        `[e2e-traces-Codex-Linux-1](https://github.com/${repo}/actions/runs/77/artifacts/5)`,
      )
      expect(issue!.body).not.toContain("probes-codex-rest")
      expect(fake.pulls).toEqual([])
    })
  })

  context("for a release whose E2E passes on the rerun", () => {
    it("opens the pin bump, and closes the watch's older one", async () => {
      const older = {
        number: 30,
        state: "open",
        merged_at: null,
        html_url: "u",
        head: {
          ref: branchOf(
            "codex",
            pinned.replace(/\d+$/, (last) => `${last}-beta.1`),
          ),
        },
      }
      const fake = fakeOf({ conclusions: ["failure", "success"], pulls: [older] })
      fakeGitHub(fake)

      const said = await follow(deps(), facts)

      expect(fake.reruns).toBe(1)
      expect(fake.issues).toEqual([])
      expect(fake.refs).toEqual([
        { ref: `refs/heads/${branchOf("codex", next)}`, sha: "c".repeat(40) },
      ])
      const [tree] = fake.trees as { tree: { path: string; content: string }[] }[]
      expect(tree!.tree.map((each) => each.path)).toEqual([pinsPath])
      expect(JSON.parse(tree!.tree[0]!.content).codex.version).toBe(next)
      const opened = fake.pulls.find((pull) => pull.number === 41)
      expect(opened?.title).toBe(`test(e2e): move the Codex pin to ${next}`)
      expect(opened?.body).toContain("on attempt 2 after a rerun of its failed jobs")
      expect(fake.closed).toEqual([30])
      expect(fake.comments).toEqual([
        { issue: 30, body: `Superseded by #41, which moves the pin to ${next}.` },
      ])
      expect(said.failed).toBe(false)
    })

    it("opens no second pin bump when one of its branch is there", async () => {
      const fake = fakeOf({ conclusions: ["success"] })
      fakeGitHub(fake)
      // A bump of the release opened while this one's run went on.
      const there = {
        number: 35,
        state: "open",
        merged_at: null,
        html_url: "u",
        head: { ref: branchOf("codex", next) },
      }
      server.use(
        http.post(`${base}/actions/workflows/e2e.yml/dispatches`, async ({ request }) => {
          fake.dispatched.push(await request.json())
          fake.attempt = 1
          fake.pulls.push(there)
          return HttpResponse.json({ workflow_run_id: 77 })
        }),
      )

      const said = await follow(deps(), facts)

      expect(fake.refs).toEqual([])
      expect(fake.pulls).toEqual([there])
      expect(said.lines.at(-1)).toBe(`Codex ${next}: green; its pin bump is open already`)
    })
  })

  context("for a green release its token can't bump", () => {
    it("opens the ready-to-bump issue when the token may not push", async () => {
      const fake = fakeOf({
        conclusions: ["success"],
        issues: [
          { number: 8, state: "open", body: marker("codex", pinned, "passes"), html_url: "u" },
        ],
      })
      fakeGitHub(fake)
      server.use(
        http.post(`${base}/git/trees`, () =>
          HttpResponse.json(
            { message: "Resource not accessible by personal access token" },
            { status: 403 },
          ),
        ),
      )

      const said = await follow(deps(), facts)

      expect(fake.pulls).toEqual([])
      const ready = fake.issues.find((each) => each.number === 40)
      expect(ready).toMatchObject({
        title: `Codex ${next} passed the E2E: ready to bump`,
        labels: [labels.passes],
      })
      expect(ready!.body).toContain(marker("codex", next, "passes"))
      expect(ready!.body).toContain(`"version": "${next}"`)
      expect(ready!.body).toContain("Resource not accessible by personal access token")
      expect(fake.closed).toEqual([8])
      expect(said.failed).toBe(false)
    })

    it("opens it too when no token is set", async () => {
      const fake = fakeOf({ conclusions: ["success"] })
      fakeGitHub(fake)

      await follow({ ...deps(), pr: undefined }, facts)

      expect(fake.refs).toEqual([])
      expect(fake.issues[0]!.body).toContain("no HARNESS_WATCH_TOKEN is set")
    })
  })

  context("for a run that outlasts the wait", () => {
    const stillGoing = (attempt = 1) =>
      server.use(
        http.get(`${base}/actions/runs/77`, () =>
          HttpResponse.json({
            id: 77,
            status: "in_progress",
            conclusion: null,
            run_attempt: attempt,
          }),
        ),
      )

    it("hands the run to another job to follow on", async () => {
      const fake = fakeOf()
      fakeGitHub(fake)
      stillGoing()
      const handed: unknown[] = []
      server.use(
        http.post(
          `${base}/actions/workflows/harness-release.yml/dispatches`,
          async ({ request }) => {
            handed.push(await request.json())
            return new HttpResponse(null, { status: 204 })
          },
        ),
      )

      await follow(deps(), { ...facts, minutes: 5 })

      expect(handed).toEqual([
        {
          ref: "main",
          inputs: { harness: "codex", version: next, force: "true", run: "77", follows: "1" },
        },
      ])
      expect(fake.issues).toEqual([])
    })

    it("follows the run it was handed, without dispatching E2E again", async () => {
      const fake = fakeOf({ conclusions: ["failure", "failure"], attempt: 2 })
      fakeGitHub(fake)

      await follow(deps(), { ...facts, run: 77, follows: 1 })

      expect(fake.dispatched).toEqual([])
      expect(fake.reruns).toBe(0)
      expect(fake.issues[0]!.body).toContain("attempt 2, after a rerun of its failed jobs")
    })

    it("reports it as lost once the last job's wait runs out", async () => {
      const fake = fakeOf()
      fakeGitHub(fake)
      stillGoing(2)

      await follow(deps(), { ...facts, minutes: 5, run: 77, follows: 3 })

      expect(fake.issues).toHaveLength(1)
      expect(fake.issues[0]!.body).toContain(
        "couldn't be followed to its end: it was still going after 20 minutes",
      )
    })
  })

  context("when something goes wrong after the dispatch", () => {
    it("reports attempt 1 when its failed jobs can't run again", async () => {
      const fake = fakeOf({ conclusions: ["failure"] })
      fakeGitHub(fake)
      server.use(
        http.post(`${base}/actions/runs/77/rerun-failed-jobs`, () =>
          HttpResponse.json({ message: "nope" }, { status: 500 }),
        ),
      )

      await follow(deps(), facts)

      expect(fake.issues[0]!.title).toBe(`Codex ${next} fails the E2E`)
      expect(fake.issues[0]!.body).toContain("[Codex (1/2)]")
    })

    it("reports a failure to follow the run on the release's issue", async () => {
      const fake = fakeOf({ conclusions: ["failure", "failure"] })
      fakeGitHub(fake)
      server.use(
        http.get(`${base}/actions/runs/77/attempts/:attempt/jobs`, () =>
          HttpResponse.json({ message: "boom" }, { status: 502 }),
        ),
      )

      const said = await follow(deps(), facts)

      expect(said.failed).toBe(true)
      expect(fake.issues[0]!.body).toContain(
        "couldn't be followed to its end: Harness Release failed while following it",
      )
    })

    it("reports nothing for a run that installed the pinned release", async () => {
      const fake = fakeOf({ conclusions: ["success"], version: pinned })
      fakeGitHub(fake)

      const said = await follow(deps(), facts)

      expect(fake.pulls).toEqual([])
      expect(fake.issues).toEqual([])
      expect(said.failed).toBe(true)
    })
  })

  context("finding the run it dispatched", () => {
    it("finds it by its title when GitHub doesn't name it", async () => {
      const fake = fakeOf({ conclusions: ["success"] })
      fakeGitHub(fake)
      server.use(
        http.post(`${base}/actions/workflows/e2e.yml/dispatches`, async ({ request }) => {
          fake.dispatched.push(await request.json())
          fake.attempt = 1
          return new HttpResponse(null, { status: 204 })
        }),
        http.get(`${base}/actions/workflows/e2e.yml/runs`, () =>
          HttpResponse.json({
            workflow_runs: [
              {
                id: 70,
                display_title: "E2E on the latest harnesses, only claude",
                created_at: "2026-12-04T10:00:05Z",
              },
              {
                id: 60,
                display_title: "E2E on the latest harnesses, only codex",
                created_at: "2026-12-04T08:00:00Z",
              },
              {
                id: 77,
                display_title: "E2E on the latest harnesses, only codex",
                created_at: "2026-12-04T10:00:05Z",
              },
            ],
          }),
        ),
      )

      await follow(deps(), facts)

      expect(fake.pulls.map((pull) => pull.title)).toEqual([
        `test(e2e): move the Codex pin to ${next}`,
      ])
    })
  })

  context("a failed Mixed job", () => {
    it("names every harness's release it ran", async () => {
      const fake = fakeOf({ conclusions: ["failure", "failure"] })
      fakeGitHub(fake)
      server.use(
        http.get(`${base}/actions/runs/77/attempts/:attempt/jobs`, () =>
          HttpResponse.json({
            jobs: [
              {
                id: 2,
                name: "Mixed",
                conclusion: "failure",
                html_url: "https://github.test/jobs/2",
              },
            ],
          }),
        ),
        http.get(`${base}/actions/jobs/2/logs`, () =>
          HttpResponse.text(
            [
              `2026-12-04T10:00:00.0000000Z claude 2.1.400: /c`,
              `2026-12-04T10:00:00.0000000Z codex ${next}: /d`,
              " FAIL  src/e2e/doorbell.mixed.e2e.ts > rings",
              "Error: no ring",
              "⎯⎯⎯",
            ].join("\n"),
          ),
        ),
      )

      await follow(deps(), facts)

      expect(fake.issues[0]!.body).toContain(
        `another's may be the cause: claude 2.1.400, codex ${next}`,
      )
    })
  })

  context("its scripts", () => {
    it("load under plain Node, which runs them by stripping their types", () => {
      for (const file of ["main.ts", "deploy.ts", "worker.ts"]) {
        const url = new URL(file, import.meta.url).href
        expect(() =>
          execFileSync(
            process.execPath,
            ["--input-type=module", "-e", `await import(${JSON.stringify(url)})`],
            {
              stdio: "pipe",
            },
          ),
        ).not.toThrow()
      }
    })
  })

  context("for a pi release whose E2E passes", () => {
    it("opens Nova's bump too, from the release on GitHub", async () => {
      const pin = readFileSync(
        new URL("../../harnesses/nova/src/pin.ts", import.meta.url),
        "utf8",
      ).replaceAll("\r\n", "\n")
      const piPinned = (JSON.parse(pinsText) as Record<string, { version: string }>).pi!.version
      const novaPinned = /^ {2}version: "([^"]+)",$/m.exec(pin)![1]!
      const version = [piPinned, novaPinned]
        .toSorted((a, b) => compareVersions(b, a))[0]!
        .replace(/\d+$/, (last) => String(Number(last) + 1))
      const files = [...pin.matchAll(/file: "([^"]+)",/g)].map((match) => match[1]!)
      const fake = fakeOf({ harness: "pi", version })
      fakeGitHub(fake)
      server.use(
        http.get(`${api}/repos/earendil-works/pi/releases/tags/v${version}`, () =>
          HttpResponse.json({
            assets: [
              ...files.map((name, at) => ({
                name,
                size: 60_000_000 + at,
                browser_download_url: `https://dl.test/${name}`,
              })),
              { name: "SHA256SUMS", size: 1, browser_download_url: "https://dl.test/SHA256SUMS" },
            ],
          }),
        ),
        http.get("https://dl.test/SHA256SUMS", () =>
          HttpResponse.text(
            files.map((name, at) => `${String(at).repeat(64)}  ${name}`).join("\n"),
          ),
        ),
        http.get(`${api}/repos/earendil-works/pi/commits/v${version}`, () =>
          HttpResponse.json({ sha: "e".repeat(40) }),
        ),
        http.get(
          `https://raw.githubusercontent.com/earendil-works/pi/${"e".repeat(40)}/LICENSE`,
          () => HttpResponse.text("MIT License"),
        ),
      )

      const said = await follow(deps(), { harness: "pi", version, force: false, minutes: 300 })

      expect(said.failed).toBe(false)
      expect(fake.refs).toEqual([
        { ref: `refs/heads/${branchOf("pi", version)}`, sha: "c".repeat(40) },
        { ref: `refs/heads/${branchOf("nova", version)}`, sha: "c".repeat(40) },
      ])
      const [, nova] = fake.trees as { tree: { path: string; content: string }[] }[]
      expect(nova!.tree.map((each) => each.path)).toEqual([
        "harnesses/nova/src/pin.ts",
        "harnesses/nova/src/pin.test.ts",
        "backend/runner/src/shell/install.test.ts",
        "frontend/demo/src/nova.ts",
      ])
      const rewritten = nova!.tree[0]!.content
      expect(rewritten).toContain(`version: "${version}",`)
      expect(rewritten).toContain(`sha256: "${"0".repeat(64)}",\n      size: 60_000_000,`)
      expect(rewritten).toContain(`/pi/${"e".repeat(40)}/LICENSE`)
      expect(rewritten).toContain("size: 11,")
      expect(fake.pulls.map((pull) => pull.title)).toEqual([
        `test(e2e): move the Pi pin to ${version}`,
        `fix(nova): run Nova on pi ${version}`,
      ])
    })
  })
})
