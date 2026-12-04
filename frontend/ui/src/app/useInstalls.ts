import { harnesses, type AgentName } from "@novadeck/core/harnesses"
import type { Backend } from "@novadeck/core/port"
import { createStore } from "@novadeck/core/store"
import type { Workspace } from "@novadeck/core/types"
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"

import { agentLabels } from "../preferences/agent-switches"
import {
  connectInstalled,
  installKey,
  installProject,
  showProject,
  readInstalls,
  startInstalled,
  writeInstalls,
  stepInstall,
  type InstallTerminal,
  type PendingInstall,
} from "../preferences/installs"
import { useWorkspaceServices, useWorkspaceState } from "./controller/context"

// What each of the terminals asked for looks like in the workspace, by id; absent for one
// closed, or in no session.
export const terminalsOf = (
  workspace: Workspace,
  ids: readonly string[],
): ReadonlyMap<string, InstallTerminal> => {
  const found = new Map<string, InstallTerminal>()
  if (ids.length === 0) return found
  for (const project of workspace.projects)
    for (const session of project.history)
      for (const terminal of session.state.roster.terminals)
        if (ids.includes(terminal.id))
          found.set(terminal.id, { busy: terminal.busy === true, directory: terminal.directory })
  return found
}

export const sameTerminals = (
  a: ReadonlyMap<string, InstallTerminal>,
  b: ReadonlyMap<string, InstallTerminal>,
): boolean =>
  a.size === b.size &&
  [...a].every(([id, terminal]) => {
    const other = b.get(id)
    return other?.busy === terminal.busy && other.directory === terminal.directory
  })

/**
 * Installs an agent that isn't here: opens a terminal running its installer, and once that
 * ends, connects the agent where it is installed now, and starts it in a terminal of its own,
 * for the person to sign in. An installer that failed leaves its terminal as it is, for the
 * person to read, and nothing else changes; a connection that failed shows on the agent's
 * switch, as any does.
 *
 * The agent starts in a new terminal, not the installer's: that shell began before the
 * install and the connection, so it has neither the agent's folder on its PATH nor Novadeck's
 * shim for it (both are fixed as a shell starts), and an agent started there would run
 * without the status line, or Codex's reports, Novadeck follows it by.
 */
export const useInstalls = (
  agents: Backend["agents"],
): {
  // `quiet`: once installed and connected, don't start the agent for the person to sign in.
  // `on`: install it on another machine followed (machines.ts, "Putting things on a machine"),
  // in a terminal of a project there: the one on screen where it is that machine's, else the
  // first there. Where it has none, nothing opens, and its failure says so.
  readonly install: (
    agent: AgentName,
    command: string,
    options?: {
      readonly quiet?: boolean
      readonly on?: { readonly id: string; readonly word: string }
    },
  ) => void
  // The agents whose installer runs now on this computer, until each one's end has been dealt
  // with; `installingOn`, the same on another machine.
  readonly installing: ReadonlySet<AgentName>
  readonly installingOn: (machine: string) => ReadonlySet<AgentName>
  // Why the last install of an agent on this computer didn't end with it installed and
  // connected, in words, until it is installed again.
  readonly failures: ReadonlyMap<AgentName, string>
  // The same of the installs on another machine.
  readonly failuresOn: (machine: string) => ReadonlyMap<AgentName, string>
} => {
  const { commands, backend, workspace } = useWorkspaceServices()
  const placing = backend.machines?.placing
  // The harnesses of the machine an install is on: this computer's, or one followed.
  const agentsOf = useCallback(
    (machine: string | undefined): Backend["agents"] =>
      machine === undefined ? agents : placing?.agents(machine),
    [agents, placing],
  )
  // The installs under way: a store of their own, which an effect may change as it follows them.
  // Kept in session storage, so a reload while one runs follows it again: one whose terminal
  // is gone then ends as any does, unfinished.
  const [installs] = useState(() => {
    const store = createStore(readInstalls())
    store.subscribe(() => writeInstalls(store.getSnapshot()))
    return store
  })
  const pending = useSyncExternalStore(installs.subscribe, installs.getSnapshot)
  const ids = pending.map((install) => install.terminalId)
  const terminals = useWorkspaceState((state) => terminalsOf(state, ids), sameTerminals)
  // Installs whose end is being dealt with, so a later render does not deal with one twice.
  const ending = useRef(new Set<string>())
  // The agents of those, which still read as installing until they are connected: their
  // installer is done, but the look that finds them may take a while.
  // By their key (installKey).
  const [connecting] = useState(() => createStore<ReadonlySet<string>>(new Set()))
  const settling = useSyncExternalStore(connecting.subscribe, connecting.getSnapshot)
  // What the installs that ended without a ready agent said of it.
  // By their key (installKey).
  const [failed] = useState(() => createStore<ReadonlyMap<string, string>>(new Map()))
  const failedNow = useSyncExternalStore(failed.subscribe, failed.getSnapshot)
  const fail = useCallback(
    (key: string, why: string | undefined) =>
      failed.update((now) => {
        const next = new Map(now)
        if (why === undefined) next.delete(key)
        else next.set(key, why)
        return next
      }),
    [failed],
  )

  // Opens a terminal running `command` on the machine `on` (this computer where absent), in a
  // project there, which comes on screen first: a terminal runs on its project's machine. Hands
  // the terminal's id to `opened`, or to `refused` why none opened. Where the backend follows no
  // machine, in the project on screen, at once, as ever.
  const openOn = useCallback(
    (
      on: { readonly id: string; readonly word: string } | undefined,
      options: { readonly title?: string; readonly command: string },
      opened: (terminalId: string) => void,
      refused: (why: string) => void,
    ): void => {
      if (!placing) {
        opened(commands.add(options))
        return
      }
      const project = installProject(workspace.getSnapshot(), on?.id, placing.projectOf)
      const where = on?.word ?? "this computer"
      if (!project) {
        refused(`Open a folder on ${where} first: its installer runs in a project there.`)
        return
      }
      void showProject(workspace, project, commands.switchProject).then((shown) => {
        if (!shown) {
          refused(`Novadeck couldn't show a project on ${where} to install in.`)
          return
        }
        opened(commands.add({ ...options, ...(on && { machine: on.id }) }))
      })
    },
    [commands, workspace, placing],
  )

  const start = useCallback(
    (
      agent: AgentName,
      command: string,
      options?: {
        readonly quiet?: boolean
        readonly on?: { readonly id: string; readonly word: string }
      },
    ) => {
      const on = options?.on
      const key = installKey(agent, on?.id)
      openOn(
        on,
        { title: `Install ${agentLabels[agent]}`, command },
        (terminalId) => {
          fail(key, undefined)
          installs.update((current) => [
            ...current,
            {
              agent,
              terminalId,
              ran: false,
              ...(options?.quiet && { quiet: true as const }),
              ...(on && { machine: on.id, word: on.word }),
            },
          ])
        },
        (why) => fail(key, why),
      )
    },
    [installs, fail, openOn],
  )

  useEffect(() => {
    if (pending.length === 0) return
    const next: PendingInstall[] = []
    let changed = false
    for (const install of pending) {
      // One on a machine not reached yet, as after a reload before it joins, waits for it: its
      // terminal isn't in the workspace until then.
      if (install.machine !== undefined && !agentsOf(install.machine)) {
        next.push(install)
        continue
      }
      const terminal = terminals.get(install.terminalId)
      const result = stepInstall(install, terminal)
      if (result.step === "running") {
        next.push(result.install)
        changed ||= result.install !== install
        continue
      }
      changed = true
      const there = agentsOf(install.machine)
      if (result.step === "gone" || !terminal || !there || ending.current.has(install.terminalId))
        continue
      const key = installKey(install.agent, install.machine)
      ending.current.add(install.terminalId)
      connecting.update((keysNow) => new Set(keysNow).add(key))
      void connectInstalled(there, install.agent)
        .then((outcome) => {
          if (outcome === "missing")
            fail(
              key,
              `The installer ended, but ${agentLabels[install.agent]} isn't on ${install.word ?? "this computer"}. Its terminal shows why.`,
            )
          if (outcome !== "ready" || install.quiet) return
          // Where the installer's terminal closed meanwhile, the agent starts in a project on
          // its machine instead.
          const on =
            install.machine === undefined
              ? undefined
              : { id: install.machine, word: install.word ?? "another machine" }
          const elsewhere = {
            openRequested: commands.openRequested,
            add: (given?: { readonly command?: string }) =>
              openOn(
                on,
                { command: given?.command ?? install.agent },
                () => {},
                () => {},
              ),
          }
          startInstalled(elsewhere, install, terminal.directory)
        })
        .finally(() => {
          ending.current.delete(install.terminalId)
          connecting.update((keysNow) => {
            const left = new Set(keysNow)
            left.delete(key)
            return left
          })
        })
    }
    if (changed) installs.update(() => next)
  }, [pending, terminals, agentsOf, commands, installs, connecting, fail, openOn])

  // The keys of the installs under way, and the agents of those on one machine.
  const keys = useMemo(
    () =>
      new Set([
        ...pending.map((install) => installKey(install.agent, install.machine)),
        ...settling,
      ]),
    [pending, settling],
  )
  const installingOn = useCallback(
    (machine: string): ReadonlySet<AgentName> =>
      new Set(
        harnesses.map(({ id }) => id).filter((agent) => keys.has(installKey(agent, machine))),
      ),
    [keys],
  )
  const installing = useMemo(
    () => new Set(harnesses.map(({ id }) => id).filter((agent) => keys.has(agent))),
    [keys],
  )
  const failures = useMemo(
    () => new Map([...failedNow].filter(([key]) => !key.includes("@")) as [AgentName, string][]),
    [failedNow],
  )
  const failuresOn = useCallback(
    (machine: string): ReadonlyMap<AgentName, string> =>
      new Map(
        harnesses.flatMap(({ id }) => {
          const why = failedNow.get(installKey(id, machine))
          return why === undefined ? [] : [[id, why] as const]
        }),
      ),
    [failedNow],
  )
  return useMemo(
    () => ({ install: start, installing, installingOn, failures, failuresOn }),
    [start, installing, installingOn, failures, failuresOn],
  )
}
