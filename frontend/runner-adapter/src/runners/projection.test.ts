import type { WorkspaceAction } from "@novadeck/core/state"
import { workspaceFixture } from "@novadeck/core/testing"
import type { Workspace } from "@novadeck/core/types"

import { context, describe, expect, it } from "../test"
import { actionProject, projectArrangement, projectWorkspace, recordOf } from "./projection"

// A page over two runners: "project" is this runner's, "elsewhere" another's.
const page = (): Workspace => {
  const workspace = workspaceFixture()
  const [project] = workspace.projects
  return {
    ...workspace,
    projects: [...workspace.projects, { ...project!, id: "elsewhere", name: "Elsewhere" }],
  }
}
const mine = (projectId: string) => projectId === "project"
const target = { projectId: "project", workspaceSessionId: "initial" }
const there = { projectId: "elsewhere", workspaceSessionId: "initial" }

describe("a slice's part of the workspace", () => {
  context("over one runner, which owns every project", () => {
    it("is the workspace and its actions as they are, the same objects", () => {
      const workspace = workspaceFixture()
      const actions: WorkspaceAction[] = [{ type: "terminal/select", target, terminalId: "01" }]
      const projected = projectWorkspace(workspace, actions, () => true)
      expect(projected.workspace).toBe(workspace)
      expect(projected.actions).toBe(actions)
    })
  })

  context("over several runners", () => {
    it("holds its own projects alone, and still names the open project", () => {
      const workspace = { ...page(), activeProjectId: "elsewhere" }
      const projected = projectWorkspace(workspace, [], mine)
      expect(projected.workspace.projects.map(({ id }) => id)).toEqual(["project"])
      expect(projected.workspace.activeProjectId).toBe("elsewhere")
    })

    it("hands on the actions about its projects, and those about none", () => {
      const actions: WorkspaceAction[] = [
        { type: "terminal/select", target, terminalId: "01" },
        { type: "terminal/select", target: there, terminalId: "01" },
        { type: "session/rename", projectId: "elsewhere", workspaceSessionId: "s", name: "x" },
        { type: "project/renamed", projectId: "project", name: "Mine" },
      ]
      expect(projectWorkspace(page(), actions, mine).actions).toEqual([actions[0], actions[3]])
    })
  })
})

describe("the project an action is about", () => {
  it("is its target's, its project's, or the project it carries", () => {
    expect(actionProject({ type: "terminal/close", target, terminalId: "01" })).toBe("project")
    expect(actionProject({ type: "project/gone", projectId: "p", now: 1 })).toBe("p")
    const synced = workspaceFixture().projects[0]!
    expect(actionProject({ type: "project/sync", project: synced })).toBe("project")
  })
})

describe("the record an action from the runner changes", () => {
  it("is the project of what another client did to the projects and sessions", () => {
    expect(recordOf({ type: "project/renamed", projectId: "p", name: "P" })).toBe("p")
    expect(recordOf({ type: "sessions/arranged", projectId: "p", order: [] })).toBe("p")
    expect(recordOf({ type: "project/sync", project: workspaceFixture().projects[0]! })).toBe(
      "project",
    )
  })

  it("is none for what a terminal says", () => {
    expect(
      recordOf({ type: "terminal/status", target, terminalId: "01", status: { state: "running" } }),
    ).toBeUndefined()
  })
})

describe("how a slice keeps the switcher's arrangement on its runner", () => {
  it("holds its own projects in the person's order, and its pinned ones", () => {
    expect(
      projectArrangement(
        { order: ["elsewhere", "project", "gone"], pinned: ["elsewhere", "project"] },
        mine,
      ),
    ).toEqual({ order: ["project"], pinned: ["project"] })
  })
})
