// `node scripts/harness-watch/deploy.ts <out>`: the Worker's wrangler config, ready to
// deploy, written to <out>: wrangler.toml with its KV namespace added, found by its title on
// the account or made there the first time, so no id has to be made by hand and committed.
// CLOUDFLARE_API_TOKEN (Workers KV Storage: Edit) and CLOUDFLARE_ACCOUNT_ID as the deploy
// workflow sets them.

import { readFileSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

/** The namespace's title on the account. */
export const namespaceTitle = "novadeck-harness-watch-seen"

type Namespace = { readonly id: string; readonly title: string }

type Answer<T> = { readonly success: boolean; readonly result: T; readonly errors?: unknown }

/** The namespace's id: the one titled `namespaceTitle`, or a new one. */
export const namespaceId = async (
  account: string,
  token: string,
  fetch: typeof globalThis.fetch = globalThis.fetch,
): Promise<string> => {
  const base = `https://api.cloudflare.com/client/v4/accounts/${account}/storage/kv/namespaces`
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }
  const call = async <T>(url: string, init: RequestInit = {}): Promise<T> => {
    const response = await fetch(url, { ...init, headers })
    const answer = (await response.json()) as Answer<T>
    if (!response.ok || !answer.success)
      throw new Error(`${url} answered ${response.status}: ${JSON.stringify(answer.errors)}`)
    return answer.result
  }
  for (let page = 1; ; page += 1) {
    // eslint-disable-next-line no-await-in-loop -- Page after page, until one is short.
    const found = await call<Namespace[]>(`${base}?per_page=100&page=${page}`)
    const named = found.find((each) => each.title === namespaceTitle)
    if (named) return named.id
    if (found.length < 100) break
  }
  const made = await call<Namespace>(base, {
    method: "POST",
    body: JSON.stringify({ title: namespaceTitle }),
  })
  return made.id
}

/** wrangler.toml as deployed: its entry by its absolute path, and the namespace bound. */
export const deployConfig = (config: string, entry: string, id: string): string => {
  if (!/^[0-9a-f]{32}$/.test(id)) throw new Error(`Not a KV namespace id: ${id}`)
  const main = /^main = ".*"$/m
  if (!main.test(config)) throw new Error("wrangler.toml names no `main`")
  return [
    config.replace(main, `main = ${JSON.stringify(entry)}`).trimEnd(),
    "",
    "# What the Worker has seen of each harness (scripts/harness-watch/watch.ts).",
    "[[kv_namespaces]]",
    'binding = "SEEN"',
    `id = "${id}"`,
    "",
  ].join("\n")
}

const required = (name: string): string => {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set`)
  return value
}

if (import.meta.main) {
  try {
    const out = process.argv[2]
    if (!out) throw new Error("Usage: deploy.ts <out>")
    const id = await namespaceId(
      required("CLOUDFLARE_ACCOUNT_ID"),
      required("CLOUDFLARE_API_TOKEN"),
    )
    const config = readFileSync(new URL("wrangler.toml", import.meta.url), "utf8")
    const entry = fileURLToPath(new URL("worker.ts", import.meta.url))
    writeFileSync(out, deployConfig(config, entry, id))
    console.log(`KV namespace ${namespaceTitle}: ${id}`)
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  }
}
