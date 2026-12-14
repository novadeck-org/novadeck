import { describe, expect, it } from "vitest"

import { argsRefusal, printRun, severs, useField, type OwnedFlags } from "./launch-args.js"

const owned: OwnedFlags = {
  flags: {
    "--model": useField("model"),
    "--resume": useField("resume"),
    "--bare": severs("it runs no hook"),
    "-m": useField("model"),
    "-r": useField("resume"),
  },
  commands: { resume: useField("resume") },
  words: { agents: "Its shim runs it without Novadeck." },
  config: {
    options: ["-c", "--config"],
    keys: { model: useField("model"), "plugins.own.": "Novadeck sets its plugin itself." },
  },
}
const nonSession = {
  commands: ["update", "mcp"],
  flags: ["-h", "--help"],
  takesValue: ["-c", "--config", "--plugin-dir", "--add-dir", "--permission-mode", "--tools"],
  takesMany: ["--add-dir", "--tools"],
  print: ["-p", "--print"],
}
const refusal = (args: readonly string[], rules: OwnedFlags = owned) =>
  argsRefusal(args, rules, nonSession)

describe("an agent's own launch flags", () => {
  it("are taken as options with their values, a list's too", () => {
    expect(refusal(["--plugin-dir", "/home/x/plugin"])).toBeUndefined()
    expect(refusal(["--add-dir", "/a", "/b", "--permission-mode", "plan"])).toBeUndefined()
    // A value named as a command is still a value.
    expect(refusal(["--plugin-dir", "update", "--add-dir", "/a", "mcp"])).toBeUndefined()
    expect(refusal(["--plugin-dir=/home/x/plugin", "-c", "tui.theme=dark"])).toBeUndefined()
    expect(refusal(["--append-system-prompt", "You review, and never edit."])).toBeUndefined()
  })

  it("start with an option: no prompt or command of their own", () => {
    expect(refusal(["mcp", "list"])).toMatch(/"mcp" isn't one/)
    expect(refusal(["do the thing"])).toMatch(/give a task in message/)
  })

  it("hold no command after an option that takes no value", () => {
    expect(refusal(["--verbose", "update"])).toMatch(/"update" is a command/)
    expect(refusal(["--search", "resume", "--last"])).toMatch(
      /"resume" is a command, which args don't take: Novadeck resumes a session itself/,
    )
    expect(refusal(["--plugin-dir", "/p", "update"])).toMatch(/"update" is a command/)
  })

  it("hold no word its shim reads anywhere as a run without Novadeck, a value's too", () => {
    expect(refusal(["--add-dir", "agents"])).toBe(
      '"agents" isn\'t taken in args: Its shim runs it without Novadeck.',
    )
    expect(refusal(["--add-dir", "./agents"])).toBeUndefined()
  })

  it("hold no empty word, nor < or >, which Windows may pass a shim unquoted", () => {
    expect(refusal(["--tools", ""])).toMatch(/no empty word/)
    expect(refusal(["--append-system-prompt", "x>out.txt"])).toMatch(/<, >/)
  })

  it("refuse a short flag Novadeck owns with its value attached, as clap and Commander read it", () => {
    expect(refusal(["-mo3"])).toMatch(/^-m isn't taken/)
    expect(refusal(["-rabc"])).toMatch(/^-r isn't taken/)
    expect(refusal(["-cmodel=o3"])).toMatch(/^-c model isn't taken/)
    expect(refusal(["-c", " model=o3"])).toMatch(/^-c model isn't taken/)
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
    // Elsewhere it is `-m` with `odel` attached, as clap reads it.
    expect(refusal(["-model", "x"])).toMatch(/^-m isn't taken/)
  })

  it("hold only what every shell passes on as it is", () => {
    for (const word of ["C:\\Users\\x", '{"a":1}', "$HOME/x", "a;b", "100%", "`x`", "a&b", "!x"])
      expect(refusal(["--settings", word])).toMatch(/forward slashes/)
    expect(refusal(["--settings", "C:/Users/x/settings.json"])).toBeUndefined()
  })
})
