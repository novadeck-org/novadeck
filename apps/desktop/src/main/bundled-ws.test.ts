import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"

import { context, describe, expect, it } from "../test"

// The ws the production build bundles into the main process and the runner: every socket the
// app dials, as `machines.join` to another runner, goes through it. Bundled as is, its optional
// bufferutil and utf-8-validate became empty stubs it took for the real modules, so the first
// masked frame of 48 bytes or more threw ("bufferUtil.mask is not a function") and no handshake
// ever left. The build turns them off (electron.vite.config.ts), which leaves no stub to reach.

const output = join(process.cwd(), "out", "main")

// The built main-process files, by name, with their text.
const built = async (): Promise<{ readonly name: string; readonly text: string }[]> => {
  const names = (await readdir(output, { recursive: true })).filter((name) => name.endsWith(".js"))
  return Promise.all(
    names.map(async (name) => ({ name, text: await readFile(join(output, name), "utf8") })),
  )
}

describe("the compiled desktop app", () => {
  context("after the production build", () => {
    it("bundles ws without stand-ins for its optional native helpers", async () => {
      const files = (await built()).filter(({ text }) => text.includes("Sec-WebSocket-Key"))
      // The runner dials other runners, so the build carries ws: in its entry or a shared chunk.
      expect(files).not.toEqual([])
      for (const { name, text } of files) {
        // Vite's stand-in for an optional peer it couldn't find, which ws would call.
        expect(text, name).not.toMatch(/__viteOptionalPeerDep_(bufferutil|utf8Validate)_ws/)
        // Its switches are settled at build time, so no launch takes the stubbed branch.
        expect(text, name).not.toContain("process.env.WS_NO_BUFFER_UTIL")
        expect(text, name).not.toContain("process.env.WS_NO_UTF_8_VALIDATE")
      }
    })

    it("bundles no stand-in for an optional dependency it couldn't find", async () => {
      // Vite makes one an empty module, which the code that wanted it may take for the real one.
      for (const { name, text } of await built())
        expect(text, name).not.toContain("__viteOptionalPeerDep_")
    })
  })
})
