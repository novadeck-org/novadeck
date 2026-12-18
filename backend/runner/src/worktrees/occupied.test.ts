import { spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { describe, expect, it } from "../test.js"
import { occupancy, parseLsof, programFolders, type Place } from "./occupied.js"

const place = (some: Partial<Place> & Pick<Place, "root">): Place => ({
  terminalId: "t1",
  working: false,
  folders: ["/elsewhere"],
  shells: false,
  ...some,
})
const worktree = { path: "/work/api", terminalId: "t1" }

describe("who is in a worktree", () => {
  it("is nobody where no terminal or program is, and not for a folder whose name it begins", async () => {
    const none = await occupancy([place({ root: "/work/other" })], ["/work/api-two"], "linux")
    expect(none(worktree)).toBeUndefined()
  })

  it("is someone where an agent works in it, or a terminal or program has it as its folder", async () => {
    const told = [
      await occupancy([place({ root: "/work/api", working: true })], [], "linux"),
      await occupancy([place({ root: "/x", folders: ["/work/api/src"] })], [], "linux"),
      await occupancy([], ["/work/api"], "linux"),
    ]
    expect(told.map((each) => each(worktree))).toEqual(["here", "here", "here"])
  })

  it("is the last place of an agent at rest", async () => {
    const last = await occupancy([place({ root: "/work/api" })], [], "linux")
    expect(last(worktree)).toBe("last")
  })

  it("counts a background shell of the worktree's terminals only where programs can't be listed", async () => {
    const owner = [place({ root: "/x", shells: true })]
    expect((await occupancy(owner, undefined, "linux"))(worktree)).toBe("here")
    expect((await occupancy(owner, [], "linux"))(worktree)).toBeUndefined()
    const stranger = [place({ root: "/x", shells: true, terminalId: "t2" })]
    expect((await occupancy(stranger, undefined, "linux"))(worktree)).toBeUndefined()
  })

  it.skipIf(process.platform === "win32")(
    "follows a link to the worktree",
    async ({ resources }) => {
      const holder = realpathSync(mkdtempSync(join(tmpdir(), "novadeck-occupied-")))
      resources.defer(() => rmSync(holder, { recursive: true, force: true }))
      mkdirSync(join(holder, "real"))
      symlinkSync(join(holder, "real"), join(holder, "link"))
      const linked = await occupancy([place({ root: "/x", folders: [join(holder, "link")] })], [])
      expect(linked({ path: join(holder, "real"), terminalId: null })).toBe("here")
    },
  )
})

describe("the folders programs run in", () => {
  it("reads lsof's listing, without git's own runs", () => {
    expect(parseLsof("p1\ncnode\nfcwd\nn/work/api\np2\ncgit\nfcwd\nn/work/b\n")).toEqual([
      "/work/api",
    ])
  })

  it("can't be told on Windows", async () => {
    expect(await programFolders("win32")).toBeUndefined()
  })

  it.skipIf(process.platform === "win32")("lists a running program's", async ({ resources }) => {
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "novadeck-program-")))
    resources.defer(() => rmSync(folder, { recursive: true, force: true }))
    const program = spawn(process.execPath, ["-e", "console.log(1);setInterval(()=>{},1e3)"], {
      cwd: folder,
      stdio: ["ignore", "pipe", "ignore"],
    })
    resources.defer(() => void program.kill())
    await new Promise((resolve) => program.stdout.once("data", resolve))
    expect(await programFolders()).toContain(folder)
  })
})
