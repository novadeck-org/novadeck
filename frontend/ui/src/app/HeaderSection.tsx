import { nextLimitReset } from "@novadeck/core/inbox"
import { viewModes } from "@novadeck/core/state"
import type { Project } from "@novadeck/core/types"
import { memo, useMemo, useState } from "react"

import { transitionWorkspace } from "../layouts/transition"
import { PinsBar } from "../projects/PinsBar"
import { arrangeProjects } from "../projects/project-arrangement"
import { nextStatusChange, projectAsks, projectStatuses } from "../projects/project-status"
import { ProjectWindowsContext, type ProjectWindowsView } from "../projects/project-windows"
import { useDesktop } from "../shell/desktop"
import { WorkspaceHeader } from "../shell/WorkspaceHeader"
import { unreadEnd } from "../terminals/unread-state"
import { useUiState, useWorkspaceServices, useWorkspaceState } from "./controller/context"
import { useStoreSelector } from "./controller/useStoreSelector"
import { routeUrl } from "./routing"
import { shallowEqual, shownViews } from "./selectors"
import { useShownView } from "./shown-view"
import { useAwayProjects, useMachinesToPlaceOn } from "./useMachines"
import { useMoveOn } from "./useTerminalMarks"

// The earlier of two times, either of which may be none.
const soonest = (a: number | undefined, b: number | undefined): number | undefined =>
  a === undefined ? b : b === undefined ? a : Math.min(a, b)

const noIds: readonly string[] = []

const sameProjects = (a: readonly Project[], b: readonly Project[]): boolean =>
  a.length === b.length && a.every((project, index) => shallowEqual(project, b[index]))

// The app header wired to the workspace: projects, views, search and preferences, and
// under it the bar of pinned projects.
export const HeaderSection = memo((): React.JSX.Element => {
  const { backend, commands, navigation, landing } = useWorkspaceServices()
  const {
    switchProject,
    openFolder,
    removeProject,
    moveProject,
    stepProject,
    toggleProjectPin,
    changeView,
    enterZen,
    setSwitcher,
  } = commands
  const projects = useWorkspaceState(
    (workspace) => workspace.projects.map(({ id, name, directory }) => ({ id, name, directory })),
    sameProjects,
  )
  const activeProjectId = useWorkspaceState((workspace) => workspace.activeProjectId)
  const view = useShownView()
  const desktop = useDesktop()
  const unread = useUiState((state) => state.unread)
  const arrangement = useUiState((state) => state.projectArrangement)
  // What the landed Inbox holds, as the tabs read it: its needs and done reports mark the
  // projects as they mark the tabs.
  const items = useStoreSelector(landing.inbox.state, (state) => state.items)
  // The time the marks are judged by: it moves on as a limit among the items resets, so
  // its project is marked then, and as an agent's wait passes by its grace, so its
  // project's mark clears then. The wait's end is read as a time, so the header renders
  // again only as it changes, not with every change to the projects.
  const [now, setNow] = useState(() => Date.now())
  const waitEndsAt = useWorkspaceState((workspace) => nextStatusChange(workspace.projects, now))
  useMoveOn(soonest(nextLimitReset(items, now), waitEndsAt), setNow)
  // The selectors close over `unread`, the items and the time, so a new one is a new
  // selector and recomputes.
  const statuses = useWorkspaceState(
    (workspace) =>
      projectStatuses(
        workspace.projects,
        (context, id) => unreadEnd(unread, context, id),
        items,
        now,
      ),
    shallowEqual,
  )
  const asks = useWorkspaceState(
    (workspace) =>
      projectAsks(workspace.projects, (context, id) => unreadEnd(unread, context, id), items, now),
    shallowEqual,
  )
  const { zen, enabledViews, homeTo } = useUiState(
    (state) => ({
      zen: Boolean(state.shell.zen),
      enabledViews: state.preferences.enabledViews,
      homeTo: routeUrl({
        ...state.location.route,
        // On a phone, home keeps the chosen view, which it shows as Focus anyway.
        view: desktop ? state.preferences.enabledViews[0]! : state.location.route.view,
        dialog: null,
      }),
    }),
    shallowEqual,
  )
  const pins = useMemo(() => arrangeProjects(projects, arrangement).pinned, [projects, arrangement])
  // Which projects other windows show, and the menu that opens one in a window of its own,
  // where the app opens project windows.
  const windowsOn = backend.projectWindows !== undefined
  const elsewhere = useUiState((state) => state.windows.elsewhere)
  const windowsView = useMemo<ProjectWindowsView | null>(
    () => (windowsOn ? { elsewhere: new Set(elsewhere), open: commands.openInNewWindow } : null),
    [windowsOn, elsewhere, commands.openInNewWindow],
  )
  // The switcher's dot leaves out the pins the bar shows. A phone has no bar: its header's room
  // is the switcher's, which reaches every project, pinned or not.
  const [shownPins, setShownPins] = useState<readonly string[]>(noIds)
  const project = projects.find((item) => item.id === activeProjectId)!
  const away = useAwayProjects()
  const openOn = useMachinesToPlaceOn()
  const select = (id: string): void => {
    const next = projects.find((item) => item.id === id)
    if (next) switchProject(next)
  }
  return (
    <ProjectWindowsContext value={windowsView}>
      <WorkspaceHeader
        hidden={zen}
        onZen={enterZen}
        zenable={desktop}
        view={view}
        enabledViews={shownViews(enabledViews, desktop)}
        projects={projects}
        away={away}
        project={project}
        statuses={statuses}
        asks={asks}
        arrangement={arrangement}
        onProjectMove={moveProject}
        onProjectStep={stepProject}
        onProjectTogglePin={toggleProjectPin}
        onProjectSelect={select}
        dotIgnores={desktop ? shownPins : noIds}
        onOpenFolder={backend.pickDirectory ? () => void openFolder() : undefined}
        openOn={openOn}
        onOpenOn={(machine, directory) => openFolder({ machine, directory })}
        onProjectRemove={removeProject}
        onViewChange={(id) => {
          if (view === id) return
          const direction = viewModes.indexOf(id) > viewModes.indexOf(view) ? 1 : -1
          transitionWorkspace(() => changeView(id), direction)
        }}
        homeTo={homeTo}
        onSearch={() => {
          setSwitcher(null)
          navigation.go({ dialog: "search" })
        }}
        onPreferences={() => {
          setSwitcher(null)
          navigation.go({ dialog: "preferences", section: null })
        }}
      />
      <PinsBar
        pins={pins}
        current={project.id}
        statuses={statuses}
        hidden={zen || !desktop}
        onSelect={select}
        onMove={moveProject}
        onStep={stepProject}
        onShown={setShownPins}
      />
    </ProjectWindowsContext>
  )
})
