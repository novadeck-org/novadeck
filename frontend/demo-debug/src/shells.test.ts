import { createDemoShells } from "@novadeck/demo/shells"

import { shellsGroups } from "./shells"
import { describe, expect, it } from "./test"
import type { DemoActionContext } from "./types"

const setup = () => {
  const terminalShell = createDemoShells()
  const [group] = shellsGroups({ terminalShell })
  const run = (label: string) =>
    void group!.actions
      .find((action) => action.label === label)!
      .run({} as unknown as DemoActionContext)
  return { terminalShell, group: group!, run }
}

describe("the debug panel's Shell for new terminals group", () => {
  it("is in the App section, and every action names what appears", () => {
    const { group } = setup()
    expect(group.section).toBe("App")
    for (const action of group.actions) expect(action.hint).toMatch(/^Preferences > Terminal/)
  })

  it("offers each computer's shells, the demo's own first", () => {
    const { terminalShell, run } = setup()
    expect(terminalShell.shells.getSnapshot()).toEqual({
      system: "zsh",
      offered: ["bash", "zsh", "fish", "pwsh"],
    })
    run("Windows shells")
    expect(terminalShell.shells.getSnapshot()).toEqual({
      system: "cmd",
      offered: ["cmd", "powershell", "pwsh"],
    })
    run("Only the system shell")
    expect(terminalShell.shells.getSnapshot().offered).toEqual(["bash"])
  })

  it("picks a shell that isn't installed", () => {
    const { terminalShell, run } = setup()
    run("Picked shell not installed")
    expect(terminalShell.shell.getSnapshot()).toBe("fish")
    expect(terminalShell.shells.getSnapshot().offered).not.toContain("fish")
  })

  it("is left out for a backend whose shells aren't the demo's", () => {
    expect(shellsGroups({})).toEqual([])
  })
})
