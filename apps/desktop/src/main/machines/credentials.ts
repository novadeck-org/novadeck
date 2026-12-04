import { randomUUID } from "node:crypto"
import { readFile, rename, rm, writeFile } from "node:fs/promises"

import type { Log } from "@novadeck/log"

import { behindKeyring, keyrings, type KeyStorage } from "../transcript-key.js"

type Files = {
  readFile(path: string): Promise<Buffer>
  writeFile(path: string, data: Buffer, options: { mode: number; flush: boolean }): Promise<void>
  rename(from: string, to: string): Promise<void>
  rm(path: string, options: { force: true }): Promise<void>
}

/** The credentials the app holds for other machines, one each by runner id. */
export type CredentialStore = {
  get(machine: string): Promise<string | undefined>
  set(machine: string, credential: string): Promise<void>
  drop(machine: string): Promise<void>
}

const credentials = (value: unknown): Map<string, string> => {
  const found = new Map<string, string>()
  if (typeof value !== "object" || value === null || Array.isArray(value)) return found
  for (const [id, credential] of Object.entries(value))
    if (typeof credential === "string" && credential.length > 0) found.set(id, credential)
  return found
}

/**
 * Keeps credentials in `file`, all in one blob the system's secret store wraps (the Keychain,
 * DPAPI, or a Linux keyring, as the transcript key's is). Where it can't wrap them (no keyring,
 * a refused prompt) they are held in memory for this run only, and nothing is written: never
 * plain text. A file that is missing, unreadable or no longer unwraps starts empty, and stays
 * as it was until the next change replaces it. Writes go to a temporary file renamed over it.
 */
export const credentialStore = (
  host: {
    readonly storage: KeyStorage
    readonly platform: NodeJS.Platform
    readonly file: string
    readonly log: Log
  },
  files: Files = { readFile, writeFile, rename, rm },
): CredentialStore => {
  const { storage, platform, file, log } = host
  const wrapping = async (): Promise<boolean> => {
    if (platform === "linux" && !keyrings.has(storage.getSelectedStorageBackend())) return false
    return storage.isAsyncEncryptionAvailable().catch(() => false)
  }
  const load = async (): Promise<Map<string, string>> => {
    if (!(await wrapping())) {
      log.warn("machine-credentials.memory-only", "Machine credentials are kept for this run only.")
      return new Map()
    }
    try {
      const wrapped = await files.readFile(file)
      if (!behindKeyring(platform, wrapped)) throw new Error("Not behind a keyring.")
      const { result } = await storage.decryptStringAsync(wrapped)
      return credentials(JSON.parse(result))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        log.warn("machine-credentials.unreadable", "Machine credentials could not be read.", {
          err: error,
        })
      return new Map()
    }
  }
  let loaded: Promise<Map<string, string>> | undefined
  const held = (): Promise<Map<string, string>> => (loaded ??= load())
  // Writes go one after another, each of what the map holds when it runs.
  let writing: Promise<void> = Promise.resolve()
  const save = (map: Map<string, string>): Promise<void> => {
    writing = writing.then(async () => {
      if (!(await wrapping())) return
      const temporary = `${file}.${randomUUID()}.tmp`
      try {
        const wrapped = await storage.encryptStringAsync(JSON.stringify(Object.fromEntries(map)))
        if (!behindKeyring(platform, wrapped)) return
        await files.writeFile(temporary, wrapped, { mode: 0o600, flush: true })
        await files.rename(temporary, file)
      } catch (error) {
        await files.rm(temporary, { force: true }).catch(() => {})
        log.warn("machine-credentials.not-kept", "Machine credentials were not saved.", {
          err: error,
        })
      }
    })
    return writing
  }
  return {
    get: async (machine) => (await held()).get(machine),
    set: async (machine, credential) => {
      const map = await held()
      map.set(machine, credential)
      await save(map)
    },
    drop: async (machine) => {
      const map = await held()
      if (map.delete(machine)) await save(map)
    },
  }
}
