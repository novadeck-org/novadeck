import type { Conversations } from "@novadeck/core/conversation"
import type { SandboxState } from "@novadeck/core/desktop/sandbox"
import type {
  Backend,
  BackendConnectionState,
  BackendSink,
  BootProgress,
  TerminalKey,
  ThemeSource,
} from "@novadeck/core/port"
import { createStore, type MutableStore } from "@novadeck/core/store"
import { terminalKeyId } from "@novadeck/core/terminals/registry"
import type { Workspace } from "@novadeck/core/types"
import { demoTerminalsLife } from "@novadeck/demo"
import { isDemoMurmur } from "@novadeck/demo/addons/murmur"
import { isDemoVoice } from "@novadeck/demo/addons/voice"
import { createDemoInstalls } from "@novadeck/demo/agents/installs"
import { demoTurns } from "@novadeck/demo/agents/turns"
import { isDemoFeedback } from "@novadeck/demo/feedback"
import { isDemoFiles } from "@novadeck/demo/files"
import { isDemoInbox, type PermitHolders } from "@novadeck/demo/inbox"
import { demoPage } from "@novadeck/demo/page"
import { demoTour, isDemoTour } from "@novadeck/demo/tour"
import { createDemo, type DemoVariant } from "@novadeck/demo/variants"
import { babciaCuesOf } from "@novadeck/demo/videos/babcia"
import { launchCuesOf } from "@novadeck/demo/videos/launch"
import { sessionOf, terminalOf } from "@novadeck/demo/workspace"

import { accountGroups } from "./accounts"
import { approvalGroups, createDemoApprovals } from "./approvals"
import { babciaGroups } from "./babcia"
import type { BootRehearsals } from "./boot-rehearsal"
import { chatOfferGroups } from "./chat-offer"
import { createDebugPanel, type DebugPanel } from "./DebugPanel"
import { demoKeepAwake } from "./desktop/keep-awake"
import { createDemoPortable, type DemoPortable } from "./desktop/portable"
import { createDemoProjectWindows } from "./desktop/project-windows"
import { createDemoSandbox } from "./desktop/sandbox"
import { demoShowScale } from "./desktop/scale"
import { createDemoScreenReader } from "./desktop/screen-reader"
import { createDemoUninstall, type DemoUninstall } from "./desktop/uninstall"
import { updatesGroup, type DemoUpdates } from "./desktop/updates"
import {
  clearDemoWindowControls,
  createDemoWindowControls,
  type DemoWindowControls,
} from "./desktop/window-controls"
import { doorbellGroups } from "./doorbell"
import { feedbackGroups } from "./feedback"
import { filesGroups } from "./files"
import { folderViewGroups } from "./folder-view"
import { forgesGroups } from "./forges"
import { historyGroups } from "./history"
import { inboxGroups } from "./inbox"
import { installGroups } from "./installs"
import { launchGroups } from "./launch"
import { machinesGroups } from "./machines"
import { messageGroups } from "./messages"
import { modelGroups } from "./models"
import { murmurGroups } from "./murmur"
import { newerItemGroups } from "./newer"
import { pageGroups } from "./pages"
import { pdfGroups } from "./pdfs"
import { planGroups } from "./plans"
import { projectWindowGroups } from "./project-windows"
import { shellsGroups } from "./shells"
import { createDemoStates } from "./states"
import { sessionTarget } from "./terminals"
import { tourGroups } from "./tour"
import type { DemoActionContext } from "./types"
import { videoGroups } from "./videos"
import { voiceGroups } from "./voice"
import { createDemoWakes, wakeGroups } from "./wakes"
import { worksGroups } from "./works"

// What one connection to the demo knows of the boot that made it, and how the panel
// asks for another.
export type DemoLaunch = {
  readonly rehearsals: BootRehearsals
  // The page's theme, which the terminals draw in.
  readonly theme: ThemeSource
  readonly variant: DemoVariant
  // The restored terminals attach one by one, for a few seconds.
  readonly slowAttach: boolean
  // Boots into another variant.
  readonly switchVariant: (variant: DemoVariant) => void
  // Boots again, with the next boot attaching slowly.
  readonly armSlowAttach: () => void
  // What the desktop app says of its sandbox; undefined where it says nothing, as in a browser.
  readonly sandbox: SandboxState | undefined
  // Boots again with the desktop app saying this of its sandbox (or nothing).
  readonly setSandbox: (sandbox: SandboxState | undefined) => void
  // Whether the desktop app says a screen reader runs; undefined where nothing can tell, as in
  // a browser, which offers no Automatic in Preferences.
  readonly screenReader: boolean | undefined
  // Boots again with the desktop app saying this of a screen reader (or nothing).
  readonly setScreenReader: (running: boolean | undefined) => void
  // How the desktop app's window holds its own controls; undefined for one with its own title
  // bar, as on Linux, or a browser.
  readonly windowControls: DemoWindowControls | undefined
  // Boots again with the window holding its controls so (or with its own title bar).
  readonly setWindowControls: (controls: DemoWindowControls | undefined) => void
  // The portable copy the desktop app plays; undefined for an installed one.
  readonly portable: DemoPortable | undefined
  // Boots again as this portable copy (or an installed one).
  readonly setPortable: (portable: DemoPortable | undefined) => void
  // Boots again as an installed copy, then plays this on its updates: the Updates group's
  // way out of a portable copy, whose install entry would stand in for them.
  readonly bootInstalled: (play: (updates: DemoUpdates) => void) => void
  // What to play on this boot's updates, as `bootInstalled` armed it.
  readonly play: ((updates: DemoUpdates) => void) | undefined
  // The uninstall the desktop app offers; undefined for an app that offers none.
  readonly uninstall: DemoUninstall | undefined
  // Boots again with the desktop app offering this uninstall (or none).
  readonly setUninstall: (uninstall: DemoUninstall | undefined) => void
  // Whether the backend offers agent worktrees; false for a runner without the setting.
  readonly worktrees: boolean
  // Boots again with the backend offering agent worktrees or not.
  readonly setWorktrees: (offered: boolean) => void
  // Whether the desktop app can open a project in a window of its own; false in a browser.
  readonly projectWindows: boolean
  // Boots again with the app able to open windows or not.
  readonly setProjectWindows: (offered: boolean) => void
  // Whether this window is not the app's first, which leaves the one-time offers to the first.
  readonly extraWindow: boolean
  // Boots again as an extra window or as the first.
  readonly setExtraWindow: (extra: boolean) => void
  // Whether the backend offers forge integrations; false for a runner without them.
  readonly forges: boolean
  // Boots again with the backend offering forge integrations or not.
  readonly setForges: (offered: boolean) => void
}

// What the panel's groups read and change of the shell around the demo.
export type DemoShell = {
  readonly connection: MutableStore<BackendConnectionState>
  readonly crashes: MutableStore<number>
  // Shows the connection as reconnecting for a while, then connected again.
  readonly reconnect: (ms: number) => void
  // Offline until toggled back.
  readonly toggleOffline: () => void
  // Counts the crash loop and fails the terminals of the session on screen.
  readonly tripCrashLoop: (context: DemoActionContext) => void
  readonly terminals: () => number
}

const crashLoopMessage = "Runner keeps crashing"
// More restarts than the runner's guard allows in a minute.
const crashCount = 4
const attachMs = 3_000

const terminalCount = (workspace: Workspace | undefined): number =>
  workspace?.projects
    .flatMap((project) => project.history)
    .reduce((count, session) => count + session.state.roster.terminals.length, 0) ?? 0

// Each debug demo's panel, by its backend: the content preview's entry hands it to the app
// (see apps/previews/src/main.tsx), as a panel isn't part of what a backend offers.
const panels = new WeakMap<Backend, DebugPanel>()

/** The debug panel for a backend `createDebugDemo` made. */
export const debugPanelOf = (backend: Backend): DebugPanel | undefined => panels.get(backend)

// The window's controls the launch plays, drawn in the page; a launch with none takes away
// those an earlier boot drew.
const windowControlsOf = (
  controls: DemoWindowControls | undefined,
): Pick<Backend, "windowControls"> => {
  if (controls) return { windowControls: createDemoWindowControls(controls) }
  clearDemoWindowControls()
  return {}
}

// Wraps a demo variant in the shell the runner's backend has around it: a connection
// that can drop, a crash loop that can trip, a boot that takes its time, and the states
// the runner's terminals, agents and desktop can be in, all driven by the debug panel.
export const createDebugDemo = (launch: DemoLaunch): Backend => {
  const connection = createStore<BackendConnectionState>("connected")
  const crashes = createStore(0)
  const turns = demoTurns()
  // The Inbox is the demo's, made below; the states reach it only when an action runs.
  const states = createDemoStates(turns, () => inner.inbox)
  if (launch.portable?.offer) states.offer(launch.portable.offer)
  launch.play?.(states.updateControls)
  const projectWindows = createDemoProjectWindows({ extra: launch.extraWindow })
  let sink: BackendSink | undefined
  let latest: Workspace | undefined
  let failed: readonly TerminalKey[] = []
  let outage: ReturnType<typeof setTimeout> | undefined
  const restart = (key: TerminalKey): void => {
    if (sink) states.restart(key, sink.dispatch)
  }
  const inner = createDemo(
    launch.variant,
    {
      theme: launch.theme,
      runtime: {
        connection,
        screens: states.screens,
        restart,
        failPaste: states.failPaste,
        holds: states.holds,
        took: states.took,
      },
    },
    turns,
    true,
  )
  const approvals = createDemoApprovals(
    () => sink?.dispatch,
    () => latest,
  )
  const wakes = createDemoWakes(() => sink?.dispatch)
  const demoTerminals = demoTerminalsLife(inner)
  const total = Math.max(
    1,
    inner.seed.projects.reduce(
      (count, project) =>
        count + project.sessions.reduce((sum, session) => sum + session.terminals.length, 0),
      0,
    ),
  )
  const boot = createStore<BootProgress>({ attached: 0, total, done: false })

  const shell: DemoShell = {
    connection,
    crashes,
    reconnect: (ms) => {
      clearTimeout(outage)
      connection.update(() => "reconnecting")
      outage = setTimeout(() => connection.update(() => "connected"), ms)
    },
    toggleOffline: () => {
      clearTimeout(outage)
      connection.update((state) => (state === "unavailable" ? "connected" : "unavailable"))
    },
    tripCrashLoop: ({ selected, workspace, dispatch, note }) => {
      const key = selected()
      const session = key && sessionOf(workspace(), key)
      if (!key || !session || !dispatch) return note("Select a terminal first.")
      const target = sessionTarget(key)
      const terminals = session.state.roster.terminals
      for (const terminal of terminals) turns.release({ ...key, terminalId: terminal.id })
      dispatch(
        terminals.map((terminal) => ({
          type: "terminal/status",
          target,
          terminalId: terminal.id,
          status: { state: "failed", message: crashLoopMessage },
        })),
      )
      // Every session's failed terminals, an earlier trip's too, until Restart terminals.
      const tripped = terminals.map((terminal) => ({ ...target, terminalId: terminal.id }))
      const again = new Set(tripped.map(terminalKeyId))
      failed = [...failed.filter((each) => !again.has(terminalKeyId(each))), ...tripped]
      crashes.update(() => crashCount)
    },
    terminals: () => terminalCount(latest),
  }

  // Restarts what a trip failed and still is, not one already restarted by hand.
  const retry = (): void => {
    crashes.update(() => 0)
    failed.filter((key) => terminalOf(latest, key)?.state === "failed").forEach(restart)
    failed = []
  }

  const { worktrees: offered, forges: forgesOffered, ...withoutWorktrees } = inner
  const installs = createDemoInstalls()
  // On the panel's own agents, which the tour runs one of. The inner demo's tour is the one its
  // player follows, so the panel's actions reach it.
  const tour = isDemoTour(inner.tour) ? inner.tour : demoTour(() => latest)
  if (isDemoTour(tour)) {
    tour.follow(() => latest)
    // The lead's command waits in the panel's own approvals, which the person answers there.
    tour.approver(
      (from, command, cwd) =>
        new Promise((resolve) => approvals.askToRun(from, command, cwd, resolve, "confirm")),
    )
  }
  const backend: Backend = installs.wrap({
    ...withoutWorktrees,
    ...(launch.worktrees && offered ? { worktrees: offered } : {}),
    ...(launch.forges && forgesOffered ? { forges: forgesOffered } : {}),
    // A phone's page over the tunnel (the Sign-in page group's "Phone: …"): Preferences > About's
    // This phone, whose sign-out pairs again as the page's does.
    ...(demoPage.tunnel && {
      thisPhone: { name: "Safari on iPhone", computer: "studio-mac", signOut: demoPage.signOut },
    }),
    commit: (workspace, actions) => {
      latest = workspace
      inner.commit(workspace, actions)
    },
    start: (next) => {
      sink = next
      // Its terminals go with it, so a reboot leaves none of the old demo's behind.
      demoTerminals?.start()
      const stopInner = inner.start?.(next)
      if (launch.variant === "welcome") states.openWelcome()
      // The terminals attach one after another until all are.
      const ticker = launch.slowAttach
        ? setInterval(() => {
            const { attached } = boot.getSnapshot()
            boot.update(() => ({ attached: attached + 1, total, done: attached + 1 >= total }))
            if (attached + 1 >= total) clearInterval(ticker)
          }, attachMs / total)
        : undefined
      return () => {
        clearInterval(ticker)
        clearTimeout(outage)
        stopInner?.()
        demoTerminals?.stop()
        if (sink === next) sink = undefined
      }
    },
    connection,
    crashLoop: { crashes, retry },
    // The Inbox lists them first, and says how each ended, the dialog's answers too.
    approvals: isDemoInbox(inner.inbox)
      ? inner.inbox.followApprovals(approvals.approvals)
      : approvals.approvals,
    computer: approvals.desktop.computer,
    computerUse: approvals.desktop.computerUse,
    wakes: wakes.wakes,
    releaseLead: approvals.release,
    ...(launch.slowAttach ? { boot } : {}),
    agents: states.agents,
    tour,
    notices: states.notices,
    updates: states.updates,
    // The idle shells the runner may say hold a job, as the Updates group sets it.
    busyTerminals: () =>
      states.updateControls.busy.answer(
        (latest?.projects ?? []).flatMap((project) =>
          project.history.flatMap((session) =>
            session.state.roster.terminals
              .filter((terminal) => terminal.state === "idle")
              .map((terminal) => terminal.id),
          ),
        ),
      ),
    whatsNew: states.whatsNew,
    ...(launch.sandbox ? { sandbox: createDemoSandbox(launch.sandbox) } : {}),
    ...(launch.screenReader === undefined
      ? {}
      : { screenReader: createDemoScreenReader(launch.screenReader).screenReader }),
    ...(launch.portable ? { portable: createDemoPortable(launch.portable).portable } : {}),
    ...(launch.projectWindows ? { projectWindows: projectWindows.windows } : {}),
    ...(launch.uninstall ? { uninstall: createDemoUninstall(launch.uninstall).uninstall } : {}),
    ...windowControlsOf(launch.windowControls),
    showScale: demoShowScale,
    keepAwake: demoKeepAwake.keepAwake,
    keepAwakeFor: demoKeepAwake.keepAwakeFor,
    keepAwakeHolding: demoKeepAwake.keepAwakeHolding,
    pickDirectory: states.pickDirectory,
    ...(inner.moveTerminal ? { moveTerminal: states.moveTerminal(inner.moveTerminal) } : {}),
    ...(inner.conversations ? { conversations: states.chat(inner.conversations) } : {}),
  })
  // The Inbox lists the shipping permits the panel gives a chat, and takes them back through it.
  if (isDemoInbox(inner.inbox) && backend.conversations && "permitHolders" in backend.conversations)
    inner.inbox.holdPermits(backend.conversations as Conversations & PermitHolders)
  panels.set(
    backend,
    createDebugPanel({
      launch,
      shell,
      states: {
        ...states,
        groups: [
          ...states.groups,
          ...installGroups(installs, states),
          ...tourGroups(tour),
          ...projectWindowGroups(launch, projectWindows, () => latest),
          updatesGroup(launch, states.updateControls),
          ...approvalGroups(approvals, () => latest),
          ...wakeGroups(wakes, () => latest),
          ...inboxGroups(isDemoInbox(inner.inbox) ? inner.inbox : undefined, inner.seed),
          ...chatOfferGroups(launch, inner.conversations !== undefined),
          ...feedbackGroups(launch, isDemoFeedback(inner.feedback) ? inner.feedback : undefined),
          ...planGroups(inner.companions),
          ...videoGroups(inner.companions),
          ...newerItemGroups(inner.companions),
          ...pdfGroups(inner.companions),
          ...pageGroups(inner.companions),
          ...modelGroups(inner.companions),
          ...folderViewGroups(inner.companions),
          ...babciaGroups(babciaCuesOf(inner)),
          ...launchGroups(launchCuesOf(inner), () => launch.rehearsals.rehearse({ reboot: true })),
          ...doorbellGroups(inner.messages),
          ...messageGroups(inner.messages),
          ...murmurGroups(
            isDemoMurmur(inner.murmur) ? inner.murmur : undefined,
            inner.murmurSwitch,
          ),
          ...voiceGroups(isDemoVoice(inner.voice) ? inner.voice : undefined),
          ...historyGroups(inner.history),
          ...filesGroups(isDemoFiles(inner.files) ? inner.files : undefined),
          ...worksGroups(inner.works),
          ...forgesGroups(launch, inner),
          ...shellsGroups(inner),
          ...machinesGroups(inner),
          ...accountGroups(inner),
        ],
      },
      dispatch: () => sink?.dispatch,
      workspace: () => latest,
      addInBackground: (to) => {
        const target = sessionTarget(to)
        const directory = latest?.projects.find((each) => each.id === to.projectId)?.directory
        const terminal = inner.newTerminal({ target, directory: directory ?? "~" })
        sink?.dispatch([{ type: "terminal/add", target, terminal, select: false }])
        return { ...target, terminalId: terminal.id }
      },
    }),
  )
  return backend
}
