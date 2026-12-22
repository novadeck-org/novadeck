import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, sep } from "node:path"

import type { IpcMain } from "electron"
import { afterEach, beforeEach } from "vitest"

import { openInFileManagerChannel } from "../bridge"
import { describe, expect, it } from "../test"
import { registerFileManagerIpc } from "./file-manager"

describe("opening a location in the file manager", () => {
  let directory: string
  beforeEach(async () => {
    directory = await realpath(await mkdtemp(join(tmpdir(), "novadeck-file-manager-")))
  })
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true })
  })

  const setup = (
    options: {
      platform?: NodeJS.Platform
      problem?: string
      throws?: boolean
    } = {},
  ) => {
    let invoke!: Parameters<IpcMain["handle"]>[1]
    const opened: string[] = []
    const revealed: string[] = []
    const failures: string[] = []
    registerFileManagerIpc(
      {
        handle: (channel, handler) => {
          expect(channel).toBe(openInFileManagerChannel)
          invoke = handler
        },
      } as Pick<IpcMain, "handle">,
      {
        window: (event) => ((event as unknown as { own: boolean }).own ? "own" : undefined),
        open: async (path) => {
          opened.push(path)
          if (options.throws) throw new Error("no file manager")
          return options.problem ?? ""
        },
        reveal: (path) => {
          revealed.push(path)
          if (options.throws) throw new Error("no file manager")
        },
        failed: async (window) => void failures.push(window),
        ...(options.platform && { platform: options.platform }),
      },
    )
    return {
      opened,
      revealed,
      failures,
      request: (path: unknown, kind: unknown, own = true): Promise<unknown> =>
        Promise.resolve(invoke({ own } as never, path, kind)),
    }
  }

  it("reveals a file with its literal path and opens a folder as a directory", async () => {
    const file = join(directory, "a & b $(echo hi).jxr")
    await writeFile(file, "binary")
    const app = setup()
    expect(await app.request(file, "file")).toBe(true)
    expect(await app.request(directory, "folder")).toBe(true)
    expect(app.revealed).toEqual([file])
    expect(app.opened).toEqual([`${directory}${sep}`])
    expect(app.failures).toEqual([])
  })

  it("ignores requests from another page without opening a location or showing a dialog", async () => {
    const app = setup()
    expect(await app.request(directory, "folder", false)).toBe(false)
    expect(app.opened).toEqual([])
    expect(app.revealed).toEqual([])
    expect(app.failures).toEqual([])
  })

  it("ignores malformed paths and kinds", async () => {
    const app = setup()
    const paths = [
      null,
      42,
      "",
      "relative/file",
      "file:///tmp",
      `${directory}\u0000`,
      "/".repeat(32_768),
    ]
    expect(await Promise.all(paths.map((path) => app.request(path, "folder")))).toEqual(
      paths.map(() => false),
    )
    expect(await app.request(directory, "page")).toBe(false)
    expect(app.opened).toEqual([])
    expect(app.revealed).toEqual([])
    expect(app.failures).toEqual([])
  })

  it("reports a missing location and a folder replaced by a file without opening it", async () => {
    const file = join(directory, "replaced.desktop")
    await writeFile(file, "[Desktop Entry]")
    const app = setup()
    expect(await app.request(file, "folder")).toBe(false)
    expect(await app.request(join(directory, "gone"), "file")).toBe(false)
    expect(await app.request(directory, "file")).toBe(false)
    expect(app.opened).toEqual([])
    expect(app.revealed).toEqual([])
    expect(app.failures).toEqual(["own", "own", "own"])
  })

  it("reports when the system could not open or reveal the location", async () => {
    const file = join(directory, "file.png")
    await writeFile(file, "binary")
    const failed = setup({ problem: "No application" })
    expect(await failed.request(directory, "folder")).toBe(false)
    expect(failed.failures).toEqual(["own"])
    const threw = setup({ throws: true })
    expect(await threw.request(directory, "folder")).toBe(false)
    expect(await threw.request(file, "file")).toBe(false)
    expect(threw.failures).toEqual(["own", "own"])
  })

  it("reveals a macOS application package instead of launching it", async () => {
    const bundle = join(directory, "Example.app")
    await mkdir(bundle)
    const app = setup({ platform: "darwin" })
    expect(await app.request(bundle, "folder")).toBe(true)
    expect(app.revealed).toEqual([bundle])
    expect(app.opened).toEqual([])
  })

  it.skipIf(process.platform === "win32")(
    "reveals a link to a macOS application package",
    async () => {
      const bundle = join(directory, "Example.app")
      const link = join(directory, "ordinary-folder")
      await mkdir(bundle)
      await symlink(bundle, link)
      const app = setup({ platform: "darwin" })
      expect(await app.request(link, "folder")).toBe(true)
      expect(app.revealed).toEqual([link])
      expect(app.opened).toEqual([])
    },
  )
})
