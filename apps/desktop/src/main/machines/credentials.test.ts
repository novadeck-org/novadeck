import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { Log } from "@novadeck/log"
import { afterEach, beforeEach } from "vitest"

import { context, describe, expect, it } from "../../test"
import type { KeyStorage } from "../transcript-key.js"
import { credentialStore } from "./credentials.js"

const silent = new Proxy({} as Log, { get: () => () => {} })

// A secret store that "wraps" by reversing the text, tagged `v11` as a Linux keyring's is.
const wrap = (text: string) => Buffer.from(`v11${text.split("").toReversed().join("")}`)
const unwrap = (data: Buffer) => data.toString().slice(3).split("").toReversed().join("")
const storage = (options: Partial<KeyStorage> = {}): KeyStorage => ({
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async (text) => wrap(text),
  decryptStringAsync: async (data) => ({ result: unwrap(data), shouldReEncrypt: false }),
  getSelectedStorageBackend: () => "gnome_libsecret",
  ...options,
})

let directory: string
let file: string
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "novadeck-machine-credentials-"))
  file = join(directory, "machine-credentials")
})
afterEach(() => rm(directory, { recursive: true, force: true }))

const open = (options: Partial<KeyStorage> = {}, platform: NodeJS.Platform = "linux") =>
  credentialStore({ storage: storage(options), platform, file, log: silent })

describe("the credential store", () => {
  it("keeps a credential per machine, wrapped, and reads it back on the next run", async () => {
    const first = open()
    await first.set("a", "secret-a")
    await first.set("b", "secret-b")
    const kept = await readFile(file)
    expect(kept.toString()).not.toContain("secret-a")
    expect(JSON.parse(unwrap(kept))).toEqual({ a: "secret-a", b: "secret-b" })
    expect(await readdir(directory)).toEqual(["machine-credentials"])
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600)

    const next = open()
    expect(await next.get("a")).toBe("secret-a")
    expect(await next.get("c")).toBeUndefined()
  })

  it("forgets a dropped credential for good", async () => {
    const store = open()
    await store.set("a", "secret-a")
    await store.drop("a")
    expect(await store.get("a")).toBeUndefined()
    expect(await open().get("a")).toBeUndefined()
  })

  it.each([
    ["no keyring", { getSelectedStorageBackend: () => "basic_text" }],
    ["no encryption", { isAsyncEncryptionAvailable: async () => false }],
  ])("holds credentials in memory only with %s", async (_name, options) => {
    const store = open(options)
    await store.set("a", "secret-a")
    expect(await store.get("a")).toBe("secret-a")
    expect(await readdir(directory)).toEqual([])
  })

  it("writes nothing a Linux fallback wrapped without a keyring", async () => {
    const store = open({ encryptStringAsync: async (text) => Buffer.from(`v10${text}`) })
    await store.set("a", "secret-a")
    expect(await store.get("a")).toBe("secret-a")
    expect(await readdir(directory)).toEqual([])
  })

  it("starts empty from a file that is corrupt or no longer unwraps, and replaces it on a change", async () => {
    await writeFile(file, "v11garbage")
    const store = open({
      decryptStringAsync: async () => {
        throw new Error("reset")
      },
    })
    expect(await store.get("a")).toBeUndefined()
    await store.set("a", "secret-a")
    expect(await open().get("a")).toBe("secret-a")

    await writeFile(file, wrap("not json"))
    expect(await open().get("a")).toBeUndefined()
  })

  it("leaves the file whole when a write fails", async () => {
    const store = open()
    await store.set("a", "secret-a")
    const failing = open({
      encryptStringAsync: async () => {
        throw new Error("prompt refused")
      },
    })
    await failing.set("b", "secret-b")
    expect(await failing.get("b")).toBe("secret-b")
    expect(await readdir(directory)).toEqual(["machine-credentials"])
    expect(await open().get("a")).toBe("secret-a")
  })
})

context("on another platform", () => {
  it("wraps with the system's store without a keyring's tag", async () => {
    const store = credentialStore({
      storage: storage({ encryptStringAsync: async (text) => Buffer.from(`v10${text}`) }),
      platform: "darwin",
      file,
      log: silent,
    })
    await store.set("a", "secret-a")
    expect(await readdir(directory)).toEqual(["machine-credentials"])
  })
})
