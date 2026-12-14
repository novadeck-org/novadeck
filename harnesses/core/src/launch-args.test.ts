import { describe, expect, it } from "vitest"

import { argsRefusal, printRun, severs, useField, type OwnedFlags } from "./launch-args.js"

const owned: OwnedFlags = {
  flags: {
    "--model": useField("model"),
    "--resume": useField("resume"),
    "--bare": severs("it runs no hook"),
  },
  config: {
    options: ["-c", "--config"],
    keys: { model: useField("model"), "plugins.own.": "Novadeck sets its plugin itself." },
  },
}
const nonSession = { flags: ["-h", "--help"], print: ["-p", "--print"] }
const refusal = (args: readonly string[], rules: OwnedFlags = owned) =>
  argsRefusal(args, rules, nonSession)

describe("an agent's own launch flags", () => {
  it("are taken as options with their values, a list's and an empty one too", () => {
    expect(refusal(["--plugin-dir", "/home/x/plugin"])).toBeUndefined()
    expect(refusal(["--add-dir", "/a", "/b", "--permission-mode", "plan"])).toBeUndefined()
    expect(refusal(["--tools", ""])).toBeUndefined()
    expect(refusal(["--plugin-dir=/home/x/plugin", "-c", "tui.theme=dark"])).toBeUndefined()
    expect(refusal(["--append-system-prompt", "You review, and never edit."])).toBeUndefined()
  })

  it("start with an option: no prompt or command of their own", () => {
    expect(refusal(["mcp", "list"])).toMatch(/"mcp" isn't one/)
    expect(refusal(["do the thing"])).toMatch(/give a task in message/)
  })

  it("never end the options with --, as Novadeck puts the task after them", () => {
    expect(refusal(["--add-dir", "/a", "--", "hi"])).toMatch(/--: Novadeck puts the task/)
  })

  it("refuse a flag Novadeck owns, in any spelling, saying what to use", () => {
    expect(refusal(["--model", "opus"])).toBe(
      "--model isn't taken in args: Novadeck sets the model itself: give it in model.",
    )
    expect(refusal(["--model=opus"])).toMatch(/^--model isn't taken/)
    expect(refusal(["--resume", "abc"])).toMatch(/give its id in resume/)
    expect(refusal(["--bare"])).toMatch(/cut the agent off from Novadeck \(it runs no hook\)/)
  })

  it("refuse print, help and version flags, which open no session", () => {
    expect(refusal(["-p", "hi"])).toBe(`-p isn't taken in args: ${printRun}`)
    expect(refusal(["--help"])).toMatch(/prints and exits/)
  })

  it("refuse a config override of a key Novadeck sets, however written", () => {
    expect(refusal(["-c", "model=o3"])).toMatch(/^-c model isn't taken/)
    expect(refusal(["--config=model=o3"])).toMatch(/^--config model isn't taken/)
    expect(refusal(["-c", "plugins.own.mode=x"])).toMatch(/sets its plugin itself/)
    expect(refusal(["-c", "plugins.other.mode=x"])).toBeUndefined()
  })

  it("read a Go-style one-dash long option as its two-dash spelling", () => {
    expect(refusal(["-model", "x"], { ...owned, oneDash: true })).toMatch(/^--model isn't taken/)
    expect(refusal(["-model", "x"])).toBeUndefined()
  })

  it("hold only what every shell passes on as it is", () => {
    for (const word of ["C:\\Users\\x", '{"a":1}', "$HOME/x", "a;b", "100%", "`x`", "a&b", "!x"])
      expect(refusal(["--settings", word])).toMatch(/forward slashes/)
    expect(refusal(["--settings", "C:/Users/x/settings.json"])).toBeUndefined()
  })
})
