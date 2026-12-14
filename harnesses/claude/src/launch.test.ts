import { describe, expect, it } from "vitest"

import { claude } from "./index.js"
import { allowNovadeck } from "./shim.js"

const { kept, resume } = claude.launch

describe("the flags a resumed Claude Code keeps", () => {
  it("are its permission mode, model and effort, as it was launched with them", () => {
    expect(kept!(["--permission-mode", "plan", "--model", "opus", "--effort", "high"])).toEqual([
      "--permission-mode",
      "plan",
      "--model",
      "opus",
      "--effort",
      "high",
    ])
    expect(kept!(["--permission-mode=acceptEdits", "--model=sonnet"])).toEqual([
      "--permission-mode",
      "acceptEdits",
      "--model",
      "sonnet",
    ])
    expect(kept!(["--dangerously-skip-permissions"])).toEqual(["--dangerously-skip-permissions"])
    expect(kept!(["--allow-dangerously-skip-permissions"])).toEqual([
      "--allow-dangerously-skip-permissions",
    ])
  })

  it("keep each plugin and MCP config an agent's own flags gave, which a resume gives back", () => {
    const launched = kept!([
      "--plugin-dir",
      "/work/plugin a",
      "--plugin-dir=/work/b",
      "--mcp-config",
      "a.json",
      "b.json",
      "--add-dir",
      "/c",
      "fix it",
    ])
    expect(launched).toEqual([
      "--plugin-dir",
      "/work/plugin a",
      "--plugin-dir",
      "/work/b",
      "--mcp-config",
      "a.json",
      "--mcp-config",
      "b.json",
    ])
    expect(resume!("s-1", {}, launched)).toEqual(["claude", ...launched, "--resume", "s-1"])
    // Flags a resume is given again aren't given twice.
    expect(
      resume!("s-1", {}, launched, undefined, ["--plugin-dir=/work/b", "--mcp-config", "a.json"]),
    ).toEqual([
      "claude",
      "--plugin-dir",
      "/work/plugin a",
      "--mcp-config",
      "b.json",
      "--plugin-dir=/work/b",
      "--mcp-config",
      "a.json",
      "--resume",
      "s-1",
    ])
    // Its tool rules, but the one the shim adds to every launch, which its resume adds again;
    // and not `--add-dir`, whose dialog would hold a wake-up nobody watches.
    expect(
      kept!([
        "--allowed-tools=mcp__plugin_novadeck_novadeck",
        "--allowedTools",
        "Bash(git diff:*)",
        "Read",
        "--disallowed-tools",
        "WebFetch",
        "--tools",
        "default",
      ]),
    ).toEqual([
      "--allowed-tools",
      "Bash(git diff:*)",
      "--allowed-tools",
      "Read",
      "--disallowed-tools",
      "WebFetch",
      "--tools",
      "default",
    ])
    // A value no shell's quotes carry whole is left out.
    expect(kept!(["--plugin-dir", "C:\\x", "--plugin-dir", "$HOME/p"])).toEqual([])
  })

  it("leave out a prompt, a positional, the session, a print run and what it doesn't know", () => {
    expect(kept!(["fix the bug", "--dangerously-skip-permissions"])).toEqual([
      "--dangerously-skip-permissions",
    ])
    expect(kept!(["--resume", "s-1", "--session-id", "s-2", "--name", "x"])).toEqual([])
    expect(kept!(["--settings", "/x/statusline.json", "--agent", "reviewer"])).toEqual([])
    expect(kept!(["-p", "--permission-mode", "plan", "do it"])).toEqual([])
    expect(kept!(["--print", "--dangerously-skip-permissions"])).toEqual([])
    expect(kept!(["--made-up-flag", "--model", "opus"])).toEqual(["--model", "opus"])
    // Past `--`, the words are the prompt's.
    expect(kept!(["--", "--permission-mode", "plan"])).toEqual([])
  })

  it("don't read the value of another option as a flag, nor a list's words", () => {
    expect(kept!(["--system-prompt", "--model", "--effort", "low"])).toEqual(["--effort", "low"])
    expect(kept!(["--add-dir", "a", "b", "--model", "opus"])).toEqual(["--model", "opus"])
    expect(kept!(["--append-system-prompt=--model", "x"])).toEqual([])
  })

  it("take the last of a flag given twice, and nothing unfit for a shell's command line", () => {
    expect(kept!(["--model", "opus", "--model", "sonnet"])).toEqual(["--model", "sonnet"])
    expect(kept!(["--model", "opus[1m]"])).toEqual([])
    expect(kept!(["--model", "a b"])).toEqual([])
    expect(kept!(["--model", "$(x)"])).toEqual([])
    // PowerShell splits it into two arguments.
    expect(kept!(["--model", "a,b"])).toEqual([])
    expect(kept!(["--model"])).toEqual([])
    // As Commander reads it, the next word is the value, option or not: `--effort` is not one.
    expect(kept!(["--model", "--effort", "low"])).toEqual([])
  })

  it("give back only what a resume doesn't bring back, after the model and effort asked for", () => {
    const launched = kept!([
      "--permission-mode",
      "plan",
      "--model",
      "opus",
      "--effort",
      "high",
      "--dangerously-skip-permissions",
    ])
    // All are kept with the session; Claude Code brings back the mode and model itself.
    expect(launched).toEqual([
      "--permission-mode",
      "plan",
      "--model",
      "opus",
      "--effort",
      "high",
      "--dangerously-skip-permissions",
    ])
    expect(resume!("s-1", {}, launched)).toEqual([
      "claude",
      "--effort",
      "high",
      "--dangerously-skip-permissions",
      "--resume",
      "s-1",
    ])
    expect(resume!("s-1", { effort: "low" }, launched)).toEqual([
      "claude",
      "--effort",
      "low",
      "--dangerously-skip-permissions",
      "--resume",
      "s-1",
    ])
    expect(resume!("s-1", { model: "sonnet" }, launched)).toEqual([
      "claude",
      "--model",
      "sonnet",
      "--effort",
      "high",
      "--dangerously-skip-permissions",
      "--resume",
      "s-1",
    ])
    expect(resume!("s-1")).toEqual(["claude", "--resume", "s-1"])
  })

  it("give back a bypass however it was asked for, and no other mode or the offer of one", () => {
    expect(resume!("s-1", {}, kept!(["--permission-mode", "bypassPermissions"]))).toEqual([
      "claude",
      "--permission-mode",
      "bypassPermissions",
      "--resume",
      "s-1",
    ])
    expect(resume!("s-1", {}, kept!(["--permission-mode", "acceptEdits"]))).toEqual([
      "claude",
      "--resume",
      "s-1",
    ])
    // Unprobed, and a raise of permissions: only the stall is the safer failure.
    expect(resume!("s-1", {}, kept!(["--allow-dangerously-skip-permissions"]))).toEqual([
      "claude",
      "--resume",
      "s-1",
    ])
  })
})

describe("what the shim adds to let Novadeck's tools run", () => {
  it("is never kept, so each launch and resume gets it afresh from the shim", () => {
    const status = ["--settings", "/x/plugins/claude/statusline.json"]
    expect(claude.launch.kept!([...status, allowNovadeck, "--model", "opus"])).toEqual([
      "--model",
      "opus",
    ])
  })
})

describe("the choice a Claude Code agent opens its own kind on", () => {
  it("is its model and effort, and no permission mode", () => {
    const words = kept!(["--permission-mode", "plan", "--model", "sonnet", "--effort", "medium"])
    expect(claude.launch.chosen!(words)).toEqual({ model: "sonnet", effort: "medium" })
    expect(claude.launch.chosen!(kept!(["--dangerously-skip-permissions"]))).toEqual({})
  })
})
