import type { BackendAction } from "@novadeck/core/port"
import type { WorkspaceAction } from "@novadeck/core/state"
import type { Workspace } from "@novadeck/core/types"

import type { ProjectArrangement } from "../sessions/projects-feed"

// What one runner's backend (a slice) sees of a workspace that holds several runners' projects
// (architecture/multi-runner-frontend.md, "The projected workspace"). The composite over the
// slices hands each only its own part: its projects, and what the person did to them. Over one
// slice that is everything, handed on as it is, so a composite over one is the slice itself.

// Whether a project is a slice's to see.
export type Owns = (projectId: string) => boolean

// The project an action is about; undefined for one about none.
export const actionProject = (action: WorkspaceAction): string | undefined => {
  if ("target" in action) return action.target.projectId
  if ("projectId" in action) return action.projectId
  if ("project" in action) return action.project.id
  return undefined
}

// The project whose record an action from the runner changes, which only the backend that
// writes that record lays in; undefined for one that changes no record.
export const recordOf = (action: BackendAction): string | undefined => {
  switch (action.type) {
    case "session/shared":
    case "session/arrived":
    case "session/gone":
    case "sessions/arranged":
    case "project/renamed":
    case "project/gone":
      return action.projectId
    case "project/sync":
      return action.project.id
    default:
      return undefined
  }
}

export type Projection = {
  readonly workspace: Workspace
  readonly actions: readonly WorkspaceAction[]
}

// A slice's part of the workspace: its projects, and the actions about them or about none. The
// open project stays named, whichever slice has it. Where the slice owns every project, the
// workspace and actions are handed on as they are, the same objects.
export const projectWorkspace = (
  workspace: Workspace,
  actions: readonly WorkspaceAction[],
  owns: Owns,
): Projection => {
  const mine = workspace.projects.every(({ id }) => owns(id))
    ? workspace
    : { ...workspace, projects: workspace.projects.filter(({ id }) => owns(id)) }
  const kept = actions.every((action) => {
    const projectId = actionProject(action)
    return projectId === undefined || owns(projectId)
  })
    ? actions
    : actions.filter((action) => {
        const projectId = actionProject(action)
        return projectId === undefined || owns(projectId)
      })
  return { workspace: mine, actions: kept }
}

// How the person arranged the switcher, as a slice keeps it on its runner: its own projects
// alone, in the person's order, its pinned ones among them.
export const projectArrangement = (
  arrangement: ProjectArrangement,
  owns: Owns,
): ProjectArrangement => ({
  order: arrangement.order.filter(owns),
  pinned: arrangement.pinned.filter(owns),
})
