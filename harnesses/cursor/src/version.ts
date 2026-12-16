import { execFile } from "node:child_process"
import { stat } from "node:fs/promises"

export const minimum = "2.0.0"
export const unknownFrom = "3.0.0"

export const standing = (version: string): "supported" | "outdated" | "unsupported" =>
  outdated(version) ? "outdated" : outdated(version, unknownFrom) ? "supported" : "unsupported"

const numbers = (version: string): [number, number, number] | undefined => {
  const found = /(\d+)\.(\d+)\.(\d+)/.exec(version.trim())
  return found ? [Number(found[1]), Number(found[2]), Number(found[3])] : undefined
}

export const outdated = (version: string, than: string = minimum): boolean => {
  const a = numbers(version)
  const b = numbers(than)
  if (!a || !b) return false
  for (let index = 0; index < 3; index += 1) if (a[index] !== b[index]) return a[index]! < b[index]!
  return false
}

const known = new Map<string, Promise<string | undefined>>()

/** `agent --version` prints `grok 2.0.21 ...`; returns the semver chunk. */
export const versionOf = async (
  program: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | undefined> => {
  const modified = await stat(program).then(
    (file) => file.mtimeMs,
    () => undefined,
  )
  if (modified === undefined) return undefined
  const key = `${program}\0${modified}`
  let found = known.get(key)
  if (!found) {
    const batch = /\.(?:cmd|bat)$/i.test(program)
    found = new Promise((resolve) =>
      execFile(
        batch ? `"${program}"` : program,
        ["--version"],
        { env, timeout: 15_000, windowsHide: true, ...(batch && { shell: true }) },
        (error, out) =>
          resolve(
            error || !/\bgrok\b/i.test(out) ? undefined : /(\d+\.\d+\.\d+\S*)/.exec(out)?.[1],
          ),
      ),
    )
    known.set(key, found)
  }
  return found
}