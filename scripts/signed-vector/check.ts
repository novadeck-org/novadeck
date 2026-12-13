import { readdirSync, readFileSync } from "node:fs"
import { join, relative, resolve, sep } from "node:path"

// The shared signed-build vector (architecture/signed-builds-rfc.md, §3) is novadeck-link's: the
// build its service worker's tests verify. The runner's tests read a copy of it
// (backend/runner/src/tunnel/vector), so they run with no network, on every system. This holds
// the copy to the commit its `source.json` pins, byte for byte, with no file more or fewer:
//
//   node scripts/signed-vector/check.ts [folder]
//
// To move the pin, set `commit` there and copy that commit's files in; this then says which
// still differ.

/** Where a copy comes from: a folder of a repository at a commit, without the files named. */
export type Source = {
  readonly repository: string
  readonly commit: string
  readonly folder: string
  readonly without: readonly string[]
}

const copyFolder = resolve(import.meta.dirname, "../../backend/runner/src/tunnel/vector")

// `token` goes with a request only where `to` says: GitHub's API, never where files are fetched.
const get = async (url: string, token?: string): Promise<Response> => {
  let last: unknown
  // A fetch that fails is tried again: nothing is concluded from an answer that never came.
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop -- One try after another.
      const answer = await fetch(url, {
        headers: { ...(token && { Authorization: `Bearer ${token}` }) },
        signal: AbortSignal.timeout(30_000),
      })
      if (answer.ok || (answer.status >= 400 && answer.status < 500 && answer.status !== 429))
        return answer
      last = new Error(`${url} answered ${answer.status}`)
    } catch (error) {
      last = error
    }
    // eslint-disable-next-line no-await-in-loop -- As above.
    await new Promise((done) => setTimeout(done, attempt * 2000))
  }
  throw last
}

// Every file under `folder`, by its path from there with `/` between parts.
const filesIn = (folder: string): string[] =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .toSorted()

/**
 * How the copy in `folder` differs from its source, each difference in words; none when it is
 * that commit's folder exactly. `source.json` itself is the copy's own.
 */
export const differences = async (
  folder: string,
  token?: string,
  api = "https://api.github.com",
  raw = "https://raw.githubusercontent.com",
): Promise<string[]> => {
  const source = JSON.parse(readFileSync(join(folder, "source.json"), "utf8")) as Source
  if (!/^[0-9a-f]{40}$/.test(source.commit))
    return ["source.json pins no commit: it must name all 40 characters of one."]
  const tree = await get(
    `${api}/repos/${source.repository}/git/trees/${source.commit}?recursive=1`,
    token,
  )
  if (!tree.ok) return [`${source.repository} has no commit ${source.commit} (${tree.status}).`]
  const listed = (await tree.json()) as {
    truncated?: boolean
    tree: { path: string; type: string }[]
  }
  if (listed.truncated === true) return ["The commit's list of files came cut short."]
  const theirs = listed.tree
    .filter((entry) => entry.type === "blob" && entry.path.startsWith(`${source.folder}/`))
    .map((entry) => entry.path.slice(source.folder.length + 1))
    .filter((path) => !source.without.includes(path))
    .toSorted()
  const ours = filesIn(folder).filter((path) => path !== "source.json")
  const found: string[] = []
  for (const path of ours) if (!theirs.includes(path)) found.push(`${path} is in the copy alone.`)
  const compared = await Promise.all(
    theirs.map(async (path) => {
      if (!ours.includes(path)) return `${path} is in the commit alone.`
      // With no token: a public repository's files, from a host the token isn't for.
      const answer = await get(
        `${raw}/${source.repository}/${source.commit}/${source.folder}/${path}`,
      )
      if (!answer.ok) return `${path} couldn't be fetched (${answer.status}).`
      const bytes = Buffer.from(await answer.arrayBuffer())
      return bytes.equals(readFileSync(join(folder, ...path.split("/"))))
        ? undefined
        : `${path} isn't the commit's.`
    }),
  )
  return [...found, ...compared.filter((line) => line !== undefined)]
}

if (import.meta.main) {
  const folder = resolve(process.argv[2] ?? copyFolder)
  const found = await differences(folder, process.env.GH_TOKEN)
  for (const line of found) console.error(`::error::The signed-build vector's copy: ${line}`)
  if (found.length > 0) process.exit(1)
  const { repository, commit } = JSON.parse(
    readFileSync(join(folder, "source.json"), "utf8"),
  ) as Source
  console.log(`The signed-build vector is ${repository}'s at ${commit}, byte for byte.`)
}
