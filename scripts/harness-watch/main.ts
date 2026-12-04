// `node scripts/harness-watch/main.ts`: Harness Release's one job (release.ts decides, this
// does). For HARNESS at VERSION, unless the pin is there already or the release was reported
// or bumped before (FORCE=1 runs it again): dispatches E2E for that harness alone on its
// latest release, waits for it, reruns its failed jobs once, and then opens or adds to the
// release's issue when it still fails, or opens the pin bump when it passed, and for pi Nova's
// bump too. GH_TOKEN (Actions' own: actions, issues) reads and dispatches runs and keeps the
// issues; PR_TOKEN (a GitHub App's, when set up) pushes the bump's branch and opens it, as
// GitHub starts no checks for a pull request the Actions token opens. GITHUB_REPOSITORY as
// Actions sets it; MINUTES bounds the wait (300 by default).

import { createHash } from "node:crypto"
import { appendFileSync, readFileSync } from "node:fs"

import { parseRegister, type Register } from "../flakes/match.ts"
import { github, GitHubError, type GitHub } from "./github.ts"
import {
  filesOf,
  novaBody,
  novaFiles,
  novaTitle,
  parseSums,
  pinnedVersion,
  repositoryOf,
  rewriteDemo,
  rewritePin,
  rewriteTest,
  type NovaRelease,
} from "./nova.ts"
import {
  branchOf,
  bumpPins,
  decide,
  label,
  nameOf,
  pinBody,
  pinTitle,
  prior,
  readJob,
  reportOf,
  runTitle,
  superseded,
  testedVersion,
  type Ended,
  type FailedJob,
  type Issue,
  type ManifestRelease,
  type Pull,
} from "./release.ts"
import { compareVersions, isHarness, safeVersion, type HarnessId } from "./sources.ts"

export const pinsPath = "backend/runner/src/e2e/harnesses.json"

export type Deps = {
  readonly repo: string
  /** GitHub as the Actions token: runs, issues, labels. */
  readonly gh: GitHub
  /** GitHub as the token that pushes and opens the bumps. */
  readonly pr: GitHub
  /** Whether `pr` is the Actions token too, whose pull requests start no checks. */
  readonly prIsActions: boolean
  /** Plain downloads: manifests, pi's release files. */
  readonly fetch: typeof globalThis.fetch
  readonly register: Register
  readonly sleep: (ms: number) => Promise<void>
  readonly now: () => number
  readonly log: (line: string) => void
}

type Run = {
  readonly id: number
  readonly status: string
  readonly conclusion: string | null
  readonly run_attempt: number
  readonly html_url: string
  readonly display_title: string
  readonly created_at: string
}

type Job = {
  readonly id: number
  readonly name: string
  readonly conclusion: string | null
  readonly html_url: string
}

const poll = 60_000

/** Every page of a list GitHub answers in pages of 100, up to `pages` of them. */
const pages = async <T>(gh: GitHub, path: string, pick: (page: unknown) => T[], most = 5) => {
  const all: T[] = []
  for (let page = 1; page <= most; page += 1) {
    const sep = path.includes("?") ? "&" : "?"
    // eslint-disable-next-line no-await-in-loop -- Page after page, until one is short.
    const items = pick(await gh.request("GET", `${path}${sep}per_page=100&page=${page}`))
    all.push(...items)
    if (items.length < 100) break
  }
  return all
}

const asList = <T>(page: unknown): T[] => page as T[]

/** A file's text on a branch or commit. */
export const fileAt = async (gh: GitHub, repo: string, path: string, ref: string) => {
  const { content } = await gh.request<{ content: string }>(
    "GET",
    `repos/${repo}/contents/${path}?ref=${encodeURIComponent(ref)}`,
  )
  return Buffer.from(content, "base64").toString("utf8")
}

const issuesOf = (deps: Deps) =>
  pages<Issue>(deps.gh, `repos/${deps.repo}/issues?labels=${label}&state=all`, asList)

const pullsOf = (deps: Deps, query: string) =>
  pages<Pull>(deps.gh, `repos/${deps.repo}/pulls?${query}`, asList)

const pullsFor = (deps: Deps, branch: string) =>
  pullsOf(deps, `state=all&head=${encodeURIComponent(`${deps.repo.split("/")[0]}:${branch}`)}`)

/**
 * Dispatches E2E for the harness alone on its latest release, and finds the run: GitHub
 * names it in its answer, or else it is the newest run titled for that harness since.
 */
export const dispatchE2E = async (deps: Deps, harness: HarnessId): Promise<number> => {
  const since = deps.now() - 60_000
  const answer = await deps.gh.request<{ workflow_run_id?: number } | undefined>(
    "POST",
    `repos/${deps.repo}/actions/workflows/e2e.yml/dispatches`,
    { ref: "main", inputs: { harness: "latest", harnesses: harness }, return_run_details: true },
  )
  if (answer?.workflow_run_id) return answer.workflow_run_id
  for (let tries = 0; tries < 20; tries += 1) {
    // eslint-disable-next-line no-await-in-loop -- Until the run shows.
    await deps.sleep(10_000)
    // eslint-disable-next-line no-await-in-loop -- Until the run shows.
    const { workflow_runs: runs } = await deps.gh.request<{ workflow_runs: Run[] }>(
      "GET",
      `repos/${deps.repo}/actions/workflows/e2e.yml/runs?event=workflow_dispatch&branch=main&per_page=30`,
    )
    const found = runs
      .filter(
        (run) => run.display_title === runTitle(harness) && Date.parse(run.created_at) >= since,
      )
      .toSorted((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0]
    if (found) return found.id
  }
  throw new Error(`The E2E run dispatched for ${harness} didn't show within 200 s`)
}

/** The run once its attempt `attempt` has ended, or undefined when `deadline` comes first. */
export const waitFor = async (
  deps: Deps,
  id: number,
  attempt: number,
  deadline: number,
): Promise<Run | undefined> => {
  for (;;) {
    let run: Run | undefined
    try {
      // eslint-disable-next-line no-await-in-loop -- Every minute until it ends.
      run = await deps.gh.request<Run>("GET", `repos/${deps.repo}/actions/runs/${id}`)
    } catch (error) {
      deps.log(`Run ${id} not read, waiting on: ${String(error)}`)
    }
    if (run && run.run_attempt >= attempt && run.status === "completed") return run
    if (deps.now() >= deadline) return undefined
    // eslint-disable-next-line no-await-in-loop -- Every minute until it ends.
    await deps.sleep(poll)
  }
}

// The most failed jobs whose logs are read, so a run of many stays quick.
const logsRead = 12

const jobLog = async (deps: Deps, id: number): Promise<string | undefined> => {
  try {
    return await deps.gh.text(`repos/${deps.repo}/actions/jobs/${id}/logs`)
  } catch (error) {
    deps.log(`No log of job ${id}: ${String(error)}`)
    return undefined
  }
}

/** The run's attempt as it ended: its failed jobs read, its artifacts, the release it installed. */
export const endedOf = async (
  deps: Deps,
  run: Run,
  facts: { readonly harness: HarnessId; readonly version: string; readonly pinned: string },
): Promise<Ended> => {
  const jobs = await pages<Job>(
    deps.gh,
    `repos/${deps.repo}/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs`,
    (page) => (page as { jobs: Job[] }).jobs,
  )
  const failed = jobs.filter(
    (job) =>
      job.conclusion !== null &&
      !["success", "skipped", "neutral"].includes(job.conclusion) &&
      !deps.register.aggregates.includes(job.name),
  )
  let version: string | undefined
  const read: FailedJob[] = []
  for (const [at, job] of failed.entries()) {
    // eslint-disable-next-line no-await-in-loop -- One log at a time; they are large.
    const log = at < logsRead ? await jobLog(deps, job.id) : undefined
    version ??= log === undefined ? undefined : testedVersion(log, facts.harness)
    read.push({
      name: job.name,
      conclusion: job.conclusion!,
      url: job.html_url,
      ...(log === undefined ? {} : readJob(deps.register, job.name, log)),
    })
  }
  // A green run's version, from the harness's own first job.
  if (version === undefined) {
    const own = jobs.find((job) => job.name.startsWith(nameOf(facts.harness)))
    const log = own ? await jobLog(deps, own.id) : undefined
    version = log === undefined ? undefined : testedVersion(log, facts.harness)
  }
  const { artifacts } = await deps.gh.request<{
    artifacts: { id: number; name: string }[]
  }>("GET", `repos/${deps.repo}/actions/runs/${run.id}/artifacts?per_page=100`)
  return {
    harness: facts.harness,
    version: version ?? facts.version,
    dispatched: facts.version,
    pinned: facts.pinned,
    conclusion: run.conclusion ?? "",
    url: run.html_url,
    attempt: run.run_attempt,
    failed: read,
    artifacts: artifacts
      .filter((each) => /^(?:e2e-traces|retried-e2e)-/.test(each.name))
      .map((each) => ({
        name: each.name,
        url: `https://github.com/${deps.repo}/actions/runs/${run.id}/artifacts/${each.id}`,
      })),
  }
}

/** The label, made once; GitHub answers 422 when it is there already. */
const ensureLabel = async (deps: Deps): Promise<void> => {
  try {
    await deps.gh.request("POST", `repos/${deps.repo}/labels`, {
      name: label,
      color: "d93f0b",
      description: "A harness release the release watch ran the E2E on",
    })
  } catch (error) {
    if (!(error instanceof GitHubError && error.status === 422)) throw error
  }
}

/**
 * A branch off main's head with `files` changed in one commit, and its pull request, opened
 * as `deps.pr`; undefined when one of that branch is there already.
 */
export const openPull = async (
  deps: Deps,
  pull: {
    readonly branch: string
    readonly title: string
    readonly body: string
    readonly files: (main: string) => Promise<{ readonly [path: string]: string }>
  },
): Promise<Pull | undefined> => {
  const there = await pullsFor(deps, pull.branch)
  if (there.length > 0) {
    deps.log(`#${there[0]!.number} is ${pull.branch}'s already`)
    return undefined
  }
  const { pr, repo } = deps
  const main = (
    await pr.request<{ object: { sha: string } }>("GET", `repos/${repo}/git/ref/heads/main`)
  ).object.sha
  const files = await pull.files(main)
  const tree = await pr.request<{ sha: string }>("POST", `repos/${repo}/git/trees`, {
    base_tree: main,
    tree: Object.entries(files).map(([path, content]) => ({
      path,
      mode: "100644",
      type: "blob",
      content,
    })),
  })
  const commit = await pr.request<{ sha: string }>("POST", `repos/${repo}/git/commits`, {
    message: pull.title,
    tree: tree.sha,
    parents: [main],
  })
  try {
    await pr.request("POST", `repos/${repo}/git/refs`, {
      ref: `refs/heads/${pull.branch}`,
      sha: commit.sha,
    })
  } catch (error) {
    // A branch left by a run that stopped before its pull request: moved to this commit.
    if (!(error instanceof GitHubError && error.status === 422)) throw error
    await pr.request("PATCH", `repos/${repo}/git/refs/heads/${pull.branch}`, {
      sha: commit.sha,
      force: true,
    })
  }
  const opened = await pr.request<Pull>("POST", `repos/${repo}/pulls`, {
    title: pull.title,
    head: pull.branch,
    base: "main",
    body: pull.body,
  })
  await deps.gh.request("POST", `repos/${repo}/issues/${opened.number}/labels`, {
    labels: [label],
  })
  return opened
}

/** Each manifest Antigravity's pin reads, as it answers now. */
const manifests = async (deps: Deps, pins: string) => {
  const agy = (JSON.parse(pins) as { agy?: { releases?: Record<string, { manifest: string }> } })
    .agy
  const urls = [...new Set(Object.values(agy?.releases ?? {}).map((each) => each.manifest))]
  const read = await Promise.all(
    urls.map(async (url): Promise<[string, ManifestRelease]> => {
      const response = await deps.fetch(url)
      if (!response.ok) throw new Error(`${url} answered ${response.status}`)
      return [url, (await response.json()) as ManifestRelease]
    }),
  )
  return Object.fromEntries(read)
}

/** Opens the pin bump of a green run, and closes the watch's older ones it replaces. */
const bump = async (deps: Deps, run: Ended): Promise<Pull | undefined> => {
  const opened = await openPull(deps, {
    branch: branchOf(run.harness, run.version),
    title: pinTitle(run.harness, run.version),
    body: pinBody(run, deps.prIsActions),
    files: async (main) => {
      const pins = await fileAt(deps.pr, deps.repo, pinsPath, main)
      const releases = run.harness === "agy" ? await manifests(deps, pins) : {}
      return { [pinsPath]: bumpPins(pins, run.harness, run.version, releases) }
    },
  })
  if (!opened) return undefined
  deps.log(`Opened #${opened.number}: ${opened.html_url}`)
  const open = await pullsOf(deps, "state=open")
  for (const old of superseded(open, run.harness, run.version)) {
    // eslint-disable-next-line no-await-in-loop -- Few, one at a time.
    await deps.pr.request("POST", `repos/${deps.repo}/issues/${old.number}/comments`, {
      body: `Superseded by #${opened.number}, which moves the pin to ${run.version}.`,
    })
    // eslint-disable-next-line no-await-in-loop -- Few, one at a time.
    await deps.pr.request("PATCH", `repos/${deps.repo}/pulls/${old.number}`, { state: "closed" })
    deps.log(`Closed #${old.number}, superseded`)
  }
  return opened
}

const sha256 = (bytes: ArrayBuffer): string =>
  createHash("sha256").update(Buffer.from(bytes)).digest("hex")

const download = async (deps: Deps, url: string): Promise<ArrayBuffer> => {
  const response = await deps.fetch(url)
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  return response.arrayBuffer()
}

/** pi's release as Nova pins it: from GitHub, as #1450 read it by hand. */
export const novaRelease = async (
  deps: Deps,
  repository: string,
  version: string,
  files: readonly string[],
): Promise<NovaRelease> => {
  const tag = `v${version}`
  const release = await deps.gh.request<{
    assets: { name: string; size: number; browser_download_url: string }[]
  }>("GET", `repos/${repository}/releases/tags/${tag}`)
  const sumsAsset = release.assets.find((asset) => asset.name === "SHA256SUMS")
  if (!sumsAsset) throw new Error(`pi ${tag} has no SHA256SUMS`)
  const sums = parseSums(
    new TextDecoder().decode(await download(deps, sumsAsset.browser_download_url)),
  )
  const builds = Object.fromEntries(
    files.map((file) => {
      const asset = release.assets.find((each) => each.name === file)
      const sha = sums[file]
      if (!asset || !sha) throw new Error(`pi ${tag} has no ${file}, or no sum of it`)
      return [file, { sha256: sha, size: asset.size }]
    }),
  )
  const { sha: commit } = await deps.gh.request<{ sha: string }>(
    "GET",
    `repos/${repository}/commits/${tag}`,
  )
  const url = `https://raw.githubusercontent.com/${repository}/${commit}/LICENSE`
  const licence = await download(deps, url)
  return {
    version,
    builds,
    licence: { url, sha256: sha256(licence), size: licence.byteLength },
  }
}

/** Nova's bump to pi's green release, when Nova isn't on it already. */
const bumpNova = async (deps: Deps, run: Ended, piPull: string): Promise<void> => {
  const pinNow = await fileAt(deps.gh, deps.repo, novaFiles.pin, "main")
  const old = pinnedVersion(pinNow)
  if (compareVersions(run.version, old) <= 0) {
    deps.log(`Nova runs pi ${old} already`)
    return
  }
  const repository = repositoryOf(pinNow)
  const release = await novaRelease(deps, repository, run.version, filesOf(pinNow))
  const linux = Object.entries(release.builds).find(([file]) => file.includes("linux-x64"))
  if (!linux) throw new Error("Nova pins no Linux x64 archive")
  const commit = /\/([0-9a-f]{40})\/LICENSE$/.exec(release.licence.url)?.[1] ?? ""
  const opened = await openPull(deps, {
    branch: branchOf("nova", run.version),
    title: novaTitle(run.version),
    body: novaBody({
      old,
      version: run.version,
      repository,
      commit,
      pull: piPull,
      linuxSize: linux[1].size,
      needsReopen: deps.prIsActions,
    }),
    files: async (main) => {
      const read = (path: string) => fileAt(deps.pr, deps.repo, path, main)
      const [pin, pinTest, installTest, demo] = await Promise.all([
        read(novaFiles.pin),
        read(novaFiles.pinTest),
        read(novaFiles.installTest),
        read(novaFiles.demo),
      ])
      return {
        [novaFiles.pin]: rewritePin(pin, release, new Date(deps.now()).toISOString().slice(0, 10)),
        [novaFiles.pinTest]: rewriteTest(pinTest, old, run.version),
        [novaFiles.installTest]: rewriteTest(installTest, old, run.version),
        [novaFiles.demo]: rewriteDemo(demo, old, run.version, linux[1].size),
      }
    },
  })
  if (opened) deps.log(`Opened #${opened.number}: ${opened.html_url}`)
}

/** What became of the release, said in a line or a few, for the job's summary. */
export type Said = { readonly lines: string[]; failed: boolean }

/** The whole job, for one release. */
export const follow = async (
  deps: Deps,
  facts: {
    readonly harness: HarnessId
    readonly version: string
    readonly force: boolean
    readonly minutes: number
  },
): Promise<Said> => {
  const said: Said = { lines: [], failed: false }
  const say = (line: string) => {
    deps.log(line)
    said.lines.push(line)
  }
  const { harness, version } = facts
  const name = `${nameOf(harness)} ${version}`
  const pins = JSON.parse(await fileAt(deps.gh, deps.repo, pinsPath, "main")) as Record<
    string,
    { version: string }
  >
  const pinned = pins[harness]?.version
  if (!pinned) throw new Error(`harnesses.json pins no ${harness}`)
  const [issues, pulls] = await Promise.all([
    issuesOf(deps),
    pullsFor(deps, branchOf(harness, version)),
  ])
  const before = prior({ harness, version, pinned, issues, pulls, force: facts.force })
  if (before.kind === "skip") {
    say(`${name}: nothing to run. ${before.reason}`)
    return said
  }
  const deadline = deps.now() + facts.minutes * 60_000
  const id = await dispatchE2E(deps, harness)
  say(`${name}: E2E dispatched, https://github.com/${deps.repo}/actions/runs/${id}`)
  let run = await waitFor(deps, id, 1, deadline)
  if (run && run.conclusion !== null && ["failure", "timed_out"].includes(run.conclusion)) {
    say(`${name}: attempt 1 ended \`${run.conclusion}\`; its failed jobs run again`)
    await deps.gh.request("POST", `repos/${deps.repo}/actions/runs/${id}/rerun-failed-jobs`)
    run = await waitFor(deps, id, 2, deadline)
  }
  const ended: Ended = run
    ? await endedOf(deps, run, { harness, version, pinned })
    : {
        harness,
        version,
        dispatched: version,
        pinned,
        conclusion: "",
        url: `https://github.com/${deps.repo}/actions/runs/${id}`,
        attempt: 1,
        failed: [],
        artifacts: [],
        lost: `it was still going after ${facts.minutes} minutes of waiting for it.`,
      }
  // The run may have installed a newer release than the one dispatched: what is reported.
  const reported = ended.version === version ? issues : await issuesOf(deps)
  const action = decide(ended, reported)
  await ensureLabel(deps)
  if (action.kind === "none") {
    say(`${name}: ${action.reason} Nothing to report.`)
    said.failed = true
  } else if (action.kind === "open") {
    const issue = await deps.gh.request<Issue>("POST", `repos/${deps.repo}/issues`, {
      title: action.title,
      body: action.body,
      labels: [label],
    })
    say(`${name}: fails; opened #${issue.number}, ${issue.html_url}`)
  } else if (action.kind === "comment") {
    await deps.gh.request("POST", `repos/${deps.repo}/issues/${action.issue}/comments`, {
      body: action.body,
    })
    say(`${name}: fails; added to #${action.issue}`)
  } else {
    const opened = await bump(deps, ended)
    say(
      opened
        ? `${nameOf(harness)} ${ended.version}: green; opened #${opened.number}, ${opened.html_url}`
        : `${nameOf(harness)} ${ended.version}: green; its pin bump is open already`,
    )
    // A release reported failing before (a rerun forced since) is green now.
    const report = reportOf(reported, harness, ended.version)
    if (report?.state === "open" && opened) {
      await deps.gh.request("PATCH", `repos/${deps.repo}/issues/${report.number}`, {
        state: "closed",
      })
      await deps.gh.request("POST", `repos/${deps.repo}/issues/${report.number}/comments`, {
        body: `Green on [a later run](${ended.url}): #${opened.number} moves the pin to it.`,
      })
    }
    if (harness === "pi")
      try {
        await bumpNova(deps, ended, opened ? `#${opened.number}` : ended.url)
      } catch (error) {
        say(`Nova's bump to pi ${ended.version} failed: ${String(error)}`)
        said.failed = true
      }
  }
  return said
}

const required = (name: string): string => {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set`)
  return value
}

if (import.meta.main) {
  try {
    const harness = required("HARNESS")
    if (!isHarness(harness)) throw new Error(`No harness ${harness}`)
    const prToken = process.env.PR_TOKEN || required("GH_TOKEN")
    const said = await follow(
      {
        repo: required("GITHUB_REPOSITORY"),
        gh: github(required("GH_TOKEN")),
        pr: github(prToken),
        prIsActions: prToken === process.env.GH_TOKEN,
        fetch: globalThis.fetch,
        register: parseRegister(
          JSON.parse(readFileSync(new URL("../flakes/register.json", import.meta.url), "utf8")),
        ),
        sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
        now: () => Date.now(),
        log: (line) => console.log(line),
      },
      {
        harness,
        version: safeVersion(required("VERSION").trim().replace(/^v/, ""), "VERSION"),
        force: process.env.FORCE === "true",
        minutes: Number(process.env.MINUTES || 300),
      },
    )
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `## Harness release\n\n${said.lines.map((line) => `- ${line}`).join("\n")}\n`,
      )
    if (said.failed) process.exitCode = 1
  } catch (error) {
    console.error(error)
    process.exitCode = 1
  }
}
