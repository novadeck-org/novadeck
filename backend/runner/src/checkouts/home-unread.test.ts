import { execFileSync } from "node:child_process"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { vi } from "vitest"

import { expect, it } from "../test.js"
import type * as Git from "./git.js"
import { targetOf } from "./home.js"

// Git answers as ever, but runs out of time on what `slow.ref` names.
const slow = vi.hoisted(() => ({ ref: undefined as string | undefined }))
vi.mock("./git.js", async (load) => {
  const real = await load<typeof Git>()
  const git: typeof real.git = (folder, args, options) =>
    slow.ref !== undefined && args.some((each) => each.startsWith(slow.ref!))
      ? Promise.resolve({ ok: false, kind: "timeout", status: 0, said: "" })
      : real.git(folder, args, options)
  return { ...real, git }
})

it("names no main that keeps work for good where git can't say whether origin has one", async ({
  resources,
}) => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "novadeck-unread-")))
  resources.defer(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }))
  const run = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args], {
      cwd: root,
    })
  run("init", "--quiet", "-b", "main")
  run("commit", "--quiet", "--allow-empty", "-m", "first")
  expect((await targetOf(root, null))?.trunk?.name).toBe("main")
  slow.ref = "refs/remotes/origin/main"
  const target = await targetOf(root, null)
  expect(target?.holders.map((each) => each.name)).toEqual(["main"])
  expect(target?.trunk).toBeUndefined()
  // It may be ahead of origin's: no branch goes on its word.
  expect(target?.local?.name).toBe("main")
})
