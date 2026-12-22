import type { OfferedUninstall } from "@novadeck/core/desktop/uninstall"
import type { ForgeConnection, ForgeName } from "@novadeck/core/forges"
import type { AgentName } from "@novadeck/core/harnesses"
import { isOnBar } from "@novadeck/core/items"
import type { AgentMode, Backend } from "@novadeck/core/port"
import { orderedTiles, tileOf } from "@novadeck/core/roster"
import type { TerminalShell, TerminalShells } from "@novadeck/core/shells"
import { activeProject } from "@novadeck/core/state"
import type { SchemePreference, Tile } from "@novadeck/core/types"
import type { WorkLeft } from "@novadeck/core/works"
import { TourConsentDialog } from "@novadeck/tour/TourConsent"
import { useTourOffer, useTourRun } from "@novadeck/tour/TourProvider"
import {
  memo,
  Suspense,
  type ComponentProps,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"

import { AskAgent } from "../feedback/AskAgent"
import { terminalElement } from "../interaction/dom"
import type { MurmurAddonValue } from "../preferences/MurmurAddon"
import { disconnectAgent, runUninstall } from "../preferences/uninstall"
import type { UninstallValue } from "../preferences/UninstallApp"
import type { VoiceAddon } from "../preferences/VoiceInput"
import { WelcomeDialog } from "../preferences/WelcomeDialog"
import { CrashLoopDialog } from "../shell/CrashLoopDialog"
import { useDesktop } from "../shell/desktop"
import {
  ApprovalDialog,
  approvalView,
  sameApprovalView,
  type ApprovalView,
} from "../terminals/ApprovalDialog"
import { closeTeamTree, sameCloseTeamTree, type CloseTeamRow } from "../terminals/close-team"
import { CloseTerminalDialog } from "../terminals/CloseTerminalDialog"
import { MoveTeammateDialog } from "../terminals/MoveTeammateDialog"
import { visibleSwitcher } from "../terminals/recent"
import { TerminalSwitcher } from "../terminals/TerminalSwitcher"
import { sameWakeRows, WakeDialog, wakeRows, type WakeRow } from "../terminals/WakeDialog"
import { schemeCountOfTheme } from "../theme/themes"
import { CloseTeamRows } from "./CloseTeamRows"
import {
  useFeatureFlag,
  useUiState,
  useWorkspaceServices,
  useWorkspaceState,
} from "./controller/context"
import { useRouteDialog, type RouteDialog } from "./controller/useRouteDialog"
import { Preferences, TerminalSearch, TourClosingCard, TourStage } from "./deferred-views"
import { dingOf } from "./ding"
import { moveQuestionOf, sameMoveQuestion } from "./move-question"
import { useShownMurmur } from "./murmur-shown"
import { NameOffer } from "./NameOffer"
import {
  closeQuestion,
  crashLoopQuestion,
  currentContext,
  currentState,
  sameItems,
  shallowEqual,
} from "./selectors"
import { useShownView } from "./shown-view"
import {
  chatViewOn,
  revealExperimental,
  switchOffExperimental,
  type ExperimentalFeatures,
} from "./ui-store"
import { useForgeRuns } from "./useForgeRuns"
import { useInstalls } from "./useInstalls"
import { useMachines, useMachinesToPlaceOn } from "./useMachines"

// Rendered beside a deferred dialog, so it mounts only once the dialog's view has loaded.
const Loaded = ({
  dialog,
  onLoaded,
}: {
  readonly dialog: RouteDialog
  readonly onLoaded: (dialog: RouteDialog) => void
}): null => {
  useLayoutEffect(() => onLoaded(dialog), [dialog, onLoaded])
  return null
}

const closeTeamRows = (rows: readonly CloseTeamRow[]): React.JSX.Element => (
  <CloseTeamRows rows={rows} />
)

const noneLeft: readonly WorkLeft[] = []

const always = (): (() => void) => () => {}
// The backend's transcript setting, for Preferences; undefined where it keeps none.
const useTranscripts = (
  transcripts: Backend["transcripts"],
):
  | {
      readonly enabled: boolean
      readonly available: boolean
      readonly onChange: (enabled: boolean) => void
    }
  | undefined => {
  const enabled = useSyncExternalStore(
    transcripts?.enabled.subscribe ?? always,
    () => transcripts?.enabled.getSnapshot() ?? false,
  )
  return transcripts && { enabled, available: transcripts.available, onChange: transcripts.set }
}

// The backend's idle-agent wait, for Preferences; undefined where it stops none.
const useHibernation = (
  hibernation: Backend["hibernation"],
): { readonly minutes: number; readonly onChange: (minutes: number) => void } | undefined => {
  const minutes = useSyncExternalStore(hibernation?.after.subscribe ?? always, () =>
    hibernation?.after.getSnapshot(),
  )
  return hibernation && minutes !== undefined ? { minutes, onChange: hibernation.set } : undefined
}

// How agents work with each other, for Preferences; undefined where the backend has no such setting.
const useAgentMode = (
  agentMode: Backend["agentMode"],
): { readonly mode: AgentMode; readonly onChange: (mode: AgentMode) => void } | undefined => {
  const mode = useSyncExternalStore(
    agentMode?.mode.subscribe ?? always,
    () => agentMode?.mode.getSnapshot() ?? "herd",
  )
  return agentMode && { mode, onChange: agentMode.set }
}

// Whether Murmur shows and may run, for Preferences; undefined where the backend has no Murmur or
// no switch for it.
const useMurmurSwitch = (
  backend: Pick<Backend, "murmur" | "murmurSwitch">,
): { readonly enabled: boolean; readonly onChange: (enabled: boolean) => void } | undefined => {
  const { murmurSwitch } = backend
  const enabled = useSyncExternalStore(
    murmurSwitch?.enabled.subscribe ?? always,
    () => murmurSwitch?.enabled.getSnapshot() ?? false,
  )
  return backend.murmur && murmurSwitch && { enabled, onChange: murmurSwitch.set }
}

// Whether a switch the backend keeps is on, for Preferences; undefined where it has none.
const useSwitch = (
  toggle: Backend["shippingGate" | "tourHelp" | "computerUse"],
): { readonly enabled: boolean; readonly onChange: (enabled: boolean) => void } | undefined => {
  const enabled = useSyncExternalStore(
    toggle?.enabled.subscribe ?? always,
    () => toggle?.enabled.getSnapshot() ?? false,
  )
  return toggle && { enabled, onChange: toggle.set }
}

// How long after the welcome dialog closes the tour is offered, in ms.
const tourOfferDelayMs = 500

// Whether main is kept current, for Preferences; undefined where the backend has no such switch.
const useKeepMain = (
  keepMain: Backend["keepMain"],
): { readonly enabled: boolean; readonly onChange: (enabled: boolean) => void } | undefined => {
  const enabled = useSyncExternalStore(
    keepMain?.enabled.subscribe ?? always,
    () => keepMain?.enabled.getSnapshot() ?? true,
  )
  return keepMain && { enabled, onChange: keepMain.set }
}

// The shell new terminals start in and those offered, for Preferences; undefined where the
// backend has no such setting.
const useTerminalShell = (
  terminalShell: Backend["terminalShell"],
):
  | {
      readonly shell: TerminalShell
      readonly shells: TerminalShells
      readonly onChange: (shell: TerminalShell) => void
    }
  | undefined => {
  const shell = useSyncExternalStore(
    terminalShell?.shell.subscribe ?? always,
    () => terminalShell?.shell.getSnapshot() ?? "system",
  )
  const shells = useSyncExternalStore(
    terminalShell?.shells.subscribe ?? always,
    () => terminalShell?.shells.getSnapshot() ?? noShells,
  )
  return terminalShell && { shell, shells, onChange: terminalShell.set }
}
const noShells: TerminalShells = { system: "", offered: [] }

// Whether agents get worktrees, for Preferences; undefined where the backend has none.
const useWorktrees = (
  worktrees: Backend["worktrees"],
): { readonly enabled: boolean; readonly onChange: (enabled: boolean) => void } | undefined => {
  const enabled = useSyncExternalStore(
    worktrees?.enabled.subscribe ?? always,
    () => worktrees?.enabled.getSnapshot() ?? false,
  )
  return worktrees && { enabled, onChange: worktrees.set }
}

const noAsks: readonly never[] = []
// The first approval that asks the person at once, as its agent asked again once they told it
// yes in its terminal, with the terminals it names; the rest wait in the Inbox. One the person
// put aside unanswered (a newer Novadeck's) waits, unshown, until they go to the terminal that
// asked.
const useApproval = (
  approvals: Backend["approvals"],
  setAside: ReadonlyMap<string, string>,
): ApprovalView | null => {
  const first = useSyncExternalStore(
    approvals?.pending.subscribe ?? always,
    () => approvals?.pending.getSnapshot() ?? noAsks,
  ).find((each) => each.stage === "confirm" && !setAside.has(each.requestId))
  return useWorkspaceState(
    (workspace) => (first ? approvalView(first, workspace) : null),
    sameApprovalView,
  )
}

// The agents the last stop cut short, which the person is asked about, as their terminals are now.
const useWakeRows = (wakes: Backend["wakes"]): readonly WakeRow[] => {
  const pending = useSyncExternalStore(
    wakes?.pending.subscribe ?? always,
    () => wakes?.pending.getSnapshot() ?? noAsks,
  )
  return useWorkspaceState((workspace) => wakeRows(pending, workspace), sameWakeRows)
}

const noAgents: readonly never[] = []
// The backend's connectable agents and whether to offer them at first run.
// The welcome is the app's first window's: a window that is not the first never offers it.
const useAgents = (agents: Backend["agents"], extraWindow: boolean) => {
  const list = useSyncExternalStore(
    agents?.state.subscribe ?? always,
    () => agents?.state.getSnapshot() ?? noAgents,
  )
  const welcome = useSyncExternalStore(
    agents?.welcome.subscribe ?? always,
    () => agents?.welcome.getSnapshot() ?? false,
  )
  return { list, welcome: welcome && !extraWindow }
}

// The backend's forges and what each reads of its tool, for Preferences.
const useForges = (forges: Backend["forges"]): readonly ForgeConnection[] =>
  useSyncExternalStore(
    forges?.state.subscribe ?? always,
    () => forges?.state.getSnapshot() ?? noForges,
  )
const noForges: readonly never[] = []

// The backend's voice input addon for Preferences; undefined where it has none.
const useVoice = (voice: Backend["voice"]): VoiceAddon | undefined => {
  const state = useSyncExternalStore(voice?.state.subscribe ?? always, () =>
    voice?.state.getSnapshot(),
  )
  return voice && state && { state, actions: voice }
}

// The backend's murmur addon for Preferences; undefined where it has none.
const useMurmur = (murmur: Backend["murmur"]): MurmurAddonValue | undefined => {
  const state = useSyncExternalStore(murmur?.state.subscribe ?? always, () =>
    murmur?.state.getSnapshot(),
  )
  return murmur && state && { state, actions: murmur }
}

type ExperimentalSetting = {
  readonly on: boolean | undefined
  readonly onChange: (on: boolean) => void
  readonly revealed: boolean
  readonly onReveal: () => void
}

// Preferences' Experimental switch: whether the desktop app follows experimental builds, which is
// the IS_EXPERIMENTAL flag, asked of it each time Preferences opens; undefined where the app
// offers no choice. The switch and the flag change at once, as the app remembers the choice.
// Turning it off turns off all Experimental features with it; a Murmur already installed keeps working (`switchOffExperimental`).
// The switch is hidden while off until the person taps the version ten times; once revealed, or
// on at any time in this run, it stays until the next launch (`experimentalRevealed`).
const useExperimental = (
  channel: NonNullable<Backend["updates"]>["channel"],
  features: ExperimentalFeatures,
  open: boolean,
): ExperimentalSetting | undefined => {
  const { commands, ui } = useWorkspaceServices()
  const { setFeatureFlag } = commands
  const flag = useFeatureFlag("IS_EXPERIMENTAL")
  const revealed = useUiState((state) => state.experimentalRevealed)
  const [known, setKnown] = useState(false)
  // How many times the person flipped the switch: a read asked before the latest flip may
  // answer with the channel from before it, so it is not taken.
  const flips = useRef(0)
  useEffect(() => {
    if (!open || !channel) return undefined
    let current = true
    const asked = flips.current
    channel.get().then(
      (value) => {
        if (!current || flips.current !== asked) return
        setFeatureFlag("IS_EXPERIMENTAL", value === "experimental")
        if (value !== "experimental") switchOffExperimental(features)
        setKnown(true)
      },
      // A channel that can't be read counts as not experimental for these features.
      () => {
        if (current && flips.current === asked) switchOffExperimental(features)
      },
    )
    return () => {
      current = false
    }
  }, [open, channel, features, setFeatureFlag])
  return (
    channel && {
      on: known ? flag : undefined,
      revealed,
      onReveal: () => revealExperimental(ui),
      onChange: (next) => {
        flips.current += 1
        setFeatureFlag("IS_EXPERIMENTAL", next)
        setKnown(true)
        channel.set(next ? "experimental" : "stable")
        if (!next) switchOffExperimental(features)
      },
    }
  )
}

// The desktop app's version, for Preferences, asked of it each time Preferences opens;
// undefined until it has said, and where it never does.
const useVersion = (version: Backend["version"], open: boolean): string | undefined => {
  const [value, setValue] = useState<string>()
  useEffect(() => {
    if (!open || !version) return undefined
    let current = true
    version().then(
      (known) => {
        if (current) setValue(known)
      },
      () => {},
    )
    return () => {
      current = false
    }
  }, [open, version])
  return value
}

// What Preferences offers of uninstalling the app, asked of the desktop app each time Preferences
// opens; undefined until it has said, and where it offers nothing. Running it disconnects
// the connected agents first, one by one.
const useUninstall = (
  backend: Pick<Backend, "uninstall" | "agents">,
  connected: readonly AgentName[],
  open: boolean,
): UninstallValue | undefined => {
  const { uninstall, agents } = backend
  const [plan, setPlan] = useState<OfferedUninstall>()
  useEffect(() => {
    if (!open || !uninstall) return undefined
    let current = true
    uninstall.plan().then(
      (known) => {
        if (current) setPlan(known.kind === "unavailable" ? undefined : known)
      },
      () => {
        if (current) setPlan(undefined)
      },
    )
    return () => {
      current = false
    }
  }, [open, uninstall])
  if (!uninstall || !plan) return undefined
  return {
    plan,
    connected,
    quit: uninstall.quit,
    run: ({ keepData, onDisconnected }) =>
      runUninstall({
        connected,
        disconnect: (agent) =>
          agents
            ? disconnectAgent(agents, agent)
            : Promise.resolve("It can't be disconnected here."),
        uninstall: uninstall.run,
        keepData,
        onDisconnected,
      }),
  }
}

// The search dialog, which reads the terminals only while it is open, keeping the last it read
// for its way out: the overlays, which are mostly closed, never draw again for an agent's news.
const SearchHost = memo(
  ({
    open,
    ...props
  }: Omit<ComponentProps<typeof TerminalSearch>, "terminals">): React.JSX.Element => {
    const live = useWorkspaceState(
      (workspace) => (open ? orderedTiles(currentState(workspace).roster) : null),
      (a, b) => a === b || (a !== null && b !== null && sameItems(a, b)),
    )
    const [kept, setKept] = useState<readonly Tile[]>([])
    if (live !== null && live !== kept) setKept(live)
    return <TerminalSearch open={open} terminals={live ?? kept} {...props} />
  },
)

// The terminal switcher, which reads the terminals it lists itself, while it shows.
const SwitcherHost = ({
  ids,
  index,
  ...props
}: Omit<ComponentProps<typeof TerminalSwitcher>, "terminals" | "selected"> & {
  readonly ids: readonly string[]
  readonly index: number
}): React.JSX.Element => {
  const terminals = useWorkspaceState(
    (workspace) =>
      ids.flatMap((id) => {
        const tile = tileOf(currentState(workspace).roster, id)
        return tile ? [tile] : []
      }),
    sameItems,
  )
  return <TerminalSwitcher terminals={terminals} selected={ids[index]} {...props} />
}

// Dialogs and the terminal switcher, above the workspace.
export const WorkspaceOverlays = memo((): React.JSX.Element => {
  const { backend, commands, navigation, ui, workspace: workspaceStore } = useWorkspaceServices()
  const transcripts = useTranscripts(backend.transcripts)
  const hibernation = useHibernation(backend.hibernation)
  const agentMode = useAgentMode(backend.agentMode)
  const shippingGate = useSwitch(backend.shippingGate)
  const available = useSyncExternalStore(
    backend.computer?.state.subscribe ?? always,
    () => backend.computer?.state.getSnapshot().available ?? false,
  )
  const computerUse = useSwitch(backend.computerUse)
  const tourHelp = useSwitch(backend.tourHelp)
  const murmurSwitch = useMurmurSwitch(backend)
  const worktrees = useWorktrees(backend.worktrees)
  const keepMain = useKeepMain(backend.keepMain)
  const terminalShell = useTerminalShell(backend.terminalShell)
  const agents = useAgents(backend.agents, backend.projectWindows?.extra === true)
  const installs = useInstalls(backend.agents)
  // The other machines followed, for Preferences > Agents to group the agents by machine: each
  // one's harnesses, and whether a project there can take an install's terminal.
  const placeOn = useMachinesToPlaceOn()
  const machineList = useMachines()
  const placing = backend.machines?.placing
  const hereWord = machineList.find(({ id }) => id === backend.machines?.here)?.word
  const projectIds = useWorkspaceState(
    (state) => state.projects.map(({ id }) => id).join(" "),
    Object.is,
  )
  const machinesWithProjects = useMemo(
    () =>
      new Set(
        projectIds
          .split(" ")
          .map((id) => placing?.projectOf(id))
          .filter((machine) => machine !== undefined),
      ),
    [projectIds, placing],
  )
  const driver = useTourRun()
  // Whether the project the tour ran in is still there, for its closing card to offer removing.
  const tourProjectId = driver.closing?.projectId ?? null
  const tourProjectThere = useWorkspaceState(
    // The workspace keeps one project at least: the last one isn't removed.
    (state) =>
      tourProjectId !== null &&
      state.projects.length > 1 &&
      state.projects.some(({ id }) => id === tourProjectId),
    Object.is,
  )
  const tour = useTourOffer()
  const forgeList = useForges(backend.forges)
  const forgeRuns = useForgeRuns(backend.forges)
  // Approvals put aside unanswered, as this build can't answer them, by the terminal that asked:
  // going to that terminal brings its approval back.
  const [setAside, setSetAside] = useState<ReadonlyMap<string, string>>(new Map())
  const selectedTerminal = useWorkspaceState((workspace) => currentState(workspace).selected)
  // Going to a terminal, as the selection moves there, brings back what it asked.
  const [passed, setPassed] = useState(selectedTerminal)
  if (passed !== selectedTerminal) {
    setPassed(selectedTerminal)
    if ([...setAside.values()].includes(selectedTerminal))
      setSetAside(new Map([...setAside].filter(([, asker]) => asker !== selectedTerminal)))
  }
  const approval = useApproval(backend.approvals, setAside)
  const wakes = useWakeRows(backend.wakes)
  const voice = useVoice(backend.voice)
  const murmur = useMurmur(useShownMurmur(backend))
  const { go, closeDialog } = navigation
  const desktop = useDesktop()
  const { chooseRecent, updatePreferences, openSearchResult, closeSwitcher } = commands
  const { confirmClose, cancelClose, retryAfterCrashLoop, dismissCrashLoop } = commands
  const { confirmMove, cancelMove } = commands
  const moveAsk = useUiState((state) => state.moveAsk)
  const moveQuestion = useWorkspaceState(
    (workspace) => moveQuestionOf(workspace, moveAsk),
    sameMoveQuestion,
  )
  const crashes = useUiState(crashLoopQuestion)
  const pending = useUiState((state) => state.closing)
  const closingTerminal = useWorkspaceState(
    (workspace) => closeQuestion({ closing: pending }, workspace) ?? null,
  )
  const closingTeam = useWorkspaceState(
    (workspace) => (closingTerminal ? closeTeamTree(workspace, closingTerminal.id) : null),
    (a, b) => a === b || (a !== null && b !== null && sameCloseTeamTree(a, b)),
  )
  const view = useShownView()
  const { projectName, context } = useWorkspaceState(
    (workspace) => ({
      projectName: activeProject(workspace)!.name,
      context: currentContext(workspace),
    }),
    shallowEqual,
  )
  const { dialog, section, preferences, switcher, agentFocus } = useUiState(
    (state) => ({
      dialog: state.location.route.dialog,
      section: state.location.route.section,
      preferences: state.preferences,
      agentFocus: state.agentFocus,
      switcher: visibleSwitcher(state.recent.switcher, context, state.location.route.dialog),
    }),
    shallowEqual,
  )
  const searchLabel = view === "canvas" ? "Canvas" : view === "grid" ? "Grid" : "Focus"
  const { searching, settings, onExitComplete, onLoaded } = useRouteDialog(dialog, context)
  const experimental = useExperimental(backend.updates?.channel, backend, settings)
  const version = useVersion(backend.version, settings)
  const connectedAgents = useMemo(
    () => agents.list.filter((agent) => agent.connected).map((agent) => agent.agent),
    [agents.list],
  )
  const uninstall = useUninstall(backend, connectedAgents, settings)
  // Preferences shows what is installed and connected now.
  const refreshAgents = backend.agents?.refresh
  useEffect(() => {
    if (settings) refreshAgents?.()
  }, [settings, refreshAgents])
  // As do the forges, whose tools and sign-ins may have changed while Preferences was shut.
  const refreshForges = backend.forges?.refresh
  useEffect(() => {
    if (settings) void refreshForges?.()
  }, [settings, refreshForges])
  // A forge's install or sign-in asked for in Preferences waits for it to close, as an agent's
  // install does.
  const queuedForgeRun = useRef<() => void>(undefined)
  useEffect(() => {
    const queued = queuedForgeRun.current
    if (!queued || settings) return
    queuedForgeRun.current = undefined
    queued()
  }, [settings])
  const afterClose = (run: () => void): void => {
    if (!settings) return run()
    queuedForgeRun.current = run
    closeDialog()
  }
  // An install asked for in Preferences, which starts once Preferences has closed: closing it
  // goes back in the history, which would undo the terminal's own step there were it taken first.
  const queuedInstall = useRef<{
    agent: AgentName
    command: string
    on?: { readonly id: string; readonly word: string }
  }>(undefined)
  const { install } = installs
  useEffect(() => {
    const queued = queuedInstall.current
    if (!queued || settings) return
    queuedInstall.current = undefined
    install(queued.agent, queued.command, queued.on && { on: queued.on })
  }, [settings, install])
  const elsewhere = useMemo(
    () =>
      placeOn.flatMap((machine) => {
        const there = placing?.agents(machine.id)
        if (!there) return []
        return [
          {
            ...machine,
            agents: there,
            installing: installs.installingOn(machine.id),
            failures: installs.failuresOn(machine.id),
            ...(machinesWithProjects.has(machine.id) && {
              onInstall: (agent: AgentName, command: string) => {
                if (!settings) return install(agent, command, { on: machine })
                queuedInstall.current = { agent, command, on: machine }
                closeDialog()
              },
            }),
          },
        ]
      }),
    [placeOn, placing, installs, machinesWithProjects, settings, install, closeDialog],
  )
  return (
    <>
      {backend.agents && (
        <WelcomeDialog
          open={agents.welcome}
          agents={agents.list}
          onChange={backend.agents.set}
          onInstall={installs.install}
          installing={installs.installing}
          transcripts={transcripts}
          {...(schemeCountOfTheme(preferences.appearance.theme) > 1
            ? {
                scheme: {
                  value: preferences.appearance.scheme,
                  onChange: (scheme: SchemePreference) => {
                    const current = ui.getSnapshot().preferences
                    updatePreferences({
                      ...current,
                      appearance: { ...current.appearance, scheme },
                    })
                  },
                },
              }
            : {})}
          {...(backend.conversations
            ? {
                chatView: {
                  enabled: preferences.chatView,
                  onChange: (chatView: boolean) =>
                    updatePreferences(
                      { ...ui.getSnapshot().preferences, chatView },
                      { answersOffer: false },
                    ),
                },
              }
            : {})}
          onDone={() => {
            // The welcome dialog offers Agent Chat too. Starting has applied its choice already:
            // ticked, the offer is moot and answered; left unticked, as it starts, it is no answer,
            // so the offer only waits out this run and comes at a later launch.
            if (chatViewOn(ui.getSnapshot())) commands.declineChatOffer()
            else commands.holdChatOffer()
            backend.agents?.finishWelcome()
            // The tour, offered once to someone new, a beat after the dialog closes, so the
            // workspace shows behind it: Not now ends it, and only the Help menu offers it again.
            // Only where Nova needs no switch (`tourHelp`), as the tour then can always start, and
            // while Nova's free model has money left: past it, no offer, rather than a tour that
            // can't run.
            if (tour && backend.tourHelp) {
              const open = backend.tour?.available?.() ?? Promise.resolve(true)
              setTimeout(() => void open.then((yes) => yes && tour.offer()), tourOfferDelayMs)
            }
          }}
        />
      )}
      {driver.shown && (
        <Suspense fallback={null}>
          <TourStage
            {...driver.shown}
            onCaption={driver.captioned}
            onTouch={driver.touched}
            onShow={driver.show}
            onEnd={driver.end}
            onBack={driver.back}
          />
        </Suspense>
      )}
      {driver.closing && (
        <Suspense fallback={null}>
          <TourClosingCard
            spent={driver.closing.spent === true}
            canRemove={tourProjectThere}
            keepError={driver.closing.keepError}
            onRetryKeep={driver.retryKeep}
            onKeep={() => {
              const closing = driver.closing
              driver.close()
              if (!closing) return
              // Focus puts the agent's terminal and the live game side by side, where Canvas lays
              // the page's pane over the terminal. Ignored where Focus isn't enabled.
              commands.changeView("focus")
              if (closing.projectId) commands.revealTerminal(closing.terminalId, closing.projectId)
              else commands.reveal(closing.terminalId)
              const page = workspaceStore
                .getSnapshot()
                .projects.flatMap((project) => project.history)
                .flatMap(({ state }) => state.items)
                .find((item) => item.kind === "page" && isOnBar(item, closing.terminalId))
              if (page) commands.openBarTab(closing.terminalId, page.id)
            }}
            {...(backend.pickDirectory && {
              onOpen: () => {
                const closing = driver.closing
                const before = workspaceStore.getSnapshot().activeProjectId
                commands.openFolder().then(
                  () => {
                    const after = workspaceStore.getSnapshot().activeProjectId
                    // A folder picked, other than the tour's: its agent starts there, and the card
                    // goes.
                    if (!closing || after === before || after === closing.projectId) return
                    commands.add({ command: closing.agent })
                    driver.close()
                  },
                  // The card stays, for another try.
                  (error: unknown) => console.error("Novadeck couldn't open that folder:", error),
                )
              },
            })}
            onRemove={() => {
              if (driver.closing?.projectId) commands.removeProject(driver.closing.projectId)
            }}
            onClose={driver.close}
          />
        </Suspense>
      )}
      {tour && (
        <TourConsentDialog
          consent={tour.consent}
          agent={tour.agent}
          onRetry={tour.retry}
          onStart={tour.start}
          onClose={tour.close}
        />
      )}
      <CrashLoopDialog
        crashes={crashes || null}
        onRetry={retryAfterCrashLoop}
        onDismiss={dismissCrashLoop}
      />
      {backend.wakes && <WakeDialog rows={wakes} onAnswer={backend.wakes.answer} />}
      <CloseTerminalDialog
        terminal={closingTerminal}
        left={pending?.left ?? noneLeft}
        keepsHistory={backend.history !== undefined}
        team={closingTeam}
        teamRows={closeTeamRows}
        onConfirm={confirmClose}
        onCancel={cancelClose}
        returnFocus={(id) =>
          terminalElement(id)?.querySelector<HTMLElement>("[data-terminal-input]") ?? null
        }
      />
      <MoveTeammateDialog
        question={moveQuestion}
        onConfirm={confirmMove}
        onCancel={cancelMove}
        returnFocus={(id) => terminalElement(id)?.querySelector<HTMLElement>("button") ?? null}
      />
      {backend.approvals && (
        <ApprovalDialog
          approval={approval}
          onAnswer={backend.approvals.answer}
          onSetAside={(requestId) =>
            setSetAside((held) =>
              new Map(held).set(
                requestId,
                approval?.asker && !("named" in approval.asker) ? approval.asker.id : "",
              ),
            )
          }
        />
      )}
      <NameOffer />
      {backend.feedback?.ask && <AskAgent feedback={backend.feedback} />}
      {switcher && (
        <SwitcherHost
          mode={switcher.mode}
          project={projectName}
          onClose={closeSwitcher}
          onSelect={chooseRecent}
          ids={switcher.ids}
          index={switcher.index}
        />
      )}
      {/* Each dialog loads on its own; one opened before its chunk arrives appears once it does. */}
      <Suspense fallback={null}>
        <Loaded dialog="search" onLoaded={onLoaded} />
        <SearchHost
          onExitComplete={onExitComplete}
          open={searching}
          key={context}
          destination={searchLabel}
          onSelect={openSearchResult}
          onClose={closeDialog}
        />
      </Suspense>
      <Suspense fallback={null}>
        <Loaded dialog="preferences" onLoaded={onLoaded} />
        <Preferences
          key={`preferences/${context}`}
          onExitComplete={onExitComplete}
          open={settings}
          value={preferences}
          tab={section}
          focusAgent={agentFocus}
          onFocusedAgent={() => ui.update((state) => ({ ...state, agentFocus: null }))}
          onTabChange={(next, replace) => go({ section: next }, replace)}
          phone={!desktop}
          onChange={updatePreferences}
          onClose={closeDialog}
          {...(transcripts ? { transcripts } : {})}
          {...(hibernation ? { hibernation } : {})}
          {...(agentMode ? { agentMode } : {})}
          {...(computerUse && (available || computerUse.enabled) && { computerUse })}
          {...(shippingGate ? { shippingGate } : {})}
          {...(tourHelp ? { tourHelp } : {})}
          {...(murmurSwitch ? { murmurSwitch } : {})}
          {...(worktrees ? { worktrees } : {})}
          {...(keepMain ? { keepMain } : {})}
          {...(terminalShell ? { terminalShell } : {})}
          tour={tour !== undefined}
          notices={backend.notices !== undefined}
          screenReaderKnown={backend.screenReader !== undefined}
          scalable={backend.showScale !== undefined}
          awake={backend.keepAwake !== undefined}
          systemSounds={backend.notices?.sounds === true}
          hearSound={dingOf(backend, ui).preview}
          chat={backend.conversations !== undefined}
          {...(voice ? { voice } : {})}
          {...(murmur ? { murmur } : {})}
          {...(experimental ? { experimental } : {})}
          {...(version ? { version } : {})}
          {...(backend.openLogs ? { logs: backend.openLogs } : {})}
          {...(uninstall ? { uninstall } : {})}
          {...(backend.machineLinks ? { machineLinks: backend.machineLinks } : {})}
          {...(backend.serverUpdates ? { serverUpdates: backend.serverUpdates } : {})}
          {...(backend.machines ? { machines: backend.machines } : {})}
          {...(backend.thisPhone ? { thisPhone: backend.thisPhone } : {})}
          {...(backend.forges
            ? {
                forges: {
                  list: forgeList,
                  onInstall: (forge: ForgeName, command: string) => {
                    afterClose(() => forgeRuns.install(forge, command))
                  },
                  installing: forgeRuns.installing,
                  onSignIn: (forge: ForgeName, host: string, command: string) => {
                    afterClose(() => forgeRuns.signIn(forge, host, command))
                  },
                  signingIn: forgeRuns.signingIn,
                },
              }
            : {})}
          {...(backend.agents
            ? {
                agents: {
                  list: agents.list,
                  onChange: backend.agents.set,
                  // Preferences closes, for the person to watch the installer in its terminal;
                  // pressed as it is already closing, the install starts at once.
                  onInstall: (agent: AgentName, command: string) => {
                    if (!settings) return install(agent, command)
                    queuedInstall.current = { agent, command }
                    closeDialog()
                  },
                  installing: installs.installing,
                  ...(elsewhere.length > 0 && { here: hereWord, elsewhere }),
                },
              }
            : {})}
        />
      </Suspense>
    </>
  )
})
