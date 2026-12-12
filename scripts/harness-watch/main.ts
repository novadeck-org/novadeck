// `node scripts/harness-watch/main.ts`: Harness Release's one job (release.ts decides, this
// does). For HARNESS at VERSION, unless the pin is there already or the release was reported
// or bumped before (FORCE=1 runs it again): dispatches E2E for that harness alone on its
// latest release, waits for it, reruns its failed jobs once, and then opens or adds to the
// release's issue when it still fails, or opens the pin bump when it passed, and for pi Nova's
// bump too. GH_TOKEN (Actions' own: actions, issues) reads and dispatches runs and keeps the
// issues. PR_TOKEN, the watch's own token (HARNESS_WATCH_TOKEN), pushes the bump's branch and
// opens it, as GitHub starts no checks for a pull request the Actions token opens; without it,
// or where it may not, the release's "ready to bump" issue says what to change instead.
// GITHUB_REPOSITORY as Actions sets it; MINUTES bounds the wait (300 by default).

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
  labels,
  nameOf,
  pinBody,
  pinTitle,
  prior,
  readJob,
  reportOf,
  runTitle,
  pinEntry,
  readyAction,
  supersededPulls,
  supersededReports,
  testedVersion,
  type Ended,
  type FailedJob,
  type Issue,
  type Outcome,
  type ManifestRelease,
  type Pull,
} from "./release.ts"
import { compareVersions, ids, isHarness, safeVersion, type HarnessId } from "./sources.ts"

export const pinsPath = "backend/runner/src/e2e/harnesses.json"

export type Deps = {
  readonly repo: string
  /** GitHub as the Actions token: runs, issues, labels. */
  readonly gh: GitHub
  /** GitHub as the watch's own token, which pushes and opens the bumps; none when unset. */
  readonly pr: GitHub | undefined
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

/** Every issue the watch opened, of both labels. */
const issuesOf = async (deps: Deps): Promise<Issue[]> => {
  const [fails, passes] = await Promise.all(
    Object.values(labels).map((name) =>
      pages<Issue>(deps.gh, `repos/${deps.repo}/issues?labels=${name}&state=all`, asList),
    ),
  )
  return [
    ...(fails ?? []),
    ...(passes ?? []).filter((each) => !fails?.some((one) => one.number === each.number)),
  ]
}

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

/**
 * The run once its attempt `attempt` (or a later one) has ended, as `ended`; when `deadline`
 * comes first, the run as last read, as `last`.
 */
export const waitFor = async (
  deps: Deps,
  id: number,
  attempt: number,
  deadline: number,
): Promise<{ readonly ended?: Run; readonly last?: Run }> => {
  let last: Run | undefined
  for (;;) {
    let run: Run | undefined
    try {
      // eslint-disable-next-line no-await-in-loop -- Every minute until it ends.
      run = await deps.gh.request<Run>("GET", `repos/${deps.repo}/actions/runs/${id}`)
      last = run
    } catch (error) {
      deps.log(`Run ${id} not read, waiting on: ${String(error)}`)
    }
    if (run && run.run_attempt >= attempt && run.status === "completed") return { ended: run }
    if (deps.now() >= deadline) return last ? { last } : {}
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
    // Mixed runs every harness at its latest: which ones, as its install step says.
    const versions =
      log !== undefined && job.name.startsWith("Mixed")
        ? Object.fromEntries(
            ids.flatMap((id) => {
              const found = testedVersion(log, id)
              return found ? [[id, found]] : []
            }),
          )
        : undefined
    read.push({
      name: job.name,
      conclusion: job.conclusion!,
      url: job.html_url,
      ...(log === undefined ? {} : readJob(deps.register, job.name, log)),
      ...(versions ? { versions } : {}),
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

const labelLooks: { readonly [outcome in Outcome]: { color: string; description: string } } = {
  fails: { color: "d93f0b", description: "A harness release that fails the E2E" },
  passes: {
    color: "0e8a16",
    description: "A harness release that passed the E2E: its pin can move",
  },
}

/** The outcome's label, made once; GitHub answers 422 when it is there already. */
const ensureLabel = async (deps: Deps, outcome: Outcome): Promise<void> => {
  try {
    await deps.gh.request("POST", `repos/${deps.repo}/labels`, {
      name: labels[outcome],
      ...labelLooks[outcome],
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
  const { repo } = deps
  const pr = deps.pr
  if (!pr) throw new GitHubError(401, "no HARNESS_WATCH_TOKEN is set")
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
    labels: [labels.passes],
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
  const pr = deps.pr!
  const opened = await openPull(deps, {
    branch: branchOf(run.harness, run.version),
    title: pinTitle(run.harness, run.version),
    body: pinBody(run),
    files: async (main) => {
      const pins = await fileAt(pr, deps.repo, pinsPath, main)
      const releases = run.harness === "agy" ? await manifests(deps, pins) : {}
      return { [pinsPath]: bumpPins(pins, run.harness, run.version, releases) }
    },
  })
  if (!opened) return undefined
  deps.log(`Opened #${opened.number}: ${opened.html_url}`)
  const open = await pullsOf(deps, "state=open")
  for (const old of supersededPulls(open, run.harness, run.version)) {
    // eslint-disable-next-line no-await-in-loop -- Few, one at a time.
    await pr.request("POST", `repos/${deps.repo}/issues/${old.number}/comments`, {
      body: `Superseded by #${opened.number}, which moves the pin to ${run.version}.`,
    })
    // eslint-disable-next-line no-await-in-loop -- Few, one at a time.
    await pr.request("PATCH", `repos/${deps.repo}/pulls/${old.number}`, { state: "closed" })
    deps.log(`Closed #${old.number}, superseded`)
  }
  return opened
}

// What GitHub answers a token that may not do what it asked: refused, or, for a fine-grained
// token without the permission, a resource it can't see.
const refused = (error: unknown): error is GitHubError =>
  error instanceof GitHubError && [401, 403, 404].includes(error.status)

/** The pin's new entry for the ready issue, read with the Actions token, or why there is none. */
const entryOf = async (
  deps: Deps,
  run: Ended,
): Promise<{ readonly json: string } | { readonly missing: string }> => {
  try {
    const pins = await fileAt(deps.gh, deps.repo, pinsPath, "main")
    const releases = run.harness === "agy" ? await manifests(deps, pins) : {}
    return { json: pinEntry(bumpPins(pins, run.harness, run.version, releases), run.harness) }
  } catch (error) {
    return { missing: error instanceof Error ? error.message : String(error) }
  }
}

/** Opens the issue that names a green release ready to bump, or adds to it. */
const openReady = async (deps: Deps, run: Ended, issues: readonly Issue[], why: string) => {
  const action = readyAction(run, issues, why, await entryOf(deps, run))
  await ensureLabel(deps, "passes")
  if (action.kind === "open") {
    const issue = await deps.gh.request<Issue>("POST", `repos/${deps.repo}/issues`, {
      title: action.title,
      body: action.body,
      labels: [labels.passes],
    })
    return issue
  }
  if (action.kind === "comment")
    await deps.gh.request("POST", `repos/${deps.repo}/issues/${action.issue}/comments`, {
      body: action.body,
    })
  return action.kind === "comment" ? { number: action.issue } : undefined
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
    }),
    files: async (main) => {
      const read = (path: string) => fileAt(deps.pr!, deps.repo, path, main)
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
  if (!opened) return
  deps.log(`Opened #${opened.number}: ${opened.html_url}`)
  const open = await pullsOf(deps, "state=open")
  for (const older of supersededPulls(open, "nova", run.version)) {
    // eslint-disable-next-line no-await-in-loop -- Few, one at a time.
    await deps.pr!.request("POST", `repos/${deps.repo}/issues/${older.number}/comments`, {
      body: `Superseded by #${opened.number}, which moves Nova to pi ${run.version}.`,
    })
    // eslint-disable-next-line no-await-in-loop -- Few, one at a time.
    await deps.pr!.request("PATCH", `repos/${deps.repo}/pulls/${older.number}`, { state: "closed" })
  }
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
    /** An E2E run an earlier job dispatched, to follow on rather than dispatch one. */
    readonly run?: number
    /** How many jobs have followed it on before this one. */
    readonly follows?: number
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
  const before = prior({
    harness,
    version,
    pinned,
    issues,
    pulls,
    force: facts.force || facts.run !== undefined,
  })
  if (before.kind === "skip") {
    say(`${name}: nothing to run. ${before.reason}`)
    return said
  }
  const deadline = deps.now() + facts.minutes * 60_000
  const id = facts.run ?? (await dispatchE2E(deps, harness))
  const url = `https://github.com/${deps.repo}/actions/runs/${id}`
  say(facts.run ? `${name}: following E2E on, ${url}` : `${name}: E2E dispatched, ${url}`)
  // Anything that goes wrong from here is reported on the release's issue: the Worker has
  // marked the release seen, and dispatches it no more.
  const lost = (why: string, attempt = 1): Ended => ({
    harness,
    version,
    dispatched: version,
    pinned,
    conclusion: "",
    url,
    attempt,
    failed: [],
    artifacts: [],
    lost: why,
  })
  let ended: Ended
  try {
    let waited = await waitFor(deps, id, 1, deadline)
    const first = waited.ended
    // A first attempt that failed reruns its failed jobs once; one followed on from an earlier
    // job may have done that already.
    if (first?.run_attempt === 1 && ["failure", "timed_out"].includes(first.conclusion ?? "")) {
      say(`${name}: attempt 1 ended \`${first.conclusion}\`; its failed jobs run again`)
      try {
        await deps.gh.request("POST", `repos/${deps.repo}/actions/runs/${id}/rerun-failed-jobs`)
        waited = await waitFor(deps, id, 2, deadline)
      } catch (error) {
        say(`${name}: its failed jobs couldn't run again (${String(error)}); attempt 1 stands`)
      }
    }
    if (!waited.ended) {
      const follows = facts.follows ?? 0
      if (follows < maxFollows) {
        // A job runs 6 hours at most: the next one follows the run on, as the Macs may be busy.
        await deps.gh.request(
          "POST",
          `repos/${deps.repo}/actions/workflows/harness-release.yml/dispatches`,
          {
            ref: "main",
            inputs: {
              harness,
              version,
              force: "true",
              run: String(id),
              follows: String(follows + 1),
            },
          },
        )
        say(`${name}: still going after ${facts.minutes} minutes; another job follows it on`)
        return said
      }
      ended = lost(
        `it was still going after ${(follows + 1) * facts.minutes} minutes of waiting for it.`,
        waited.last?.run_attempt ?? 1,
      )
    } else ended = await endedOf(deps, waited.ended, { harness, version, pinned })
  } catch (error) {
    said.failed = true
    say(`${name}: following its run failed: ${String(error)}`)
    ended = lost(`Harness Release failed while following it: ${String(error).split("\n")[0]}`)
  }
  if (!ended.lost && compareVersions(ended.version, pinned) <= 0) {
    say(
      `${name}: the run installed ${ended.version}, which the pin is at or past; nothing to report.`,
    )
    said.failed = true
    return said
  }
  // The run may have installed a newer release than the one dispatched: what is reported.
  const reported = ended.version === version ? issues : await issuesOf(deps)
  const action = decide(ended, reported)
  if (action.kind === "none") {
    say(`${name}: ${action.reason} Nothing to report.`)
    said.failed = true
  } else if (action.kind === "open") {
    await ensureLabel(deps, "fails")
    const issue = await deps.gh.request<Issue>("POST", `repos/${deps.repo}/issues`, {
      title: action.title,
      body: action.body,
      labels: [labels.fails],
    })
    say(`${name}: fails; opened #${issue.number}, ${issue.html_url}`)
  } else if (action.kind === "comment") {
    await deps.gh.request("POST", `repos/${deps.repo}/issues/${action.issue}/comments`, {
      body: action.body,
    })
    say(`${name}: fails; added to #${action.issue}`)
  } else await green(deps, ended, reported, say, said)
  return said
}

// How many jobs after the first follow one run on, each waiting `minutes`.
const maxFollows = 3

/** A green run's end: its pin bump, or where the token can't, its "ready to bump" issue. */
const green = async (
  deps: Deps,
  run: Ended,
  issues: readonly Issue[],
  say: (line: string) => void,
  said: Said,
): Promise<void> => {
  const name = `${nameOf(run.harness)} ${run.version}`
  let where: string | undefined
  let opened: Pull | undefined
  await ensureLabel(deps, "passes")
  try {
    if (!deps.pr) throw new GitHubError(401, "no HARNESS_WATCH_TOKEN is set")
    opened = await bump(deps, run)
    where = opened ? `#${opened.number}` : undefined
    say(
      opened
        ? `${name}: green; opened #${opened.number}, ${opened.html_url}`
        : `${name}: green; its pin bump is open already`,
    )
  } catch (error) {
    const why = refused(error)
      ? `its token may not push the branch or open the pull request (${error.message.split("\n")[0]}).`
      : `opening it failed: ${String(error).split("\n")[0]}`
    const issue = await openReady(deps, run, issues, why)
    where = issue ? `#${issue.number}` : undefined
    say(`${name}: green; ${why} Opened or added to its ready issue${where ? ` ${where}` : ""}.`)
  }
  // The watch's older ready issues of this harness, which this one replaces.
  for (const old of supersededReports(issues, run.harness, run.version)) {
    // eslint-disable-next-line no-await-in-loop -- Few, one at a time.
    await deps.gh.request("POST", `repos/${deps.repo}/issues/${old.number}/comments`, {
      body: `Superseded: ${run.version} passed too${where ? ` (${where})` : ""}.`,
    })
    // eslint-disable-next-line no-await-in-loop -- Few, one at a time.
    await deps.gh.request("PATCH", `repos/${deps.repo}/issues/${old.number}`, { state: "closed" })
  }
  // A release reported failing before (a rerun forced since) is green now.
  const report = reportOf(issues, run.harness, run.version, "fails")
  if (report?.state === "open") {
    await deps.gh.request("POST", `repos/${deps.repo}/issues/${report.number}/comments`, {
      body: `Green on [a later run](${run.url})${where ? `: ${where}` : ""}.`,
    })
    await deps.gh.request("PATCH", `repos/${deps.repo}/issues/${report.number}`, {
      state: "closed",
    })
  }
  if (run.harness !== "pi" || !opened) return
  try {
    await bumpNova(deps, run, `#${opened.number}`)
  } catch (error) {
    said.failed = true
    const why = String(error).split("\n")[0]
    say(`Nova's bump to pi ${run.version} failed: ${why}`)
    // Said where it's read, as no later run makes it: this release's bump is open.
    await deps.gh.request("POST", `repos/${deps.repo}/issues/${opened.number}/comments`, {
      body: `Nova's bump to pi ${run.version} couldn't be opened (${why}). Move Nova's pin by hand, as #1450 did, once pi's GitHub release has its archives and \`SHA256SUMS\`.`,
    })
  }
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
    const prToken = process.env.PR_TOKEN
    const said = await follow(
      {
        repo: required("GITHUB_REPOSITORY"),
        gh: github(required("GH_TOKEN")),
        pr: prToken ? github(prToken) : undefined,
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
        ...(process.env.RUN ? { run: Number(process.env.RUN) } : {}),
        ...(process.env.FOLLOWS ? { follows: Number(process.env.FOLLOWS) } : {}),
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
