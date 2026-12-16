import { readFile } from "node:fs/promises"
import { join } from "node:path"

import type { PromptShown } from "@novadeck/harness-core/events"
import type { Harness } from "@novadeck/harness-core/harness"

import { grokHome } from "./home.js"

const hookLoadBanner = /Hooks loaded with \d+ errors/i
const folderTrust = /Do you trust the contents of this directory/i
const welcome = /Thanks for trying Grok Build/i

/** Grok Build welcome before a session starts (Resume / New worktree). */
export const heldScreen: NonNullable<Harness["heldScreen"]> = (rows) => {
  const text = rows.join("\n")
  if (hookLoadBanner.test(text)) return "hooks"
  if (folderTrust.test(text)) return "startup"
  if (welcome.test(text) && rows.some((row) => /\bResume\b/.test(row))) return "startup"
  return undefined
}

const pluginName = "novadeck"

const pluginsSection = (toml: string): string =>
  /\[plugins\]([\s\S]*?)(?=\n\[|$)/.exec(toml)?.[1] ?? ""

const listed = (section: string, key: string): readonly string[] | undefined => {
  const body = new RegExp(`${key}\\s*=\\s*\\[([\\s\\S]*?)\\]`).exec(section)?.[1]
  if (body === undefined) return undefined
  return [...body.matchAll(/"([^"]+)"/g)].map((match) => match[1]!)
}

/**
 * Whether Grok Build runs Novadeck's plugin hooks. Plugins stay off until named in
 * `[plugins].enabled`, and `disabled` wins (probed 2026-12-16, 2.0.21, `agent plugin disable`).
 * There is no separate hooks-review screen: folder trust gates project hooks, and an enabled
 * trusted plugin runs. Read, never written.
 */
export const hooksTrusted: NonNullable<Harness["hooksTrusted"]> = async (where) => {
  let toml: string
  try {
    toml = await readFile(join(grokHome(where), "config.toml"), "utf8")
  } catch {
    return undefined
  }
  const plugins = pluginsSection(toml)
  const disabled = listed(plugins, "disabled") ?? []
  if (disabled.includes(pluginName)) return false
  const enabled = listed(plugins, "enabled")
  return enabled?.includes(pluginName) ?? false
}

export const signedOut: NonNullable<Harness["signedOut"]> = () => false

export const title = (): PromptShown | undefined => undefined

export const screenVersion = (): string | undefined => undefined

/** Scaffold: no screen version probe yet; marker unused until live-slice lands. */
export const screenMarker: NonNullable<Harness["screenMarker"]> = { text: "agent", columns: 5 }