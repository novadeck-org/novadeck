// Where each harness's newest release is read, as a person's own copy finds it when it
// updates itself: npm's `latest` for the four published there, and Antigravity's own updater
// manifest for Antigravity, the same ones `NOVADECK_E2E_HARNESS=latest` installs from
// (backend/runner/src/e2e/install.ts). A test holds this table to harnesses.json, which the
// Worker can't read at run time.

/** A harness's id, as harnesses.json and E2E's `harnesses` input name it. */
export type HarnessId = "claude" | "codex" | "agy" | "opencode" | "pi"

export type Source =
  | { readonly kind: "npm"; readonly package: string }
  | { readonly kind: "manifest"; readonly url: string }

export const sources: { readonly [id in HarnessId]: Source } = {
  claude: { kind: "npm", package: "@anthropic-ai/claude-code" },
  codex: { kind: "npm", package: "@openai/codex" },
  // Linux's manifest: every platform's names the same version, and Linux's job runs first.
  agy: {
    kind: "manifest",
    url: "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json",
  },
  opencode: { kind: "npm", package: "opencode-ai" },
  pi: { kind: "npm", package: "@earendil-works/pi-coding-agent" },
}

export const ids = Object.keys(sources) as readonly HarnessId[]

/** Whether `text` is one of the harnesses' ids. */
export const isHarness = (text: string): text is HarnessId => ids.includes(text as HarnessId)

// A version is used in a branch name, an issue's marker and a workflow's input: plain
// numbers and the few marks a release adds, nothing a shell or a URL reads.
const safe = /^\d+(?:\.\d+)*(?:[-+][\w.]+)?$/

/** The version, once it is known to be a plain release version; `from` names its source. */
export const safeVersion = (version: unknown, from: string): string => {
  if (typeof version !== "string" || !safe.test(version))
    throw new Error(`${from} named no plain version: ${JSON.stringify(version)}`)
  return version
}

const numbers = (core: string): number[] =>
  core.split(/[.+]/).map((part) => Number.parseInt(part, 10) || 0)

/**
 * Compares two versions by their numbers, as `1.10.0` after `1.9.3`: negative when `a` is
 * older, positive when newer, 0 when they name the same numbers. A pre-release comes before
 * its release (`1.2.0-beta.1` before `1.2.0`).
 */
export const compareVersions = (a: string, b: string): number => {
  const [coreA = "", preA] = a.split(/-(.*)/s)
  const [coreB = "", preB] = b.split(/-(.*)/s)
  const [left, right] = [numbers(coreA), numbers(coreB)]
  for (let at = 0; at < Math.max(left.length, right.length); at += 1) {
    const difference = (left[at] ?? 0) - (right[at] ?? 0)
    if (difference !== 0) return difference
  }
  if (preA === preB) return 0
  if (preA === undefined) return 1
  if (preB === undefined) return -1
  return preA.localeCompare(preB, "en", { numeric: true })
}

const npmUrl = (name: string): string =>
  `https://registry.npmjs.org/${name.replace("/", "%2F")}/latest`

/** The newest release `source` names, read with `fetch`. */
export const latestOf = async (source: Source, fetch: typeof globalThis.fetch): Promise<string> => {
  const url = source.kind === "npm" ? npmUrl(source.package) : source.url
  const response = await fetch(url, { headers: { Accept: "application/json" } })
  if (!response.ok) throw new Error(`${url} answered ${response.status}`)
  const body = (await response.json()) as { version?: unknown }
  return safeVersion(body.version, url)
}
