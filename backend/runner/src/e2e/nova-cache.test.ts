import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { onTestFinished, vi } from "vitest"

import { DownloadError, type download } from "../engines/download.js"
import { describe, expect, it } from "../test.js"
import { fetched } from "./nova-cache.js"

describe("a file of Nova's release for the e2e cache", () => {
  // A folder of its own, and the place in it the file is saved as.
  const place = () => {
    const folder = mkdtempSync(join(tmpdir(), "novadeck-nova-cache-"))
    onTestFinished(() => rmSync(folder, { recursive: true, force: true }))
    return {
      from: "https://example.test/LICENSE",
      to: join(folder, "LICENSE"),
      sha256: "",
      size: 1,
    }
  }
  // Each try of the download in turn fails with its error, or goes through for none.
  const tries = (...failures: (Error | undefined)[]) => {
    const tried: string[] = []
    const get: typeof download = async ({ from }) => {
      tried.push(from)
      const failure = failures[tried.length - 1]
      if (failure) throw failure
    }
    return { tried, get }
  }
  const quiet = () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    onTestFinished(() => void error.mockRestore())
    return error
  }

  it("is downloaded again where the download failed, as its host answering 503", async () => {
    const said = quiet()
    const failure = new DownloadError("raw.githubusercontent.com answered 503.")
    const { tried, get } = tries(failure, failure, undefined)
    await fetched(place(), [0, 0, 0], get)
    expect(tried).toHaveLength(3)
    expect(said.mock.calls.flat().join("\n")).toContain("answered 503. Trying it again in 0 s")
  })

  it("fails with the last failure once its tries are spent", async () => {
    quiet()
    const failure = new DownloadError("raw.githubusercontent.com answered 503.")
    const { tried, get } = tries(failure, failure, failure)
    await expect(fetched(place(), [0, 0], get)).rejects.toThrow("answered 503")
    expect(tried).toHaveLength(3)
  })

  it("fails at once on what is no failed download", async () => {
    quiet()
    const { tried, get } = tries(new Error("no such folder"), undefined)
    await expect(fetched(place(), [0, 0], get)).rejects.toThrow("no such folder")
    expect(tried).toHaveLength(1)
  })

  it("is left as it is where the cache holds it", async () => {
    const file = place()
    writeFileSync(file.to, "kept")
    const { tried, get } = tries()
    await fetched(file, [0], get)
    expect(tried).toHaveLength(0)
  })
})
