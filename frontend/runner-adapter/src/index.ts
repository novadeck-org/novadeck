import type { Backend, BackendConnection, ConnectFailure, ThemeSource } from "@novadeck/core/port"
import type { Project } from "@novadeck/protocol"
import { desktopApp } from "@novadeck/protocol/bridge"
import {
  connectRunner,
  desktop,
  hasCode,
  type Runner,
  type RunnerErrorCode,
} from "@novadeck/runner-client"
import { incompatibility, refusalOf, WireError } from "@novadeck/wire"
import { websocket, type Transport, type WireStatus } from "@novadeck/wire/client"

import {
  pause,
  runnerBackend,
  runnerSlice,
  type RunnerBackend,
  type RunnerBackendOptions,
} from "./backend"
import { computerInput } from "./computer-input"
import { desktopOptions } from "./desktop/app"
import { reportPoolTo, sizePoolTo } from "./desktop/renderer-pool"
import { machineBrowsers, runnerCalls } from "./runners/browsers"
import { compositeBackend, type RunnerSlice } from "./runners/composite"
import { followMachines, ownWord, type Following, type Reached } from "./runners/follow"
import { type Linking, machineLinking } from "./runners/linking"
import { machinePlacing } from "./runners/placing"
import { signInNotes, withSignInNotes, type SignInNotes } from "./runners/sign-in-notes"
import { followServedVersion, withLinkedRunners } from "./server-updates"
import { listProject } from "./sessions/listing"
import type { RunnerListing } from "./sessions/seed"
import { forgetClosedWindows } from "./sessions/views"

export { desktopMachines } from "./desktop/machines"

/** The desktop app's runner: the one the app starts, over a port it hands the page. */
export const desktopTransport = (): Transport => desktop()

/** A runner reached over a WebSocket, as `pnpm dev:web` starts one: its URL and token. */
export const webTransport = (): Transport => {
  const url = import.meta.env.VITE_NOVADECK_RUNNER_URL
  const token = import.meta.env.VITE_NOVADECK_RUNNER_TOKEN
  if (!url || !token)
    throw new WireError<RunnerErrorCode>(
      "CLOSED",
      "Set VITE_NOVADECK_RUNNER_URL and VITE_NOVADECK_RUNNER_TOKEN.",
    )
  return websocket(url, { token })
}

// Lists what the runner holds. A first run gets a "Home" project in the runner's home
// directory, and every project without a session gets one, so the workspace can open.
// A project removed meanwhile, as from another window, is left out.
// `records` says which projects' records this client writes: a host of a project another runner
// keeps creates no session in it (every project where absent).
// Only the own runner gets a Home: another machine's runner with no project lists none
// (`makeHome` false).
export const loadListing = async (
  runner: Pick<Runner, "projects" | "sessions" | "terminals" | "companions">,
  newId: () => string,
  now: () => number,
  records: (projectId: string) => boolean = () => true,
  makeHome = true,
): Promise<RunnerListing> => {
  const load = (project: Project) => listProject(runner, project, newId, now, records(project.id))
  const listed = await Promise.all((await runner.projects.list()).map(load))
  const loaded = listed.filter((item) => item !== undefined)
  if (loaded.length || !makeHome) return loaded
  const home = await load(await runner.projects.create({ id: newId(), name: "Home" }))
  if (!home)
    throw new WireError<RunnerErrorCode>("NOT_FOUND", "The runner removed the new Home project.")
  return [home]
}

const newId = (): string => crypto.randomUUID()

// How long closing waits for the last saves before disconnecting anyway.
const closeGraceMs = 2_000
// What went wrong, sorted by what the person can do about it, in words for them and
// with the code and the runner's own message for anyone reporting it.
const transient: readonly RunnerErrorCode[] = [
  "DISCONNECTED",
  "CLOSED",
  "CLOSING",
  "RESOURCE_LIMIT",
]
/**
 * Tells `listener`, once, that the runner's link ended for good for a reason the person must
 * act on (an unauthorized one: the reconnection's handshake says why, as that this device was
 * signed out); not a link closed here, nor one the desktop app starts a new runner for.
 * Returns what stops listening.
 */
export const watchEnd = (
  runner: Pick<Runner, "watch" | "status">,
  listener: (failure: ConnectFailure) => void,
): (() => void) => {
  const statuses = runner.watch()
  let stopped = false
  const tell = (status: WireStatus): boolean => {
    if (status.state !== "closed") return false
    const failure = status.error && connectFailure(status.error)
    if (!stopped && failure?.kind === "unauthorized") listener(failure)
    return true
  }
  void (async () => {
    for await (const status of statuses) if (stopped || tell(status)) return
    tell(runner.status)
  })().catch(() => {})
  return () => {
    stopped = true
    void statuses.return?.()
  }
}

export const connectFailure = (
  error: unknown,
  // Whether this page is the desktop app's, which updates itself, or a browser's, which
  // loads the runner's newer page when it reloads.
  inApp: boolean = desktopApp() !== undefined,
): ConnectFailure => {
  if (!(error instanceof WireError))
    return {
      kind: "unknown",
      message: "Something went wrong starting Novadeck.",
      code: "UNKNOWN",
      detail: error instanceof Error ? error.message : String(error),
    }
  const { code } = error
  const detail = error.message
  if (hasCode(error, ...transient))
    return { kind: "transient", message: "The runner didn't start.", code, detail }
  if (hasCode(error, "INCOMPATIBLE_PROTOCOL")) {
    // The wire says which side is behind; a refusal it couldn't place came from a runner
    // older than every window.
    if (incompatibility(error)?.behind !== "client")
      return {
        kind: "incompatible",
        update: "runner",
        message: "The runner is older than this app. Update Novadeck where the runner runs.",
        code,
        detail,
      }
    return inApp
      ? {
          kind: "incompatible",
          update: "app",
          message: "This app is older than its runner. Update Novadeck to connect.",
          code,
          detail,
        }
      : {
          kind: "incompatible",
          update: "app",
          reload: true,
          message: "This page is older than its runner. Reload it to load the newer Novadeck.",
          code,
          detail,
        }
  }
  if (hasCode(error, "WORKSPACE_TOO_NEW"))
    return {
      kind: "outdated",
      message:
        "A newer version of Novadeck has used this workspace, so this copy is out of date. Open the newer one.",
      code,
      detail,
    }
  if (hasCode(error, "UNAUTHORIZED"))
    return refusalOf(error) === "revoked"
      ? {
          kind: "unauthorized",
          revoked: true,
          message:
            "This device was signed out of the runner. The runner's owner can let it in again with a new credential.",
          code,
          detail,
        }
      : { kind: "unauthorized", message: "The runner didn't accept this app.", code, detail }
  return { kind: "unknown", message: "Something went wrong starting Novadeck.", code, detail }
}

const unavailable = (error: unknown): Error => {
  const failure = connectFailure(error)
  return Object.assign(new Error(failure.message, { cause: error }), { failure })
}

// How the page follows the other machines its own runner links to (runners/follow.ts): how each
// is reached, whether following starts on (the Experimental `machines` switch, as this device
// keeps it), and what the desktop app knows of its credentials.
export type MachinesOptions = {
  readonly transport: (machine: string, url: string) => Transport
  readonly follow: () => Promise<boolean>
  readonly access?: Parameters<typeof followMachines>[0]["access"]
  readonly signIn?: (machine: string) => Promise<boolean>
  // Where the page dials by tickets: told of each refusal, as a machine that signed it out.
  readonly refused?: Parameters<typeof followMachines>[0]["refused"]
  // This browser's device id on its own runner, where this frontend is a page signed in there.
  readonly thisDevice?: () => string | undefined
  // Signs this browser itself out, as the page does (`Page.signOut`), where this frontend is one.
  readonly signOutHere?: () => Promise<void>
  // How long the start waits for the machines followed to answer (1 s).
  readonly waitMs?: number
  // Told each version the own runner says it runs, where this frontend is a server's page: the
  // page loads again once its server runs another, for that version's page.
  readonly servedVersion?: (version: string) => void
}

// What another machine's runner said as it was reached: its listing and its own settings, which
// its slice starts from as the own runner's does from its own.
type Loaded = {
  readonly listing: RunnerListing
  readonly options: Partial<RunnerBackendOptions>
}

// A runner's own settings and agents, as its backend starts from them.
const runnerSettings = async (runner: Runner): Promise<Partial<RunnerBackendOptions>> => {
  const [settings, agents, forges] = await Promise.all([
    runner.settings.get(),
    runner.agents.list(),
    // A runner from before forges has none, and the person is offered none. Cached: the
    // start waits on no forge's tool; Preferences looks again as it opens.
    runner.forges.list({ cached: true }).catch(() => undefined),
  ])
  const {
    transcripts,
    transcriptsAvailable,
    welcomed,
    inboxOrder,
    inboxSnoozed,
    inboxHistory,
    hibernateAfterMinutes,
    agentMode,
    shippingGate,
    worktrees,
    nova,
    novaFetch,
    tourHelp,
    computerUse,
    murmur,
    keepMain,
    shell,
    shells,
  } = settings
  return {
    transcripts,
    transcriptsAvailable,
    agents,
    ...(forges !== undefined && { forges }),
    welcomed,
    inboxOrder,
    inboxSnoozed,
    inboxHistory,
    hibernateAfterMinutes,
    agentMode,
    shippingGate,
    worktrees,
    // Only from a runner that reports the switch (revision 16 on).
    ...(nova !== undefined && { nova }),
    ...(novaFetch !== undefined && { novaFetch }),
    // Only from a runner that reports the switch (revision 33 on).
    ...(tourHelp !== undefined && { tourHelp }),
    // Only from a runner that reports the switch (revision 20 on).
    ...(murmur !== undefined && { murmur }),
    // Only from a runner that reports the local switch (revision 58 on).
    ...(computerUse !== undefined && { computerUse }),
    // Only from a runner that reports the switch (revision 24 on).
    ...(keepMain !== undefined && { keepMain }),
    // Only from a runner that reports the shell and those it offers (revision 44 on).
    ...(shell !== undefined && shells !== undefined && { shell, shells }),
  }
}

// Connects to the desktop app's own runner, or in a browser to the one the build
// names, and loads the workspace before the app renders. The counter run passes the
// transport to its scripted runner. The entry hands over the page's theme, which the
// terminals draw in.
export const connectRunnerBackend = async (
  signal: AbortSignal,
  progress: (stage: "loading") => void,
  {
    transport,
    connect,
    theme,
    machines,
    updates,
    oneComputer,
    phone,
  }: {
    readonly transport?: () => Transport
    // The own runner, connected by the caller, as a page signed in as a device connects it.
    readonly connect?: (signal: AbortSignal) => Promise<Runner>
    readonly theme: ThemeSource
    // Where the page can follow other machines, as the desktop app can.
    readonly machines?: MachinesOptions | undefined
    // The app's updates where the page isn't the desktop app's, as a page a runner serves.
    readonly updates?: Backend["updates"]
    // A page that reaches its one computer only, as over the tunnel: it links no machines.
    readonly oneComputer?: boolean
    // The phone this page runs on, over the tunnel: its name and sign-out, for Preferences.
    readonly phone?: Omit<NonNullable<Backend["thisPhone"]>, "computer">
  },
): Promise<BackendConnection> => {
  const app = desktopApp()
  const input = app?.computerActing ? computerInput(app) : undefined
  // Before anything makes the page's pool (the backend's views do, below).
  sizePoolTo(app)
  let runner: Runner
  try {
    if (connect) runner = await connect(signal)
    else if (transport) runner = await connectRunner(transport(), { signal })
    else throw new WireError<RunnerErrorCode>("CLOSED", "No runner to connect to.")
    if (input) runner = input.access(runner)
  } catch (error) {
    throw unavailable(error)
  }
  progress("loading")
  let following: Following<Loaded> | undefined
  // The start failed: no follower starts after it, and one started stops.
  let failed = false
  try {
    // Other machines are reached meanwhile; the start waits for them a moment at most, so a
    // reachable machine's projects are in the first render (architecture/multi-runner-frontend.md,
    // "Boot"). Only where the own runner links machines and the switch is on as the app starts:
    // with it off, the backend is the own runner's alone, as before machines, and turning it on
    // follows them from the next start.
    const follows =
      machines && runner.supports("machines.watch")
        ? machines.follow().catch(() => false)
        : Promise.resolve(false)
    const followed = follows.then(async (on) => {
      if (!on || !machines || failed) return
      following = followMachines<Loaded>({
        own: runner,
        transport: machines.transport,
        ...(input && {
          connect: async (wire, options) => input.access(await connectRunner(wire, options)),
        }),
        load: async (each) => ({
          listing: await loadListing(each, newId, Date.now, undefined, false),
          options: await runnerSettings(each),
        }),
        ...(machines.access && { access: machines.access }),
        ...(machines.signIn && { signIn: input ? input.only(machines.signIn) : machines.signIn }),
        ...(machines.refused && { refused: machines.refused }),
      })
      following.follow(true)
      await following.settled(machines.waitMs ?? 1_000)
    })
    const [listing, ownSettings] = await Promise.all([
      loadListing(runner, newId, Date.now),
      runnerSettings(runner),
      followed,
    ])
    const appOptions = {
      ...desktopOptions(app),
      ...(input && { input }),
      ...(updates && { updates }),
    }
    reportPoolTo(app)
    // What windows gone for good kept in this device's storage goes, once the app says which
    // windows it still has.
    void app
      ?.windowKeys?.()
      .then((live) => live && forgetClosedWindows(live))
      .catch(() => {})
    // StrictMode creates a backend twice and keeps the first, so the last one created is
    // not necessarily the one running: close waits on them all (an unstarted one is idle).
    const created: RunnerBackend[] = []
    const linkings: Linking[] = []
    const browsersMade: ReturnType<typeof machineBrowsers>[] = []
    // What else stops with the connection, as a server's page following its version.
    const stopsMade: (() => void)[] = []
    const notesMade: SignInNotes[] = []
    const stopDrain = input?.drain(() => [
      runner,
      ...(following?.reached().map((each) => each.runner) ?? []),
    ])
    if (stopDrain) stopsMade.push(stopDrain)
    // Whether following is on, as the app last turned it, for a backend created later.
    let followingOn = false
    return {
      createBackend: () => {
        const ownOptions: RunnerBackendOptions = {
          newId,
          theme,
          ...appOptions,
          ...ownSettings,
          ...(oneComputer && { machineLinks: false }),
          ...(phone && { thisPhone: { ...phone, computer: runner.identity?.name || undefined } }),
        }
        // Another machine's slice: its own settings, none of the app's that are this computer's
        // alone (the folder picker), and the machine's word for what only works here.
        const sliceOf = (reached: Reached<Loaded>, late: boolean): RunnerSlice => {
          const { pickDirectory: _here, ...shared } = appOptions
          return {
            id: reached.id,
            name: reached.word(),
            runner: runnerSlice(reached.runner, reached.loaded.listing, {
              newId,
              theme,
              ...shared,
              ...reached.loaded.options,
              elsewhere: reached.word,
              ...(late && { late }),
            }),
          }
        }
        let next: RunnerBackend
        if (following) {
          const composite = compositeBackend(
            [
              {
                id: runner.identity?.id ?? "here",
                name: "this computer",
                runner: runnerSlice(runner, listing, ownOptions),
              },
              ...following.reached().map((reached) => sliceOf(reached, false)),
            ],
            { growing: true },
          )
          following.attach(composite, (reached) => sliceOf(reached, true))
          // Linking the machines followed to each other, from Preferences > Machines.
          const reachedNow = following.reached
          const linking = machineLinking({
            own: { id: runner.identity?.id ?? "here", runner },
            reached: reachedNow,
            machines: following.machines.list,
          })
          linkings.push(linking)
          // Putting a project, and the installs of its harnesses, on a machine followed.
          const placing = machinePlacing({
            composite,
            reached: reachedNow,
            machines: following.machines.list,
          })
          // The browsers signed in through each machine, its door and sign-in links, over this
          // app's connection there.
          const ownId = runner.identity?.id ?? "here"
          const listed = following.machines.list
          const machinesFollowed = (): readonly string[] => [
            ownId,
            ...listed
              .getSnapshot()
              .map((machine) => machine.id)
              .filter((id) => id !== ownId),
          ]
          const browsers = machineBrowsers({
            machines: machinesFollowed,
            callsOf: (machine) => {
              const there =
                machine === ownId
                  ? runner
                  : reachedNow().find((reached) => reached.id === machine)?.runner
              return there && runnerCalls(there)
            },
            ...(machines?.thisDevice && {
              thisOne: () => {
                const device = machines.thisDevice?.()
                return device === undefined ? undefined : { machine: ownId, device }
              },
            }),
            ...(machines?.signOutHere && { signOutHere: machines.signOutHere }),
            // A frontend that is no browser of its own is the desktop app, on this computer.
            ...(!machines?.thisDevice && { ownWord: "this computer" }),
          })
          browsersMade.push(browsers)
          const ownServer = composite.backend.serverUpdates
          if (ownServer && machines?.servedVersion)
            stopsMade.push(followServedVersion(ownServer.here, machines.servedVersion))
          // The Inbox's note of each browser signed in through a machine followed, while
          // following is on.
          const notes = signInNotes({
            machines: machinesFollowed,
            runnerOf: (machine) =>
              machine === ownId
                ? runner
                : reachedNow().find((reached) => reached.id === machine)?.runner,
            wordOf: (machine) =>
              listed.getSnapshot().find((each) => each.id === machine)?.word ??
              (machine === ownId ? ownWord(runner.identity?.name ?? "") : "another machine"),
            ...(machines?.thisDevice && {
              self: () => {
                const device = machines.thisDevice?.()
                return device === undefined ? undefined : { machine: ownId, device }
              },
            }),
            browsers: browsers.list,
          })
          notesMade.push(notes)
          const follow = following.machines.follow
          notes.follow(followingOn)
          const { inbox, machineLinks } = composite.backend
          // This computer's door opens or shuts with its listener: read again at once, not on
          // the next round.
          const listener = machineLinks?.listener
          next = {
            ...composite,
            backend: {
              ...composite.backend,
              ...(inbox && { inbox: withSignInNotes(inbox, notes) }),
              // Update now on a linked server asks that machine itself. A server's page loads
              // again once its server runs another version.
              ...(composite.backend.serverUpdates && {
                serverUpdates: withLinkedRunners(
                  composite.backend.serverUpdates,
                  (id) => reachedNow().find((reached) => reached.id === id)?.runner,
                ),
              }),
              ...(machineLinks &&
                listener && {
                  machineLinks: {
                    ...machineLinks,
                    listener: {
                      ...listener,
                      set: async (settings) => {
                        try {
                          return await listener.set(settings)
                        } finally {
                          void browsers.readAgain()
                        }
                      },
                    },
                  },
                }),
              machines: {
                ...following.machines,
                ...(follow && {
                  follow: (on: boolean) => {
                    followingOn = on
                    for (const each of notesMade) each.follow(on)
                    follow(on)
                  },
                }),
                linking,
                placing,
                browsers,
              },
            },
          }
        } else next = runnerBackend(runner, listing, ownOptions)
        created.push(next)
        return input ? input.protect(next.backend) : next.backend
      },
      // A link refused for good once connected, as when this device's credential is revoked.
      ended: (listener) => watchEnd(runner, listener),
      // The app closes the connection before its workspace stops, and stopping sends
      // the last saves: let that happen, and let them land, before disconnecting.
      close: () => {
        for (const linking of linkings) linking.stop()
        for (const browsers of browsersMade) browsers.close()
        for (const stop of stopsMade) stop()
        for (const notes of notesMade) notes.close()
        following?.close()
        setTimeout(() => {
          const idle = Promise.all(created.map((backend) => backend.idle()))
          void Promise.race([idle, pause(closeGraceMs)]).finally(() => runner.close())
        }, 0)
      },
    }
  } catch (error) {
    failed = true
    following?.close()
    void runner.close()
    throw unavailable(error)
  }
}
