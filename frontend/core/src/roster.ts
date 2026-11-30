import { isShellProcess } from "./terminals/process"
import { sameTitleSource } from "./terminals/title-source"
import type {
  CompanionWindowMeta,
  TerminalMetadata,
  TerminalRoster,
  TerminalStatus,
  Tile,
} from "./types"

export const createRoster = (
  terminals: TerminalMetadata[],
  windows: readonly CompanionWindowMeta[] = [],
): TerminalRoster => ({ terminals, windows, order: [] })

export const hasTerminal = (roster: TerminalRoster, terminalId: string): boolean =>
  roster.terminals.some((terminal) => terminal.id === terminalId)

// A window undocked from a terminal's bar, rather than a terminal.
export const isWindow = (tile: Tile): tile is CompanionWindowMeta => tile.itemId !== undefined

export const hasWindow = (roster: TerminalRoster, windowId: string): boolean =>
  roster.windows.some((window) => window.id === windowId)

// Whether the session lays out a terminal or window by this id.
export const hasTile = (roster: TerminalRoster, id: string): boolean =>
  hasTerminal(roster, id) || hasWindow(roster, id)

// One answer per roster, so readers that compare by identity see a change only when the
// roster changed. A roster is never changed in place.
export const remembered = <T>(derive: (roster: TerminalRoster) => T) => {
  const answers = new WeakMap<TerminalRoster, T>()
  return (roster: TerminalRoster): T => {
    const known = answers.get(roster)
    if (known !== undefined) return known
    const answer = derive(roster)
    answers.set(roster, answer)
    return answer
  }
}

// Every terminal and window, terminals first, as views lay them out.
export const tilesOf: (roster: TerminalRoster) => readonly Tile[] = remembered((roster) => [
  ...roster.terminals,
  ...roster.windows,
])

// Terminals and windows in sidebar order; those missing from the saved order follow,
// terminals in creation order, then windows.
export const orderedTiles: (roster: TerminalRoster) => readonly Tile[] = remembered((roster) => {
  const all = tilesOf(roster)
  const byId = new Map(all.map((tile) => [tile.id, tile]))
  const ordered = roster.order.flatMap((id) => {
    const tile = byId.get(id)
    return tile ? [tile] : []
  })
  const orderedIds = new Set(ordered.map((tile) => tile.id))
  return [...ordered, ...all.filter((tile) => !orderedIds.has(tile.id))]
})

// The roster's tiles by id: what one tab or window reads of its own tile.
const tilesById = remembered(
  (roster): ReadonlyMap<string, Tile> => new Map(tilesOf(roster).map((tile) => [tile.id, tile])),
)

// The tile with this id, terminal or window; undefined once it has closed.
export const tileOf = (roster: TerminalRoster, id: string): Tile | undefined =>
  tilesById(roster).get(id)

// The ids of the tiles in sidebar order: what changes only as tiles open, close or move.
export const orderedIds: (roster: TerminalRoster) => readonly string[] = remembered((roster) =>
  orderedTiles(roster).map((tile) => tile.id),
)

export const addTerminal = (
  roster: TerminalRoster,
  terminal: TerminalMetadata,
): TerminalRoster => ({
  ...roster,
  terminals: [...roster.terminals, terminal],
})

// Lists a terminal first in the sidebar, as the person's own new ones are, above all the
// rest in the order they had. Every terminal's place is saved, so the ones it went above
// keep their places when the next one comes; a window's only once the person placed it,
// so windows still follow the terminals that come later.
export const listFirst = (roster: TerminalRoster, terminalId: string): TerminalRoster => {
  if (!hasTerminal(roster, terminalId)) return roster
  const placed = new Set(roster.order)
  const rest = orderedTiles(roster)
    .filter((tile) => tile.id !== terminalId && (!isWindow(tile) || placed.has(tile.id)))
    .map((tile) => tile.id)
  return { ...roster, order: [terminalId, ...rest] }
}

// Lists a terminal under the terminal `openerId` in the sidebar, after the terminals that
// one opened before and theirs, so a lead's teammates follow it rather than trailing the
// list. Without such a terminal, it keeps its place at the end. Only as much of the order
// as it needs is saved; what isn't follows it, terminals in creation order, windows last.
export const listUnderOpener = (
  roster: TerminalRoster,
  terminalId: string,
  openerId: string,
): TerminalRoster => {
  const opener = roster.terminals.find((each) => each.id === openerId)
  if (!opener || openerId === terminalId || !hasTerminal(roster, terminalId)) return roster
  const ids = orderedTiles(roster)
    .map((tile) => tile.id)
    .filter((id) => id !== terminalId)
  const byId = new Map(roster.terminals.map((each) => [each.id, each]))
  // The ones it opened or leads, and theirs in turn, as they follow it.
  const family = new Set([opener.id])
  const inFamily = (each: TerminalMetadata | undefined) =>
    (!!each?.openedBy && family.has(each.openedBy)) || (!!each?.ledBy && family.has(each.ledBy))
  let at = ids.indexOf(opener.id) + 1
  for (; at < ids.length; at += 1) {
    const next = byId.get(ids[at]!)
    if (!inFamily(next)) break
    family.add(next!.id)
  }
  const saved = new Set(roster.order.filter((id) => id !== terminalId && hasTile(roster, id)))
  const end = Math.max(at, saved.size)
  return { ...roster, order: [...ids.slice(0, at), terminalId, ...ids.slice(at, end)] }
}

type TerminalFacts = Pick<
  TerminalMetadata,
  | "name"
  | "directory"
  | "handle"
  | "handleGivenAt"
  | "titleSource"
  | "ledBy"
  | "openedBy"
  | "agentRan"
  | "restorable"
  | "busy"
  | "nova"
  | "machine"
>

// What the backend says of a terminal now: its name or directory, its handle, and who
// its name is from, its lead (null once it has none), who opened it and whether an agent
// has run there, whether closing it can be undone and a program runs in its shell, and the
// machine it runs on.
export const updateTerminal = (
  roster: TerminalRoster,
  terminalId: string,
  change: Partial<TerminalFacts>,
): TerminalRoster => {
  const current = roster.terminals.find((terminal) => terminal.id === terminalId)
  if (!current) return roster
  const { name, directory, handle, handleGivenAt, titleSource, ledBy, openedBy } = change
  const { agentRan, restorable, busy, nova, machine } = change
  const facts: Partial<TerminalFacts> = {
    ...(name !== undefined && name !== current.name && { name }),
    ...(directory !== undefined && directory !== current.directory && { directory }),
    ...(handle !== undefined && handle !== current.handle && { handle }),
    ...(handleGivenAt !== undefined &&
      handleGivenAt !== (current.handleGivenAt ?? 0) && { handleGivenAt }),
    ...(titleSource !== undefined &&
      !sameTitleSource(titleSource, current.titleSource) && { titleSource }),
    ...(ledBy !== undefined && ledBy !== (current.ledBy ?? null) && { ledBy }),
    ...(openedBy !== undefined && openedBy !== (current.openedBy ?? null) && { openedBy }),
    ...(agentRan !== undefined && agentRan !== (current.agentRan ?? false) && { agentRan }),
    ...(restorable !== undefined && restorable !== (current.restorable ?? false) && { restorable }),
    ...(busy !== undefined && busy !== (current.busy ?? false) && { busy }),
    ...(nova !== undefined && nova !== (current.nova ?? false) && { nova }),
    ...(machine !== undefined && machine !== current.machine && { machine }),
  }
  if (!Object.keys(facts).length) return roster
  return {
    ...roster,
    terminals: roster.terminals.map((terminal) =>
      terminal === current ? { ...terminal, ...facts } : terminal,
    ),
  }
}

// The person names a terminal or window: the name is theirs.
export const renameTerminal = (
  roster: TerminalRoster,
  terminalId: string,
  name: string,
): TerminalRoster => {
  if (hasWindow(roster, terminalId))
    return {
      ...roster,
      windows: roster.windows.map((window) =>
        window.id === terminalId ? { ...window, name, titleSource: { kind: "person" } } : window,
      ),
    }
  return hasTerminal(roster, terminalId)
    ? {
        ...roster,
        terminals: roster.terminals.map((terminal) =>
          terminal.id === terminalId
            ? { ...terminal, name, titleSource: { kind: "person" } }
            : terminal,
        ),
      }
    : roster
}

export const removeTerminal = (roster: TerminalRoster, terminalId: string): TerminalRoster =>
  hasTerminal(roster, terminalId)
    ? {
        ...roster,
        terminals: roster.terminals.filter((terminal) => terminal.id !== terminalId),
        order: roster.order.filter((id) => id !== terminalId),
      }
    : roster

export const addWindow = (roster: TerminalRoster, window: CompanionWindowMeta): TerminalRoster => ({
  ...roster,
  windows: [...roster.windows, window],
})

// What the backend says of a window now: its name, and whose it is.
export const updateWindow = (
  roster: TerminalRoster,
  window: CompanionWindowMeta,
): TerminalRoster => {
  const current = roster.windows.find((each) => each.id === window.id)
  if (
    !current ||
    (current.itemId === window.itemId &&
      current.home === window.home &&
      current.name === window.name &&
      current.titleSource.kind === window.titleSource.kind)
  )
    return roster
  return { ...roster, windows: roster.windows.map((each) => (each === current ? window : each)) }
}

export const removeWindow = (roster: TerminalRoster, windowId: string): TerminalRoster =>
  hasWindow(roster, windowId)
    ? {
        ...roster,
        windows: roster.windows.filter((window) => window.id !== windowId),
        order: roster.order.filter((id) => id !== windowId),
      }
    : roster

// The order `ids` make with `id` moved to sit just before `before`, or last when there is no
// such tile: where a window dropped between two tiles in Grid goes in the sidebar. Dropped
// before itself, it stays.
export const orderBefore = (
  ids: readonly string[],
  id: string,
  before: string | null,
): string[] => {
  if (before === id) return [...ids]
  const rest = ids.filter((each) => each !== id)
  const at = before === null ? -1 : rest.indexOf(before)
  return at < 0 ? [...rest, id] : [...rest.slice(0, at), id, ...rest.slice(at)]
}

// A tab order after a drag, with each folded lead's hidden tabs moved back right after it, in
// their own order. They hold places in the list the person can't see, so a drag past a folded
// lead would otherwise leave its team behind, or land a tab inside it, and its unfold would
// show the team split.
export const keepFoldsTogether = (
  order: readonly string[],
  folds: readonly { readonly lead: string; readonly hidden: readonly string[] }[],
): string[] => {
  let next = [...order]
  for (const { lead, hidden } of folds) {
    const moving = next.filter((id) => hidden.includes(id))
    if (!moving.length || !next.includes(lead)) continue
    next = next.filter((id) => !hidden.includes(id))
    next.splice(next.indexOf(lead) + 1, 0, ...moving)
  }
  return next
}

// Keeps known ids once each, in the requested order.
export const reorderTerminals = (roster: TerminalRoster, requested: string[]): TerminalRoster => {
  const seen = new Set<string>()
  const order = requested.filter(
    (id) => hasTile(roster, id) && !seen.has(id) && (seen.add(id), true),
  )
  return order.length === roster.order.length &&
    order.every((id, index) => roster.order[index] === id)
    ? roster
    : { ...roster, order }
}

const sameStatus = (terminal: TerminalMetadata, status: TerminalStatus): boolean => {
  if (status.state === "exited")
    return (
      terminal.state === "exited" &&
      terminal.exitCode === status.exitCode &&
      terminal.signal === status.signal &&
      terminal.cause === status.cause
    )
  if (status.state === "failed")
    return terminal.state === "failed" && terminal.message === status.message
  if (status.state === "running")
    return (
      terminal.state === "running" &&
      JSON.stringify(terminal.agent) === JSON.stringify(status.agent) &&
      terminal.expecting === status.expecting
    )
  if (status.state === "sleeping")
    return (
      terminal.state === "sleeping" &&
      terminal.agent === status.agent &&
      terminal.reported === status.reported &&
      terminal.endedAt === status.endedAt
    )
  return terminal.state === status.state
}

// Only the fields a status defines, so nothing else the caller put on it is copied.
const statusFields = (status: TerminalStatus): TerminalStatus => {
  if (status.state === "exited")
    return {
      state: status.state,
      exitCode: status.exitCode,
      signal: status.signal,
      ...(status.cause && { cause: status.cause }),
    }
  if (status.state === "failed") return { state: status.state, message: status.message }
  if (status.state === "running")
    return {
      state: status.state,
      ...(status.agent ? { agent: status.agent } : {}),
      ...(status.expecting ? { expecting: status.expecting } : {}),
    }
  if (status.state === "sleeping")
    return {
      state: status.state,
      agent: status.agent,
      ...(status.reported ? { reported: status.reported } : {}),
      ...(status.endedAt !== undefined ? { endedAt: status.endedAt } : {}),
    }
  return { state: status.state }
}

// A restore exists only while the terminal has no live shell. A program that loses its
// shell while running, as when the runner is lost or the shell is killed, becomes it; a
// live shell, at its prompt or running a program, ends it. Other changes, as an ended
// shell starting afresh, keep it.
const restoredAfter = (terminal: TerminalMetadata, status: TerminalStatus): string | undefined => {
  if (status.state === "idle" || status.state === "running") return undefined
  const lost = status.state === "starting" || status.state === "exited" || status.state === "failed"
  if (lost && terminal.state === "running" && !isShellProcess(terminal.process))
    return terminal.process || undefined
  // A sleeper that wakes resumes its agent, which the terminal then names until it draws.
  if (lost && terminal.state === "sleeping") return terminal.agent
  return terminal.restoredProcess
}

// Rebuilds the terminal from its identity so no exit code or message outlives its status.
const withStatus = (terminal: TerminalMetadata, status: TerminalStatus): TerminalMetadata => {
  const restoredProcess = restoredAfter(terminal, status)
  return {
    id: terminal.id,
    name: terminal.name,
    directory: terminal.directory,
    command: terminal.command,
    process: terminal.process,
    ...(terminal.argv ? { argv: terminal.argv } : {}),
    ...(restoredProcess ? { restoredProcess } : {}),
    // Who it is and who named it outlive any status.
    ...(terminal.handle !== undefined ? { handle: terminal.handle } : {}),
    ...(terminal.handleGivenAt ? { handleGivenAt: terminal.handleGivenAt } : {}),
    ...(terminal.ledBy ? { ledBy: terminal.ledBy } : {}),
    ...(terminal.openedBy ? { openedBy: terminal.openedBy } : {}),
    ...(terminal.agentRan ? { agentRan: terminal.agentRan } : {}),
    ...(terminal.restorable ? { restorable: true } : {}),
    ...(terminal.busy ? { busy: true } : {}),
    ...(terminal.nova ? { nova: true } : {}),
    ...(terminal.titleSource ? { titleSource: terminal.titleSource } : {}),
    // Where it runs outlives any status too: a lost shell starts again there.
    ...(terminal.machine !== undefined ? { machine: terminal.machine } : {}),
    ...statusFields(status),
  }
}

export const setTerminalStatus = (
  roster: TerminalRoster,
  terminalId: string,
  status: TerminalStatus,
): TerminalRoster => {
  const current = roster.terminals.find((terminal) => terminal.id === terminalId)
  if (!current || sameStatus(current, status)) return roster
  return {
    ...roster,
    terminals: roster.terminals.map((terminal) =>
      terminal === current ? withStatus(terminal, status) : terminal,
    ),
  }
}

// Whether two command lines read the same; absent is none.
export const sameArgv = (
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean =>
  a === b ||
  (a !== undefined && b !== undefined && a.length === b.length && a.every((x, i) => x === b[i]))

// The program now in the foreground, with its command line where the platform tells it.
export const setTerminalProcess = (
  roster: TerminalRoster,
  terminalId: string,
  process: string,
  argv?: readonly string[],
): TerminalRoster => {
  const current = roster.terminals.find((terminal) => terminal.id === terminalId)
  if (!current || (current.process === process && sameArgv(current.argv, argv))) return roster
  return {
    ...roster,
    terminals: roster.terminals.map((terminal) => {
      if (terminal !== current) return terminal
      const { argv: _before, ...rest } = terminal
      return { ...rest, process, ...(argv ? { argv } : {}) } as TerminalMetadata
    }),
  }
}
