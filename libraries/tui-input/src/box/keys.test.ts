import type { ScreenText } from "@novadeck/emulator/headless"
import { describe, expect, it } from "vitest"

import { screen } from "../testing/screens.js"
import { pressKeys, type BoxKeysHost } from "./keys.js"
import { pause } from "./pause.js"

/**
 * A shell mode's box as opencode's on a loaded runner: a Ctrl-C empties it only after `lagMs`,
 * and a Backspace that comes before it has is lost; one after it leaves the mode.
 */
const slowShell = (lagMs: number) => {
  let text = "ls -la"
  let shell = true
  let emptying = false
  const draw = (): ScreenText => screen({ rows: [`${shell ? "!" : ">"} ${text}`, ""], columns: 40 })
  const host: BoxKeysHost = {
    admit: () => undefined,
    write: (keys) => {
      for (const key of keys) {
        if (key === "\x03") {
          emptying = true
          setTimeout(() => {
            text = ""
            emptying = false
          }, lagMs)
        } else if (key === "\x7f" && !emptying && text === "") shell = false
      }
      return true
    },
    screen: () => Promise.resolve(draw()),
    holding: () => true,
  }
  return { host, draw }
}

const left = (seen: ScreenText) => seen.rows[0] === "> "

describe("pressing keys with a pause", () => {
  it("waits past a few polls for the screen to show the keys before it", async () => {
    // Four polls of 5 ms are long gone when this Ctrl-C lands.
    const { host, draw } = slowShell(120)
    const timing = { pollMs: 5, keysMs: 1_000 }
    await expect(pressKeys(host, timing, `\x03${pause}\x7f`, left)).resolves.toBeDefined()
    expect(draw().rows[0]).toBe("> ")
  })

  it("goes on after keysMs where the screen never changes, and says the end wasn't reached", async () => {
    const { host } = slowShell(10_000)
    const timing = { pollMs: 5, keysMs: 100 }
    const began = Date.now()
    await expect(pressKeys(host, timing, `\x03${pause}\x7f`, left)).resolves.toBeUndefined()
    expect(Date.now() - began).toBeLessThan(1_000)
  })
})
