import { access, constants } from "node:fs/promises"

import { rulesOf } from "@novadeck/harness-core/conversation"
import type { Harness, Install } from "@novadeck/harness-core/harness"

import { fallbacks } from "./install.js"
import { standing, versionOf } from "./version.js"

const names = (platform: NodeJS.Platform): readonly string[] =>
  platform === "win32" ? ["agent.exe", "cursor-agent.exe"] : ["agent", "cursor-agent"]

const runnable = (path: string): Promise<boolean> =>
  access(path, constants.X_OK).then(
    () => true,
    () => false,
  )

/** Whether `program` is Grok Build: `agent --version` must report a `grok` release line. */
const isGrokBuild = async (program: string, env: NodeJS.ProcessEnv): Promise<boolean> => {
  const version = await versionOf(program, env)
  return version !== undefined
}

export const programOf = async (
  install: Install,
): Promise<{ readonly program: string; readonly version: string } | undefined> => {
  const rules = rulesOf(install)
  const path = install.env.PATH ?? install.env.Path ?? ""
  const folders = path.split(install.platform === "win32" ? ";" : ":").filter(Boolean)
  const candidates = [
    ...folders.flatMap((folder) => names(install.platform).map((name) => rules.join(folder, name))),
    ...(fallbacks(install) ?? []),
  ]
  for (const program of new Set(candidates)) {
    // eslint-disable-next-line no-await-in-loop -- first runnable grok wins
    if (!(await runnable(program))) continue
    // eslint-disable-next-line no-await-in-loop
    if (!(await isGrokBuild(program, install.env))) continue
    // eslint-disable-next-line no-await-in-loop
    const version = await versionOf(program, install.env)
    if (version !== undefined) return { program, version }
  }
  return undefined
}

export const limited: NonNullable<Harness["limited"]> = async (install) => {
  const found = await programOf(install)
  const known = found === undefined ? "supported" : standing(found.version)
  return known === "supported" ? undefined : known
}