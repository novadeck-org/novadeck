import { missingShell, shellChoices, shellDescription, type TerminalShells } from "./shells"
import { context, describe, expect, it } from "./test"

const linux: TerminalShells = { system: "zsh", offered: ["bash", "zsh", "fish", "pwsh"] }
const windows: TerminalShells = { system: "cmd", offered: ["cmd", "powershell", "pwsh"] }

describe("the shell picker's choices", () => {
  it("name the system shell first, then each other installed shell", () => {
    expect(shellChoices(linux, "system")).toEqual([
      { value: "system", label: "System shell (zsh)" },
      { value: "bash", label: "bash" },
      { value: "fish", label: "fish" },
      { value: "pwsh", label: "PowerShell 7" },
    ])
  })

  it("list the system shell's own program again only where it's the one picked", () => {
    expect(shellChoices(linux, "zsh").map(({ value }) => value)).toEqual([
      "system",
      "bash",
      "zsh",
      "fish",
      "pwsh",
    ])
  })

  it("name Windows' shells as Windows does", () => {
    expect(shellChoices(windows, "pwsh").map(({ label }) => label)).toEqual([
      "System shell (Command Prompt)",
      "Windows PowerShell",
      "PowerShell 7",
    ])
  })

  it("show a system shell Novadeck has no name for by its program", () => {
    expect(shellChoices({ system: "nu", offered: [] }, "system")).toEqual([
      { value: "system", label: "System shell (nu)" },
    ])
  })

  it("show a shell a later runner offers by its id, where this UI has no name for it", () => {
    const later = { system: "bash", offered: ["nu"] } as unknown as TerminalShells
    expect(shellChoices(later, "system").at(-1)).toEqual({ value: "nu", label: "nu" })
  })

  context("when the picked shell isn't installed any more", () => {
    it("keep it listed, marked, and say new terminals start the system shell", () => {
      const gone = { system: "bash", offered: ["bash" as const] }
      expect(missingShell(gone, "fish")).toBe(true)
      expect(shellChoices(gone, "fish").at(-1)).toEqual({
        value: "fish",
        label: "fish (not installed)",
      })
      expect(shellDescription(gone, "fish")).toBe(
        "fish isn't installed on the computer your terminals run on, so new terminals start the system shell. Install it there, or pick another.",
      )
    })
  })

  it("say what the pick does while it's installed", () => {
    expect(missingShell(linux, "fish")).toBe(false)
    expect(missingShell(linux, "system")).toBe(false)
    expect(shellDescription(linux, "fish")).toBe(
      "New terminals start in this shell, and so do agents in them. Open terminals keep theirs.",
    )
  })
})
