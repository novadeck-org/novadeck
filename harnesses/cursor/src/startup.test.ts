import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import type { Where } from "@novadeck/harness-core/harness"
import { describe, expect, it } from "vitest"

import { heldScreen, hooksTrusted } from "./startup.js"

const rows = (text: string): string[] => text.split("\n")

describe("Grok Build held screens", () => {
  it("names a hook load error banner as hooks", () => {
    expect(
      heldScreen(rows("  Hooks loaded with 8 errors. See /hooks or grok inspect.")),
    ).toBe("hooks")
  })

  it("names the folder-trust question as startup", () => {
    expect(
      heldScreen(
        rows(`Do you trust the contents of this directory?
Yes, proceed                 y
No, quit                     n`),
      ),
    ).toBe("startup")
  })

  it("names the first-run welcome as startup", () => {
    expect(
      heldScreen(
        rows(`Thanks for trying Grok Build
  Resume session
  New worktree`),
      ),
    ).toBe("startup")
  })

  it("trusts Novadeck's hooks only while the plugin is enabled and not disabled", async () => {
    const home = await mkdtemp(join(tmpdir(), "grok-hooks-"))
    const where = {
      env: { GROK_HOME: home },
      home,
      platform: "linux",
      plugin: home,
    } satisfies Where
    const file = join(home, "config.toml")
    await writeFile(file, '[plugins]\nenabled = ["novadeck"]\n')
    expect(await hooksTrusted(where, "/work")).toBe(true)
    await writeFile(file, '[plugins]\nenabled = ["novadeck"]\ndisabled = ["novadeck"]\n')
    expect(await hooksTrusted(where, "/work")).toBe(false)
    await writeFile(file, "[plugins]\nenabled = []\n")
    expect(await hooksTrusted(where, "/work")).toBe(false)
  })

  it("returns undefined at the prompt", () => {
    expect(heldScreen(rows("fake-composer\nType a message"))).toBeUndefined()
  })
})