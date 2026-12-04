import { itemIdOf, type Item } from "./items"
import { messagesKey } from "./items/companion-bar"
import { orderedTiles } from "./roster"
import { activeSession, createTerminalState, workspaceReducer, type WorkspaceAction } from "./state"
import { context, describe, expect, it } from "./test"
import { itemFixture, terminalFixture, workspaceFixture } from "./testing"
import type { CompanionWindowMeta, Workspace, WorkspaceProject, WorkspaceState } from "./types"

const target = { projectId: "project", workspaceSessionId: "initial" }
const hero = itemFixture("hero", "01", { kind: "image", name: "hero.png", path: "/p/hero.png" })
const notes = itemFixture("notes", "01")
const windowFor = (item: Item, id = "w1"): CompanionWindowMeta => ({
  id,
  home: "undocked",
  itemId: item.id,
  name: item.name,
  titleSource: { kind: "default" },
})

const apply = (workspace: Workspace, ...actions: WorkspaceAction[]): Workspace =>
  actions.reduce(workspaceReducer, workspace)
const stateOf = (workspace: Workspace): WorkspaceState => activeSession(workspace)!.state
const shown = (...items: Item[]): Workspace =>
  apply(
    workspaceFixture(),
    ...items.map((item) => ({ type: "item/upsert", target, item }) as const),
  )
const run = (from: Workspace, ...actions: WorkspaceAction[]): WorkspaceState =>
  stateOf(apply(from, ...actions))

describe("items in the workspace", () => {
  context("when the backend reports something new", () => {
    it("joins its terminal's bar, last, as new", () => {
      const state = stateOf(shown(notes, hero))
      expect(state.items).toEqual([notes, hero])
      expect(state.bars["01"]).toEqual({
        order: [notes.id, hero.id],
        hidden: [],
        stack: [],
        open: false,
      })
      expect(state.fresh).toEqual({ [notes.id]: true, [hero.id]: true })
    })

    it("opens when the person asked for it, and isn't new", () => {
      const state = stateOf(shown({ ...hero, openAsked: true }))
      expect(state.bars["01"]).toMatchObject({ stack: [hero.id], open: true })
      expect(state.fresh).toEqual({})
    })

    it("opens on top of what the person has open, which waits behind it", () => {
      const reading = apply(shown(notes), {
        type: "bar/open",
        target,
        terminalId: "01",
        key: notes.id,
      })
      const state = run(reading, {
        type: "item/upsert",
        target,
        item: { ...hero, openAsked: true },
      })
      expect(state.bars["01"]).toMatchObject({ stack: [notes.id, hero.id], open: true })
    })

    it("takes what the person uncovers as seen, though it was rewritten behind", () => {
      const reading = apply(
        shown(notes, hero),
        { type: "bar/open", target, terminalId: "01", key: notes.id },
        { type: "bar/open", target, terminalId: "01", key: hero.id },
        { type: "item/upsert", target, item: { ...notes, version: notes.version + 1 } },
      )
      expect(stateOf(reading).fresh).toEqual({ [notes.id]: true })
      const state = run(reading, { type: "bar/minimize", target, terminalId: "01", key: hero.id })
      expect(state.bars["01"]).toMatchObject({ stack: [notes.id], open: true })
      expect(state.fresh).toEqual({})
    })

    it("never opens something an agent showed that may hold secrets", () => {
      const state = stateOf(shown({ ...notes, openAsked: true, secret: true, by: "agent" }))
      expect(state.bars["01"]).toMatchObject({ stack: [], open: false })
      expect(state.fresh).toEqual({ [notes.id]: true })
    })

    it("opens something the person attached though it may hold secrets, for its pane to gate", () => {
      const state = stateOf(shown({ ...notes, openAsked: true, secret: true, by: "person" }))
      expect(state.bars["01"]).toMatchObject({ stack: [notes.id], open: true })
      expect(state.fresh).toEqual({})
    })
  })

  context("when an agent asks to open something on a terminal that isn't selected", () => {
    const asked = { ...hero, holder: { terminalId: "02" }, openAsked: true } satisfies Item
    const askedAlso = itemFixture("other", "02", { openAsked: true })
    // In Focus, as on the Canvas: what waits stays shut.
    const shownOff = (...items: Item[]): Workspace =>
      items.reduce(
        (next, item) => workspaceReducer(next, { type: "item/upsert", target, item }),
        workspaceFixture({ view: "focus" }),
      )
    const select = (id: string): WorkspaceAction => ({
      type: "terminal/select",
      target,
      terminalId: id,
    })

    it("leaves it new and waiting, the pane shut", () => {
      const state = stateOf(shownOff(asked))
      expect(state.bars["02"]).toMatchObject({ order: [hero.id], stack: [], open: false })
      expect(state.fresh).toEqual({ [hero.id]: true })
      expect(state.waiting).toEqual([hero.id])
    })

    it("opens it when its terminal is selected, and stops waiting", () => {
      const state = run(shownOff(asked), select("02"))
      expect(state.bars["02"]).toMatchObject({ stack: [hero.id], open: true })
      expect(state.fresh).toEqual({})
      expect(state.waiting).toEqual([])
    })

    it("opens the last to come on top when it is selected another way", () => {
      const other = askedAlso
      const waiting = shownOff(asked, other)
      expect(stateOf(waiting).waiting).toEqual([hero.id, other.id])
      const state = run(waiting, { type: "terminal/close", target, terminalId: "01" })
      expect(state.selected).toBe("02")
      expect(state.bars["02"]).toMatchObject({ stack: [hero.id, other.id], open: true })
      expect(state.waiting).toEqual([])
    })

    it("opens nothing when another terminal is selected", () => {
      const state = run(shownOff(asked), select("01"))
      expect(state.bars["02"]).toMatchObject({ stack: [], open: false })
      expect(state.waiting).toEqual([hero.id])
    })

    it("stops waiting once the person opens, hides or closes it first", () => {
      const waiting = shownOff(asked)
      const opened = run(waiting, { type: "bar/open", target, terminalId: "02", key: hero.id })
      expect(opened.waiting).toEqual([])
      const hidden = run(waiting, { type: "bar/hide", target, terminalId: "02", key: hero.id })
      expect(hidden.waiting).toEqual([])
      const closed = run(waiting, { type: "item/close", target, itemId: hero.id })
      expect(closed.waiting).toEqual([])
      const moved = run(waiting, {
        type: "item/move",
        target,
        itemIds: [hero.id],
        terminalId: "01",
      })
      expect(moved.waiting).toEqual([])
    })

    it("waits in its new place when shown again, or no longer when the ask is dropped", () => {
      const other = askedAlso
      const waiting = shownOff(asked, other)
      const again = run(waiting, {
        type: "item/upsert",
        target,
        item: { ...asked, version: asked.version + 1 },
      })
      expect(again.waiting).toEqual([other.id, hero.id])
      const quiet = run(waiting, {
        type: "item/upsert",
        target,
        item: { ...asked, version: asked.version + 1, openAsked: false },
      })
      expect(quiet.waiting).toEqual([other.id])
      expect(quiet.fresh).toHaveProperty(hero.id)
    })

    context("in Grid, where nothing moves as a pane opens", () => {
      const inGrid = (...items: Item[]): Workspace =>
        items.reduce(
          (next, item) => workspaceReducer(next, { type: "item/upsert", target, item }),
          workspaceFixture({ view: "grid" }),
        )

      it("opens it in its window as it waits, still to be told of", () => {
        const state = stateOf(inGrid(asked))
        expect(state.selected).toBe("01")
        expect(state.bars["02"]).toMatchObject({ stack: [hero.id], open: true })
        expect(state.fresh).toEqual({})
        expect(state.waiting).toEqual([hero.id])
      })

      it("stops waiting once its terminal is selected, or the person puts it away", () => {
        expect(run(inGrid(asked), select("02")).waiting).toEqual([])
        const minimized = run(inGrid(asked), {
          type: "bar/minimize",
          target,
          terminalId: "02",
          key: hero.id,
        })
        expect(minimized.waiting).toEqual([])
        const closed = run(inGrid(asked), { type: "bar/close", target, terminalId: "02" })
        expect(closed.waiting).toEqual([])
      })

      it("counts what putting one away uncovers as seen too", () => {
        const both = inGrid(asked, askedAlso)
        expect(stateOf(both).waiting).toEqual([hero.id, askedAlso.id])
        const state = run(both, {
          type: "bar/minimize",
          target,
          terminalId: "02",
          key: askedAlso.id,
        })
        expect(state.bars["02"]).toMatchObject({ stack: [hero.id], open: true })
        expect(state.waiting).toEqual([])
      })
    })

    it("still never opens what may hold secrets", () => {
      const secret = { ...asked, secret: true, by: "agent" } satisfies Item
      const state = run(shownOff(secret), select("02"))
      expect(state.waiting).toEqual([])
      expect(state.bars["02"]).toMatchObject({ stack: [], open: false })
      expect(state.fresh).toEqual({ [hero.id]: true })
    })

    it("opens at once on the selected terminal", () => {
      const state = stateOf(shown({ ...asked, holder: { terminalId: "01" } }))
      expect(state.bars["01"]).toMatchObject({ stack: [hero.id], open: true })
      expect(state.waiting).toEqual([])
    })
  })

  context("when the backend reports an item it reported before", () => {
    it("updates it in place, new again only when shown again", () => {
      const seen = apply(shown(notes, hero), {
        type: "bar/open",
        target,
        terminalId: "01",
        key: notes.id,
      })
      const renamed = run(seen, {
        type: "item/upsert",
        target,
        item: { ...notes, name: "other.ts" },
      })
      expect(renamed.items[0]!.name).toBe("other.ts")
      expect(renamed.fresh).toEqual({ [hero.id]: true })
      const again = run(
        seen,
        { type: "bar/close", target, terminalId: "01" },
        {
          type: "item/upsert",
          target,
          item: { ...notes, version: 2 },
        },
      )
      expect(again.fresh).toHaveProperty(notes.id)
      expect(again.bars["01"]!.order).toEqual([notes.id, hero.id])
    })

    it("isn't new while the pane shows it", () => {
      const reading = apply(shown(notes), {
        type: "bar/open",
        target,
        terminalId: "01",
        key: notes.id,
      })
      expect(
        run(reading, { type: "item/upsert", target, item: { ...notes, version: 2 } }).fresh,
      ).toEqual({})
    })

    it("brings a hidden plan back, last", () => {
      const plan = itemFixture("plan", "01", {
        kind: "plan",
        plan: { agent: "Codex", role: "root", source: "file" },
      })
      const hidden = apply(shown(plan, notes), {
        type: "bar/hide",
        target,
        terminalId: "01",
        key: plan.id,
      })
      expect(stateOf(hidden).bars["01"]).toMatchObject({ order: [notes.id], hidden: [plan.id] })
      const back = run(hidden, { type: "item/upsert", target, item: { ...plan, version: 2 } })
      expect(back.bars["01"]).toMatchObject({ order: [notes.id, plan.id], hidden: [] })
    })

    it("moves it between bars when its holder changed", () => {
      const state = run(shown(notes), {
        type: "item/upsert",
        target,
        item: { ...notes, holder: { terminalId: "02" } },
      })
      expect(state.bars["01"]!.order).toEqual([])
      expect(state.bars["02"]!.order).toEqual([notes.id])
    })
  })

  context("when the person moves items onto another bar", () => {
    it("puts each last there, takes it off its own, and closes a pane open to it", () => {
      const open = apply(shown(notes, hero), {
        type: "bar/open",
        target,
        terminalId: "01",
        key: hero.id,
      })
      const state = run(open, {
        type: "item/move",
        target,
        itemIds: [hero.id, notes.id],
        terminalId: "02",
      })
      expect(state.items.map((item) => item.holder)).toEqual([
        { terminalId: "02" },
        { terminalId: "02" },
      ])
      expect(state.bars["02"]!.order).toEqual([hero.id, notes.id])
      expect(state.bars["01"]).toMatchObject({ order: [], open: false })
    })

    it("replaces what that bar already shows of the same file", () => {
      const twin = itemFixture("twin", "02", { path: notes.path })
      const state = run(shown(notes, twin), {
        type: "item/move",
        target,
        itemIds: [notes.id],
        terminalId: "02",
      })
      expect(state.items.map((item) => item.id)).toEqual([notes.id])
      expect(state.bars["02"]!.order).toEqual([notes.id])
    })

    it("opens the last one when asked, as docking does", () => {
      const state = run(shown(notes), {
        type: "item/move",
        target,
        itemIds: [notes.id],
        terminalId: "02",
        open: true,
      })
      expect(state.bars["02"]).toMatchObject({ stack: [notes.id], open: true })
      expect(state.fresh).toEqual({})
    })

    it("ignores a terminal the session doesn't have", () => {
      const before = shown(notes)
      expect(
        apply(before, { type: "item/move", target, itemIds: [notes.id], terminalId: "99" }),
      ).toBe(before)
    })
  })

  context("when the person undocks an item", () => {
    const undocked = apply(shown(notes, hero), {
      type: "item/undock",
      target,
      itemId: hero.id,
      window: windowFor(hero),
    })

    it("opens it in a window, selected, which Canvas arranges itself", () => {
      const state = stateOf(undocked)
      expect(state.roster.windows).toEqual([windowFor(hero)])
      expect(state.selected).toBe("w1")
      expect(state.layout.canvas.geometry).not.toHaveProperty("w1")
      expect(state.items[1]!.holder).toEqual({ windowId: "w1" })
      expect(state.bars["01"]!.order).toEqual([notes.id])
      expect(state.fresh).not.toHaveProperty(hero.id)
    })

    it("lists the window among the tiles", () => {
      expect(orderedTiles(stateOf(undocked).roster).map((tile) => tile.id)).toEqual([
        "01",
        "02",
        "w1",
      ])
    })

    it("refuses a window that doesn't show it, or an id already taken", () => {
      expect(
        apply(undocked, {
          type: "item/undock",
          target,
          itemId: notes.id,
          window: windowFor(hero, "w2"),
        }),
      ).toBe(undocked)
      expect(
        apply(undocked, {
          type: "item/undock",
          target,
          itemId: notes.id,
          window: windowFor(notes, "01"),
        }),
      ).toBe(undocked)
    })

    it("docks back onto a bar, and the window goes", () => {
      const state = run(undocked, {
        type: "item/move",
        target,
        itemIds: [hero.id],
        terminalId: "01",
      })
      expect(state.roster.windows).toEqual([])
      expect(state.layout.canvas.geometry).not.toHaveProperty("w1")
      expect(state.bars["01"]!.order).toEqual([notes.id, hero.id])
      expect(state.selected).toBe("02")
    })

    it("treats the window as a tile: selected, hidden, renamed by the person", () => {
      const state = run(
        undocked,
        { type: "terminal/select", target, terminalId: "01" },
        { type: "terminal/select", target, terminalId: "w1" },
        { type: "terminal/visibility", target, terminalId: "w1", hidden: true },
        { type: "terminal/rename", target, terminalId: "w1", name: "Hero" },
      )
      expect(state.selected).toBe("w1")
      expect(state.layout.hidden).toEqual({ w1: true })
      expect(state.roster.windows[0]).toMatchObject({
        name: "Hero",
        titleSource: { kind: "person" },
      })
    })

    context("and then closes it", () => {
      it("deletes the item with its window, handing the selection on", () => {
        const state = run(undocked, { type: "item/close", target, itemId: hero.id })
        expect(state.items).toEqual([notes])
        expect(state.roster.windows).toEqual([])
        expect(state.selected).toBe("02")
      })
    })
  })

  context("when the person closes an item on a bar", () => {
    it("is gone from the bar and from what's new", () => {
      const state = run(shown(notes, hero), { type: "item/close", target, itemId: notes.id })
      expect(state.items).toEqual([hero])
      expect(state.bars["01"]!.order).toEqual([hero.id])
      expect(state.fresh).toEqual({ [hero.id]: true })
    })
  })

  context("when the person opens a file in the project window", () => {
    const opened = (name: string, version = 1): Item =>
      itemFixture("project", "01", {
        name,
        path: `/project/${name}`,
        by: "person",
        from: null,
        openAsked: true,
        version,
        holder: { windowId: "pw" },
      })
    const windowOf = (item: Item): CompanionWindowMeta => ({
      ...windowFor(item, "pw"),
      home: "project",
    })
    const open = (item: Item): WorkspaceAction => ({
      type: "project/open",
      target,
      item,
      window: windowOf(item),
    })
    const empty = apply(workspaceFixture({ terminals: 0 }))

    it("places the window and selects it, with no terminal open", () => {
      const state = run(empty, open(opened("a.ts")))
      expect(state.roster.windows).toEqual([windowOf(opened("a.ts"))])
      expect(state.selected).toBe("pw")
      expect(state.layout.canvas.geometry).not.toHaveProperty("pw")
      expect(state.items).toEqual([opened("a.ts")])
      expect(orderedTiles(state.roster).map((tile) => tile.id)).toEqual(["pw"])
    })

    it("re-points the one window, and its name follows", () => {
      const state = run(empty, open(opened("a.ts")), open(opened("b.ts", 2)))
      expect(state.roster.windows.map((window) => window.name)).toEqual(["b.ts"])
      expect(state.items.map((item) => [item.name, item.version])).toEqual([["b.ts", 2]])
      expect(state.selected).toBe("pw")
    })

    it("keeps what the watch reported of a later re-point, applied before this answer", () => {
      const later = opened("b.ts", 2)
      const state = run(
        empty,
        { type: "item/upsert", target, item: later },
        { type: "window/upsert", target, window: windowOf(later) },
        open(opened("a.ts")),
      )
      expect(state.items.map((item) => [item.name, item.version])).toEqual([["b.ts", 2]])
      expect(state.roster.windows.map((window) => window.name)).toEqual(["b.ts"])
      expect(state.selected).toBe("pw")
      const fresh = run(empty, { type: "item/upsert", target, item: later }, open(opened("a.ts")))
      expect(fresh.roster.windows.map((window) => window.name)).toEqual(["b.ts"])
    })

    it("agrees with the watch's events, in either order", () => {
      const item = opened("a.ts")
      const events: WorkspaceAction[] = [
        { type: "item/upsert", target, item },
        { type: "window/upsert", target, window: windowOf(item) },
      ]
      // The session had no such window before the open, as the command tells it.
      const made = { ...open(item), made: true }
      const before = run(workspaceFixture(), ...events, made)
      const after = run(workspaceFixture(), made, ...events)
      const alone = run(workspaceFixture(), made)
      expect(before).toEqual(alone)
      expect(after).toEqual(alone)
      expect(orderedTiles(alone.roster).map((tile) => tile.id)).toEqual(["01", "02", "pw"])
    })

    it("closes with its item, and a later open makes it again", () => {
      const closed = run(empty, open(opened("a.ts")), {
        type: "item/close",
        target,
        itemId: opened("a.ts").id,
      })
      expect(closed.roster.windows).toEqual([])
      expect(closed.items).toEqual([])
      const again = run(
        apply(empty, open(opened("a.ts")), {
          type: "item/close",
          target,
          itemId: opened("a.ts").id,
        }),
        open(opened("c.ts")),
      )
      expect(again.roster.windows.map((window) => window.name)).toEqual(["c.ts"])
      expect(again.selected).toBe("pw")
    })

    it("places beside the selected terminal when there are some", () => {
      const state = run(workspaceFixture(), open(opened("a.ts")))
      expect(orderedTiles(state.roster).map((tile) => tile.id)).toEqual(["01", "02", "pw"])
    })
  })

  context("when a terminal closes", () => {
    it("deletes what's on its bar and its bar, and keeps its windows", () => {
      const undocked = apply(shown(notes, hero), {
        type: "item/undock",
        target,
        itemId: hero.id,
        window: windowFor(hero),
      })
      const state = run(undocked, { type: "terminal/close", target, terminalId: "01" })
      expect(state.items.map((item) => item.id)).toEqual([hero.id])
      expect(state.bars).toEqual({})
      expect(state.roster.windows).toEqual([windowFor(hero)])
    })
  })

  context("when the backend reports windows", () => {
    it("lists one it didn't know, without taking the selection", () => {
      const state = run(shown({ ...hero, holder: { windowId: "w1" } }), {
        type: "window/upsert",
        target,
        window: windowFor(hero),
      })
      expect(state.roster.windows).toEqual([windowFor(hero)])
      expect(orderedTiles(state.roster).map((tile) => tile.id)).toContain("w1")
      expect(state.selected).toBe("01")
    })

    it("keeps an item held by a window not known yet on no bar, until the window comes", () => {
      const early = shown({ ...hero, holder: { windowId: "w1" } })
      expect(stateOf(early).items).toHaveLength(1)
      expect(stateOf(early).bars).toEqual({})
      const state = run(early, { type: "window/upsert", target, window: windowFor(hero) })
      expect(state.roster.windows).toEqual([windowFor(hero)])
    })

    it("renames one it knows, and forgets one that's gone", () => {
      const known = apply(shown({ ...hero, holder: { windowId: "w1" } }), {
        type: "window/upsert",
        target,
        window: windowFor(hero),
      })
      const renamed = { ...windowFor(hero), name: "Hero" }
      expect(run(known, { type: "window/upsert", target, window: renamed }).roster.windows).toEqual(
        [renamed],
      )
      expect(run(known, { type: "window/remove", target, windowId: "w1" }).roster.windows).toEqual(
        [],
      )
    })
  })

  context("when the person arranges a bar", () => {
    it("opens what they pick, which is no longer new", () => {
      const state = run(shown(notes), { type: "bar/open", target, terminalId: "01", key: notes.id })
      expect(state.bars["01"]).toMatchObject({ stack: [notes.id], open: true })
      expect(state.fresh).toEqual({})
    })

    it("keeps the messages in their place once they come, and hides them", () => {
      const state = run(
        shown(notes),
        { type: "bar/arrive", target, terminalId: "01", key: messagesKey },
        {
          type: "bar/move",
          target,
          terminalId: "01",
          slots: [[notes.id], [messagesKey]],
          from: 1,
          to: 0,
        },
      )
      expect(state.bars["01"]!.order).toEqual([messagesKey, notes.id])
      const hidden = run(shown(notes), {
        type: "bar/hide",
        target,
        terminalId: "01",
        key: messagesKey,
      })
      expect(hidden.bars["01"]!.hidden).toEqual([messagesKey])
    })

    it("has no bar for a terminal the session doesn't have", () => {
      const before = workspaceFixture()
      expect(
        apply(before, { type: "bar/arrive", target, terminalId: "99", key: itemIdOf("x") }),
      ).toBe(before)
    })
  })
})

describe("a terminal's name from murmur", () => {
  it("takes murmur's name and who gave it from the backend's update", () => {
    const state = run(workspaceFixture(), {
      type: "terminal/update",
      target,
      terminalId: "01",
      name: "Checkout fix",
      titleSource: { kind: "murmur" },
    })
    expect(state.roster.terminals.find((terminal) => terminal.id === "01")).toMatchObject({
      name: "Checkout fix",
      titleSource: { kind: "murmur" },
    })
  })

  it("replaces an agent's name with murmur's as the source", () => {
    const named = apply(workspaceFixture(), {
      type: "terminal/update",
      target,
      terminalId: "01",
      titleSource: { kind: "agent", by: "fox" },
    })
    const state = run(named, {
      type: "terminal/update",
      target,
      terminalId: "01",
      titleSource: { kind: "murmur" },
    })
    expect(state.roster.terminals[0]?.titleSource).toEqual({ kind: "murmur" })
  })
})

describe("terminals agents open", () => {
  // 01 and 02 as the person opened them; the rest as agents open them.
  const handles: Record<string, string> = {
    "01": "moth",
    "02": "wren",
    "03": "fern",
    "04": "kite",
    "05": "lark",
    "06": "hawk",
  }
  const named = (id: string): WorkspaceAction => ({
    type: "terminal/update",
    target,
    terminalId: id,
    handle: handles[id]!,
  })
  // Terminal `number`, as the agent in `from` asks for it, and its backend then names it.
  const opened = (number: number, from: string): WorkspaceAction[] => {
    const terminal = {
      ...terminalFixture(number, "~/project"),
      ...(handles[from] && { openedBy: from }),
    }
    return [
      { type: "terminal/add", target, terminal, anchor: from, select: false },
      named(terminal.id),
    ]
  }
  const order = (state: WorkspaceState) => orderedTiles(state.roster).map((tile) => tile.id)
  const handled = apply(workspaceFixture(), named("01"), named("02"))

  it("lists each under its opener, after the ones it opened before", () => {
    const state = run(handled, ...opened(3, "01"), ...opened(4, "01"))
    expect(order(state)).toEqual(["01", "03", "04", "02"])
  })

  it("lists one a teammate opened in its lead's group, under the teammate", () => {
    const state = run(
      handled,
      ...opened(3, "01"),
      ...opened(4, "01"),
      ...opened(5, "03"),
      ...opened(6, "01"),
    )
    expect(order(state)).toEqual(["01", "03", "05", "04", "06", "02"])
  })

  it("keeps teammates in the order they came when only their lead is known", () => {
    // As the demo adds a lead's helpers at once: led by it, before anything says who opened them.
    const helper = (number: number): WorkspaceAction => ({
      type: "terminal/add",
      target,
      terminal: { ...terminalFixture(number, "~/project"), ledBy: "01" },
      anchor: "01",
      select: false,
    })
    const state = run(handled, helper(3), named("03"), helper(4), named("04"), helper(5))
    expect(order(state)).toEqual(["01", "03", "04", "05", "02"])
  })

  it("follows the order the person dragged the list into", () => {
    const dragged = apply(handled, { type: "terminal/reorder", target, tabOrder: ["02", "01"] })
    expect(order(run(dragged, ...opened(3, "01")))).toEqual(["02", "01", "03"])
    expect(order(run(dragged, ...opened(3, "02")))).toEqual(["02", "03", "01"])
  })

  context("when an agent leads a terminal that already exists", () => {
    const lead = (id: string, ledBy: string | null): WorkspaceAction => ({
      type: "terminal/update",
      target,
      terminalId: id,
      ledBy,
    })
    const three = apply(
      handled,
      { type: "terminal/add", target, terminal: terminalFixture(3, "~/project"), select: false },
      named("03"),
    )

    it("lists it under its lead, as one opened with a brief", () => {
      expect(order(run(three, lead("03", "01")))).toEqual(["01", "03", "02"])
    })

    it("goes after the lead wherever the person dragged it", () => {
      const dragged = apply(three, {
        type: "terminal/reorder",
        target,
        tabOrder: ["02", "03", "01"],
      })
      expect(order(run(dragged, lead("03", "01")))).toEqual(["02", "01", "03"])
    })

    it("moves nothing on a restore, which seeds the lead, nor on the same lead announced again", () => {
      // As the runner adapter's seed builds it: led from the start, in the saved order.
      const restored = apply(
        handled,
        {
          type: "terminal/add",
          target,
          terminal: { ...terminalFixture(3, "~/project"), ledBy: "01" },
          select: false,
        },
        named("03"),
        { type: "terminal/reorder", target, tabOrder: ["02", "01", "03"] },
      )
      expect(order(run(restored))).toEqual(["02", "01", "03"])
      expect(order(run(restored, lead("03", "01")))).toEqual(["02", "01", "03"])
    })

    it("moves nothing on a change of lead or a release", () => {
      const led = apply(three, lead("03", "01"))
      const dragged = apply(led, { type: "terminal/reorder", target, tabOrder: ["02", "01", "03"] })
      expect(order(run(dragged, lead("03", "02")))).toEqual(["02", "01", "03"])
      expect(order(run(dragged, lead("03", null)))).toEqual(["02", "01", "03"])
    })

    it("stays put when no terminal in the session has that id", () => {
      expect(order(run(three, lead("03", "99")))).toEqual(order(run(three)))
    })
  })

  it("leaves windows after the terminals the person opens later", () => {
    const undocked = apply(
      shown(hero),
      { type: "item/undock", target, itemId: hero.id, window: windowFor(hero) },
      named("01"),
      named("02"),
    )
    const own = terminalFixture(4, "~/project")
    const after = run(undocked, ...opened(3, "01"), { type: "terminal/add", target, terminal: own })
    expect(order(after)).toEqual(["01", "03", "02", "04", "w1"])
  })

  it("goes last when its opener isn't in the session, as one from elsewhere does", () => {
    expect(order(run(handled, ...opened(3, "gone")))).toEqual(["01", "02", "03"])
    const adopted = terminalFixture(3, "~/project")
    expect(order(run(handled, { type: "terminal/add", target, terminal: adopted }))).toEqual([
      "01",
      "02",
      "03",
    ])
  })
})

describe("terminals the person makes", () => {
  const own = (number: number): WorkspaceAction => ({
    type: "terminal/add",
    target,
    terminal: terminalFixture(number, "~/project"),
    first: true,
  })
  const order = (state: WorkspaceState) => orderedTiles(state.roster).map((tile) => tile.id)

  it("lists each first, the newest on top", () => {
    expect(order(run(workspaceFixture(), own(3), own(4)))).toEqual(["04", "03", "01", "02"])
  })

  it("keeps the order the person dragged the list into below it", () => {
    const dragged = apply(workspaceFixture(), {
      type: "terminal/reorder",
      target,
      tabOrder: ["02", "01"],
    })
    expect(order(run(dragged, own(3)))).toEqual(["03", "02", "01"])
  })

  it("keeps a lead's team under it, and one from elsewhere still goes last", () => {
    const handled = apply(
      workspaceFixture(),
      { type: "terminal/update", target, terminalId: "01", handle: "moth" },
      {
        type: "terminal/add",
        target,
        terminal: { ...terminalFixture(3, "~/project"), openedBy: "01" },
        anchor: "01",
        select: false,
      },
    )
    const adopted: WorkspaceAction = {
      type: "terminal/add",
      target,
      terminal: terminalFixture(5, "~/project"),
      select: false,
    }
    expect(order(run(handled, own(4), adopted))).toEqual(["04", "01", "03", "02", "05"])
  })

  it("lists windows after it, where they were", () => {
    const undocked = apply(shown(hero), {
      type: "item/undock",
      target,
      itemId: hero.id,
      window: windowFor(hero),
    })
    expect(order(run(undocked, own(3)))).toEqual(["03", "01", "02", "w1"])
  })

  it("leaves windows after a terminal that comes later from elsewhere", () => {
    const undocked = apply(shown(hero), {
      type: "item/undock",
      target,
      itemId: hero.id,
      window: windowFor(hero),
    })
    const adopted: WorkspaceAction = {
      type: "terminal/add",
      target,
      terminal: terminalFixture(5, "~/project"),
      select: false,
    }
    expect(order(run(undocked, own(3), adopted))).toEqual(["03", "01", "02", "05", "w1"])
  })
})

describe("removing a project", () => {
  // A project with one session, last visited at `visitedAt`.
  const project = (id: string, visitedAt: number): WorkspaceProject => ({
    id,
    name: id,
    directory: `~/${id}`,
    activeSessionId: `${id}-session`,
    history: [
      {
        id: `${id}-session`,
        name: "Main",
        visitedAt,
        state: createTerminalState([terminalFixture(1, `~/${id}`)], "grid", "grid"),
      },
    ],
  })

  const workspace = (activeProjectId: string, ...projects: WorkspaceProject[]): Workspace => ({
    activeProjectId,
    projects,
  })

  const remove = (from: Workspace, projectId: string): Workspace =>
    workspaceReducer(from, { type: "project/remove", projectId, now: 100 })

  it("drops a project that isn't open, leaving the open one as it was", () => {
    const before = workspace("studio", project("studio", 5), project("website", 3))
    const after = remove(before, "website")
    expect(after.projects.map((each) => each.id)).toEqual(["studio"])
    expect(after.activeProjectId).toBe("studio")
    expect(after.projects[0]).toBe(before.projects[0])
  })

  context("when it's the open project", () => {
    it("opens the project visited last among the others", () => {
      const before = workspace(
        "studio",
        project("studio", 9),
        project("docs", 2),
        project("website", 7),
      )
      const after = remove(before, "studio")
      expect(after.activeProjectId).toBe("website")
      expect(after.projects.map((each) => each.id)).toEqual(["docs", "website"])
      // Opening it is a visit, stamped past the one that closes the open session.
      expect(after.projects[1]!.history[0]!.visitedAt).toBe(102)
    })
  })

  it("keeps the last project, as the workspace always has one", () => {
    const before = workspace("studio", project("studio", 1))
    expect(remove(before, "studio")).toBe(before)
  })

  it("ignores a project it doesn't have", () => {
    const before = workspace("studio", project("studio", 1), project("website", 1))
    expect(remove(before, "nowhere")).toBe(before)
  })
})

describe("sizing a Grid tile", () => {
  const span = (terminalId: string, columns: number, rows: number): WorkspaceAction => ({
    type: "grid/span",
    target,
    terminalId,
    span: { columns, rows },
  })

  it("keeps how many cells the tile spans", () => {
    const state = run(workspaceFixture(), span("01", 2, 2))
    expect(state.layout.spans).toEqual({ "01": { columns: 2, rows: 2 } })
  })

  it("keeps nothing for a tile sized back to one cell", () => {
    const state = run(workspaceFixture(), span("01", 2, 1), span("01", 1, 1))
    expect(state.layout.spans).toEqual({})
  })

  it("holds a span to whole cells, at least one and at most three down", () => {
    const state = run(workspaceFixture(), span("01", 2.4, 7), span("02", 0, -1))
    expect(state.layout.spans).toEqual({ "01": { columns: 2, rows: 3 } })
  })

  it("changes nothing for the same span again, or a tile that isn't there", () => {
    const sized = apply(workspaceFixture(), span("01", 2, 1))
    expect(apply(sized, span("01", 2, 1))).toBe(sized)
    expect(apply(sized, span("gone", 2, 1))).toBe(sized)
  })
})

describe("arranging a project's sessions", () => {
  // A session named after its id, last visited at `visitedAt`.
  const session = (id: string, visitedAt: number | null): WorkspaceProject["history"][number] => ({
    id,
    name: id,
    visitedAt,
    state: createTerminalState([terminalFixture(1, "~/studio")], "grid", "grid"),
  })
  const studio = (activeSessionId: string, ...history: WorkspaceProject["history"]): Workspace => ({
    activeProjectId: "studio",
    projects: [
      { id: "studio", name: "studio", directory: "~/studio", activeSessionId, history },
      {
        id: "website",
        name: "website",
        directory: "~/website",
        activeSessionId: "site",
        history: [session("site", 1)],
      },
    ],
  })
  const ids = (workspace: Workspace): string[] =>
    workspace.projects[0]!.history.map((each) => each.id)

  context("when the person renames a session", () => {
    const rename = (from: Workspace, name: string): Workspace =>
      workspaceReducer(from, {
        type: "session/rename",
        projectId: "studio",
        workspaceSessionId: "docs",
        name,
      })

    it("gives it the new name, trimmed", () => {
      const after = rename(studio("main", session("main", 5), session("docs", 3)), "  Reviews ")
      expect(after.projects[0]!.history[1]!.name).toBe("Reviews")
    })

    it("keeps the old name for a blank one", () => {
      const before = studio("main", session("main", 5), session("docs", 3))
      expect(rename(before, "   ")).toBe(before)
    })
  })

  context("when the person moves a session", () => {
    const move = (from: Workspace, id: string, index: number): Workspace =>
      workspaceReducer(from, {
        type: "session/move",
        projectId: "studio",
        workspaceSessionId: id,
        index,
      })
    const before = studio("a", session("a", 5), session("b", 3), session("c", null))

    it("puts it at the place it was dropped on", () => {
      expect(ids(move(before, "c", 0))).toEqual(["c", "a", "b"])
      expect(ids(move(before, "a", 2))).toEqual(["b", "c", "a"])
    })

    it("keeps the list past its ends", () => {
      expect(ids(move(before, "b", 9))).toEqual(["a", "c", "b"])
    })

    it("leaves which session is open alone", () => {
      expect(move(before, "a", 2).projects[0]!.activeSessionId).toBe("a")
    })

    it("ignores a session it doesn't have", () => {
      expect(move(before, "nowhere", 0)).toBe(before)
    })
  })

  context("when the person deletes a session", () => {
    const remove = (from: Workspace, id: string, projectId = "studio"): Workspace =>
      workspaceReducer(from, {
        type: "session/remove",
        projectId,
        workspaceSessionId: id,
        now: 100,
      })

    it("drops one that isn't open, leaving the open one as it was", () => {
      const before = studio("a", session("a", 5), session("b", 3))
      const after = remove(before, "b")
      expect(ids(after)).toEqual(["a"])
      expect(after.projects[0]!.activeSessionId).toBe("a")
      expect(after.projects[0]!.history[0]).toBe(before.projects[0]!.history[0])
    })

    it("opens the session visited last among the others when it's the open one", () => {
      const before = studio("a", session("a", 9), session("b", 2), session("c", 7))
      const after = remove(before, "a")
      expect(ids(after)).toEqual(["b", "c"])
      expect(after.projects[0]!.activeSessionId).toBe("c")
      // Opening it is a visit.
      expect(after.projects[0]!.history[1]!.visitedAt).toBeGreaterThan(9)
    })

    it("opens the first listed when none of the others was visited", () => {
      const before = studio("a", session("a", 9), session("b", null), session("c", null))
      expect(remove(before, "a").projects[0]!.activeSessionId).toBe("b")
    })

    it("keeps a project's last session, as a project always has one", () => {
      const before = studio("a", session("a", 1))
      expect(remove(before, "a")).toBe(before)
    })

    it("ignores a session it doesn't have", () => {
      const before = studio("a", session("a", 1), session("b", 1))
      expect(remove(before, "nowhere")).toBe(before)
    })
  })
})

describe("moving a terminal to another session", () => {
  const lead = { ...terminalFixture(9, "~/project"), id: "09", handle: "lynx" }
  const helper = { ...terminalFixture(8, "~/project"), id: "08", handle: "sable", ledBy: "09" }
  const workspace = (): Workspace => {
    const base = workspaceFixture({ sessions: ["initial", "other"] })
    const other = createTerminalState([lead, helper], "grid", "grid")
    const project = base.projects[0]!
    return apply(
      {
        ...base,
        projects: [
          {
            ...project,
            history: [
              project.history[0]!,
              { ...project.history[1]!, state: { ...other, roster: { ...other.roster } } },
            ],
          },
        ],
      },
      { type: "item/upsert", target, item: hero },
      { type: "terminal/visibility", target, terminalId: "01", hidden: true },
      { type: "terminal/select", target, terminalId: "01" },
    )
  }
  const move = (from: Workspace, terminal = terminalFixture(1, "~/project")): Workspace =>
    workspaceReducer(from, {
      type: "terminal/move",
      projectId: "project",
      from: "initial",
      to: "other",
      terminal,
    })
  const session = (from: Workspace, id: string): WorkspaceState =>
    from.projects[0]!.history.find((each) => each.id === id)!.state

  it("leaves its session, whose selection passes to its neighbor", () => {
    const after = session(move(workspace()), "initial")
    expect(after.roster.terminals.map((each) => each.id)).toEqual(["02"])
    expect(after.selected).toBe("02")
    expect(after.items).toEqual([])
    expect(after.bars["01"]).toBeUndefined()
    expect(after.layout.hidden["01"]).toBeUndefined()
  })

  it("arrives last in the other session with its bar and its hidden state", () => {
    const after = session(move(workspace()), "other")
    expect(orderedTiles(after.roster).map((tile) => tile.id)).toEqual(["09", "08", "01"])
    expect(after.items.map((item) => item.id)).toEqual([hero.id])
    expect(after.bars["01"]?.order).toEqual([hero.id])
    expect(after.layout.hidden["01"]).toBe(true)
    expect(after.selected).toBe("09")
  })

  it("keeps what it carried unseen or waiting to open", () => {
    // With another terminal selected, the hero is not on screen and stays unseen.
    const unseen = apply(workspace(), { type: "terminal/select", target, terminalId: "02" })
    const state = session(unseen, "initial")
    expect(Object.keys(state.fresh).length + state.waiting.length).toBeGreaterThan(0)
    const after = session(move(unseen), "other")
    expect(after.fresh).toEqual(state.fresh)
    expect(after.waiting).toEqual(state.waiting)
    expect(session(move(unseen), "initial").fresh).toEqual({})
  })

  it("is listed under its lead there, with the handle the backend gave it", () => {
    const after = session(
      move(workspace(), { ...terminalFixture(1, "~/project"), handle: "wren", ledBy: "09" }),
      "other",
    )
    expect(orderedTiles(after.roster).map((tile) => tile.id)).toEqual(["09", "08", "01"])
    expect(after.roster.terminals.find((each) => each.id === "01")?.handle).toBe("wren")
  })

  it("changes nothing for a terminal the session doesn't hold", () => {
    const before = workspace()
    expect(move(before, terminalFixture(5, "~/project"))).toBe(before)
  })
})

describe("a project the backend read again", () => {
  // The project as the runner holds it now: terminal 07 in a session named like the open one,
  // and a second session the window never heard of.
  const reread = (workspace: Workspace): WorkspaceProject => {
    const [held] = workspace.projects
    const fresh = workspaceFixture({ terminals: 1, sessions: ["initial", "new"] }).projects[0]!
    return {
      ...held!,
      history: fresh.history.map((session) => ({
        ...session,
        state: {
          ...session.state,
          roster: {
            ...session.state.roster,
            terminals: [terminalFixture(7, "~/project")],
            order: ["07"],
          },
        },
      })),
      activeSessionId: "new",
    }
  }

  it("replaces the window's copy of its sessions, keeping the open one open", () => {
    const before = workspaceFixture()
    const after = apply(before, { type: "project/sync", project: reread(before) })
    const [project] = after.projects
    expect(project!.history.map((session) => session.id)).toEqual(["initial", "new"])
    expect(project!.activeSessionId).toBe("initial")
    expect(project!.history[0]!.state.roster.terminals.map((each) => each.id)).toEqual(["07"])
  })

  it("opens the project's own open session where the one this window had is gone", () => {
    const before = workspaceFixture({ sessions: ["gone"] })
    const after = apply(before, { type: "project/sync", project: reread(before) })
    expect(after.projects[0]!.activeSessionId).toBe("new")
  })

  it("adds a project the window didn't know, without opening it", () => {
    const before = workspaceFixture()
    const unknown = { ...reread(before), id: "other", name: "Other" }
    const after = apply(before, { type: "project/sync", project: unknown })
    expect(after.projects.map((project) => project.id)).toEqual(["project", "other"])
    expect(after.activeProjectId).toBe("project")
  })

  it("changes nothing for a project with no session", () => {
    const before = workspaceFixture()
    expect(
      apply(before, { type: "project/sync", project: { ...reread(before), history: [] } }),
    ).toBe(before)
  })
})

describe("projects on a machine that can't be reached", () => {
  const vps = "6f0d8a1e-0c1b-4c55-9a3e-0d5f2f1f3b7a"
  const gpu = "a4e2b7c9-1d3f-4e6a-8b5c-7d9e0f1a2b3c"
  const away = (workspace: Workspace) => workspace.away ?? []

  it("lists them apart from the workspace's projects, each with its machine", () => {
    const before = workspaceFixture()
    const after = apply(before, {
      type: "machine/away",
      machine: vps,
      projects: [{ id: "api", name: "api" }],
    })
    expect(away(after)).toEqual([{ id: "api", name: "api", machine: vps }])
    expect(after.projects).toBe(before.projects)
  })

  it("replaces only that machine's, and leaves out any the workspace has", () => {
    const after = apply(
      workspaceFixture(),
      { type: "machine/away", machine: vps, projects: [{ id: "api", name: "api" }] },
      { type: "machine/away", machine: gpu, projects: [{ id: "train", name: "train" }] },
      {
        type: "machine/away",
        machine: vps,
        projects: [
          { id: "web", name: "web" },
          { id: "project", name: "Project" },
        ],
      },
    )
    expect(away(after)).toEqual([
      { id: "train", name: "train", machine: gpu },
      { id: "web", name: "web", machine: vps },
    ])
  })

  it("changes nothing where they are as listed already, or there are none to take away", () => {
    const before = workspaceFixture()
    expect(apply(before, { type: "machine/away", machine: vps, projects: [] })).toBe(before)
    const listed = apply(before, {
      type: "machine/away",
      machine: vps,
      projects: [{ id: "api", name: "api" }],
    })
    expect(
      apply(listed, { type: "machine/away", machine: vps, projects: [{ id: "api", name: "api" }] }),
    ).toBe(listed)
  })

  it("takes them away with an empty list, as once the machine connects", () => {
    const after = apply(
      workspaceFixture(),
      { type: "machine/away", machine: vps, projects: [{ id: "api", name: "api" }] },
      { type: "machine/away", machine: vps, projects: [] },
    )
    expect(after).not.toHaveProperty("away")
  })

  it("gives way to the real project once its machine lists it", () => {
    const before = apply(workspaceFixture(), {
      type: "machine/away",
      machine: vps,
      projects: [
        { id: "api", name: "api" },
        { id: "web", name: "web" },
      ],
    })
    const real = workspaceFixture({ terminals: 1 }).projects[0]!
    const after = apply(before, { type: "project/sync", project: { ...real, id: "api" } })
    expect(after.projects.map((project) => project.id)).toEqual(["project", "api"])
    expect(away(after)).toEqual([{ id: "web", name: "web", machine: vps }])
  })
})
