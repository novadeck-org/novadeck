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
  recent: [],
  activeAt: null,
  shells: false,
  ...some,
})
const worktree = { path: "/work/api", terminalId: "t1" }

describe("who is in a worktree", () => {
  it("is nobody where no terminal or program is, and not for a folder whose name it begins", async () => {
    const none = await occupancy([place({ root: "/work/other" })], ["/work/api-two"], "linux")
    expect(none(worktree)).toEqual({ who: undefined })
  })

  it("is someone where an agent works in it, or a terminal or program has it as its folder", async () => {
    const told = [
      await occupancy([place({ root: "/work/api", working: true })], [], "linux"),
      await occupancy([place({ root: "/x", folders: ["/work/api/src"] })], [], "linux"),
      await occupancy([], ["/work/api"], "linux"),
    ]
    expect(told.map((each) => each(worktree).who)).toEqual(["here", "here", "here"])
  })

  it("is the last place of an agent at rest", async () => {
    const last = await occupancy([place({ root: "/work/api", activeAt: 7 })], [], "linux")
    expect(last(worktree)).toEqual({ who: "last", at: 7 })
  })

  it("is an agent that has only begun to work there, its terminal in no checkout", async () => {
    const begun = { root: null, recent: ["/elsewhere", "/work/api/src"], activeAt: 3 }
    const at = async (working: boolean) =>
      (await occupancy([place({ ...begun, working })], [], "linux"))(worktree)
    expect(await at(true)).toEqual({ who: "here", at: 3 })
    expect(await at(false)).toEqual({ who: "last", at: 3 })
  })

  it("counts a background shell of the worktree's terminals only where programs can't be listed", async () => {
    const owner = [place({ root: "/x", shells: true })]
    expect((await occupancy(owner, undefined, "linux"))(worktree).who).toBe("here")
    expect((await occupancy(owner, [], "linux"))(worktree).who).toBeUndefined()
    const stranger = [place({ root: "/x", shells: true, terminalId: "t2" })]
    expect((await occupancy(stranger, undefined, "linux"))(worktree).who).toBeUndefined()
  })

  it.skipIf(process.platform === "win32")(
    "follows a link to the worktree",
    async ({ resources }) => {
      const holder = realpathSync(mkdtempSync(join(tmpdir(), "novadeck-occupied-")))
      resources.defer(() => rmSync(holder, { recursive: true, force: true }))
      mkdirSync(join(holder, "real"))
      symlinkSync(join(holder, "real"), join(holder, "link"))
      const linked = await occupancy([place({ root: "/x", folders: [join(holder, "link")] })], [])
      expect(linked({ path: join(holder, "real"), terminalId: null }).who).toBe("here")
    },
  )
})

describe("the folders programs run in", () => {
  it("reads lsof's listing, without git's own runs", () => {
    expect(parseLsof("p1\ncnode\nfcwd\nn/work/api\np2\ncgit\nfcwd\nn/work/b\n")).toEqual([
      "/work/api",
    ])
  })

  it("reads a name lsof escaped, byte by byte", () => {
    expect(parseLsof("p1\ncnode\nfcwd\nn/work/\\xc5\\xbc\\xc3\\xb3\\xc5\\x82w dir\n")).toEqual([
      "/work/żółw dir",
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
