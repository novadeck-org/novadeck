import { isOnBar, type Item, type ItemId } from "@novadeck/core/items"
import { messagesKey, type Bar, type BarKey } from "@novadeck/core/items/companion-bar"
import type { WindowPlace } from "@novadeck/core/layout/window-place"
import type { Messages } from "@novadeck/core/messages"
import type { AgentShell, TerminalKey, ViewMode } from "@novadeck/core/types"
import { ConfirmDialog } from "@novadeck/toolkit/ConfirmDialog"
import { usePresence, type Presence } from "@novadeck/toolkit/presence"
import { Shown, useShown } from "@novadeck/toolkit/shown"
import { SubjectBar, SubjectName, SubjectSide } from "@novadeck/toolkit/SubjectBar"
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"

import type { CompanionActions } from "../../actions"
import {
  barMembers,
  behindGroups,
  behindTab,
  composeBar,
  dropOutcome,
  isSecret,
  openOfGroup,
  shownTab,
  slotKeys,
  slotOf,
  type BarMember,
} from "../../bar/bar"
import { useDrag, type BarDrag } from "../../bar/drag-session"
import { Taskbar } from "../../bar/Taskbar"
import type { SlotActions } from "../../bar/TaskbarSlot"
import type { Dragged } from "../../bar/use-bar-drag"
import { ItemCommandsContext } from "../../item-commands"
import { stuckEdits } from "../../kinds/plan/plan-doc"
import { registrationOf } from "../../registry"
import type { ItemStore } from "../../store/item-store"
import { usePlans } from "../../store/use-item-store"
import { CompanionPane } from "./CompanionPane"
import { coverKey } from "./cover-keys"
import { terminalDrawing } from "./drawing"
import { useMessages, type MessageLinks } from "./messages/messages"
import { TellContext, type Tell } from "./tell"

// What the app does with a terminal's bar and the items on it: the actions but docking, which
// only a window's menu does.
export type ItemCommands = Omit<CompanionActions, "dock">

const unnamed = (): undefined => undefined

// What the pane shows.
type PaneView = Parameters<typeof CompanionPane>[0]

const clamp = (value: number): number => Math.min(0.7, Math.max(0.22, value))

// Whether the pane of this `.pane-split` covers its terminal now.
const covers = (split: Element): boolean =>
  getComputedStyle(split).getPropertyValue("--_pane-cover").trim() === "1"

// Terminal left, pane right, inside the terminal's own window. The divider drags. Where the
// window is too narrow for both the pane covers the terminal, which keeps its size beneath;
// its keys then uncover it (cover-keys.ts).
// The pane is in sight while its window is shown and on screen, as its view tells.
const SplitPane = ({
  view: shown,
  owner,
  terminalView,
  presence,
  onScreen,
  onCover,
  children,
}: {
  view: PaneView
  owner: string
  terminalView: ViewMode
  presence: Presence
  onScreen: boolean
  onCover: ((covers: boolean) => void) | undefined
  children: ReactNode
}): React.JSX.Element => {
  const inSight = useShown() && onScreen
  const [ratio, setRatio] = useState(terminalView === "focus" ? 0.36 : 0.42)
  const frame = useRef<HTMLDivElement>(null)
  const { leaving, onHide } = shown
  const hide = useRef(onHide)
  useEffect(() => {
    hide.current = onHide
  })
  // Whether it covers the terminal is its container's to say (pane.css), so it is read again as
  // that resizes; before paint, so a terminal opened beneath it is never taken for one in use.
  useLayoutEffect(() => {
    const element = frame.current
    if (leaving || !element || !onCover) return
    const tell = (): void => onCover(covers(element))
    tell()
    const sizes = new ResizeObserver(tell)
    sizes.observe(element)
    return () => {
      sizes.disconnect()
      onCover(false)
    }
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Each view covers at a width of its own.
  }, [leaving, terminalView, onCover])
  // Heard in the capture phase, past the app's own shortcuts, which stop their keys first,
  // and before the terminal's input.
  useEffect(() => {
    const element = frame.current
    const terminal = element?.querySelector(".pane-split-terminal")
    const pane = element?.querySelector(".pane-split-reader")
    if (leaving || !element || !terminal || !pane) return
    const heard = (event: KeyboardEvent): void =>
      coverKey(event, {
        covering: () => covers(element),
        terminal,
        pane,
        uncover: () => hide.current(),
        // A key pressed elsewhere makes no events in the terminal's input, so it goes there
        // as the same key's events, which the terminal reads by its code: its keydown, taking
        // it unless it's left to the keypress after.
        type: (pressed) => {
          const input = terminal.querySelector<HTMLElement>("[data-terminal-input]")
          if (!input) return
          input.focus({ preventScroll: true })
          const key = {
            key: pressed.key,
            code: pressed.code,
            keyCode: pressed.keyCode,
            shiftKey: pressed.shiftKey,
            bubbles: true,
            cancelable: true,
          }
          if (input.dispatchEvent(new KeyboardEvent("keydown", key)))
            input.dispatchEvent(
              new KeyboardEvent("keypress", { ...key, charCode: pressed.key.charCodeAt(0) }),
            )
        },
      })
    document.addEventListener("keydown", heard, true)
    return () => document.removeEventListener("keydown", heard, true)
  }, [leaving])
  return (
    <div
      ref={frame}
      className="pane-split"
      style={{ "--_pane-terminal": `${ratio * 100}%` } as React.CSSProperties}
    >
      <div className="pane-split-terminal">{children}</div>
      <div
        className="pane-divider nodrag nopan"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize pane"
        aria-valuenow={Math.round(ratio * 100)}
        aria-valuemin={22}
        aria-valuemax={70}
        tabIndex={0}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft") setRatio((value) => clamp(value - 0.04))
          if (event.key === "ArrowRight") setRatio((value) => clamp(value + 0.04))
        }}
        onPointerDown={(event) => {
          const bounds = frame.current?.getBoundingClientRect()
          if (!bounds) return
          event.currentTarget.setPointerCapture(event.pointerId)
          const move = (next: PointerEvent): void =>
            setRatio(clamp((next.clientX - bounds.left) / bounds.width))
          const target = event.currentTarget
          // A drag ends however the pointer goes: let go, or taken away, as a touch scroll does.
          const ends = ["pointerup", "pointercancel", "lostpointercapture"] as const
          const end = (): void => {
            target.removeEventListener("pointermove", move)
            for (const each of ends) target.removeEventListener(each, end)
          }
          target.addEventListener("pointermove", move)
          for (const each of ends) target.addEventListener(each, end)
        }}
      />
      <div
        {...presence.props}
        className="pane-split-reader nodrag nopan nowheel"
        data-companion-of={owner}
      >
        <Shown value={inSight}>
          <CompanionPane {...shown} />
        </Shown>
      </div>
    </div>
  )
}

// A terminal's companion: its taskbar, and the pane it opens in the terminal's own
// window. It wraps every terminal of a backend that reports
// companions or messages, so the terminal keeps its content when its agent first shows
// something.
// The item a close asks about, as the pane names it: its icon and its name.
const closeBar = (item: Item): React.JSX.Element => {
  const Icon = registrationOf(item).icon(item)
  return (
    <SubjectBar>
      <SubjectSide>
        <Icon size={14} strokeWidth={1.5} aria-hidden="true" />
        <SubjectName>{item.name}</SubjectName>
      </SubjectSide>
    </SubjectBar>
  )
}

export const TerminalCompanion = ({
  itemStore,
  messages,
  links,
  terminalKey,
  view,
  onScreen = true,
  selected = false,
  onCover,
  children,
  bar,
  items,
  fresh,
  terminalName = unnamed,
  commands,
  shells,
  tell,
}: {
  itemStore: ItemStore
  messages?: Messages | undefined
  // The session around the terminal, as its messages show it.
  links: MessageLinks
  terminalKey: TerminalKey
  view: ViewMode
  // Whether its window is on screen in its view, as Grid and Canvas tell of a tile in sight
  // whose turn has come, and whether its terminal is the selected one.
  onScreen?: boolean
  selected?: boolean
  // Told as the open pane starts or stops covering the terminal, where they don't fit side by
  // side. Stable across renders.
  onCover?: ((covers: boolean) => void) | undefined
  children: ReactNode
  // The bar as the person arranged it, the items on it, and which of them are new.
  bar: Bar
  items: readonly Item[]
  fresh: Readonly<Record<ItemId, true>>
  // A terminal in this session by its id, as it's named.
  terminalName?: ((terminalId: string) => string | undefined) | undefined
  commands: ItemCommands
  // The background shells of the agents of the terminals the bar's shells items are from, by
  // terminal id. Nothing on the bar draws them now; they're kept for a mark to come.
  shells?: Readonly<Record<string, readonly AgentShell[]>> | undefined
  // Drafts words into the terminal's chat box for the person to send, where it has one.
  tell?: Tell | undefined
}): React.JSX.Element => {
  const { terminalId: terminal, projectId, workspaceSessionId } = terminalKey
  const target = useMemo(() => ({ projectId, workspaceSessionId }), [projectId, workspaceSessionId])
  const messagesHandle = useMessages(messages, terminalKey)
  const members = useMemo(
    () =>
      barMembers({ terminalId: terminal, bar, items, fresh, messages: messagesHandle.hasMessages }),
    [terminal, bar, items, fresh, messagesHandle.hasMessages],
  )
  const slots = useMemo(() => composeBar(bar, members), [bar, members])
  const planIds = useMemo(
    () => items.flatMap((item) => (item.kind === "plan" ? [item.id] : [])),
    [items],
  )
  const plans = usePlans(itemStore, planIds)
  const tab = shownTab(bar, members)
  // Plans the person closes while edits in them can't reach their files: asked first, one
  // at a time, since closing loses them. A stack's close may ask about several.
  // One gone from this bar meanwhile, as its agent closed it, isn't asked about.
  const [closing, setClosing] = useState<readonly Item[]>([])
  const asking = closing.find((queued) => items.some((each) => each.id === queued.id)) ?? null
  // The plan whose edits are being copied, until the copy answers or the person cancels:
  // a second confirm meanwhile starts no second copy, and a cancelled one's answer is let go.
  const copying = useRef<ItemId | null>(null)
  // The plan whose edits couldn't be copied, which stays open, and how many tries failed.
  const [uncopied, setUncopied] = useState<{ readonly id: ItemId; readonly tries: number } | null>(
    null,
  )
  // The dialog is built again for each plan it asks about and each failed copy, so a
  // confirm it stayed open after, or asks again past, doesn't keep it from cancelling. It
  // keeps its last one as it animates out.
  const [askingKey, setAskingKey] = useState("")
  const nextKey = asking
    ? `${asking.id}:${uncopied?.id === asking.id ? uncopied.tries : 0}`
    : askingKey
  if (nextKey !== askingKey) setAskingKey(nextKey)
  // Open while there's something to show.
  const open = bar.open && tab !== null
  const showing = open ? tab : null
  // What the pane last showed: as it animates out it keeps showing that, as when its only
  // sheet was minimized, or nothing once that's gone, never what it would fall back to.
  const [lastShown, setLastShown] = useState<BarKey | null>(showing)
  if (showing !== null && showing !== lastShown) setLastShown(showing)
  const paneTab = open ? tab : members.some((each) => each.key === lastShown) ? lastShown : null
  // The icons open in the pane behind what it shows, nearest first, counted against what
  // it shows even as it hides, so its sheets stay as they were while it animates out.
  const behind = behindGroups(slots, paneTab, behindTab(bar, members, paneTab).toReversed())
  const member = members.find((each) => each.key === paneTab)
  // What it shows is one of a stack: the stack's things are its tabs.
  const tabs = slotOf(slots, paneTab)?.members ?? []
  // Who showed what's here, by its main plan's agent.
  const agent =
    items.find((item) => item.kind === "plan" && item.plan?.role === "root")?.plan?.agent ??
    "The agent"

  // An icon dragged off another terminal's bar is over this terminal: a drop on its bar
  // lands here.
  const hovered = useDrag(
    (drag) => drag !== null && drag.from !== terminal && drag.over === terminal,
  )
  const overBar = useDrag(
    (drag) => drag !== null && drag.from !== terminal && drag.over === terminal && drag.onBar,
  )

  const originOf = (each: BarMember): string | undefined =>
    each.kind === "item" && each.item.from ? terminalName(each.item.from.terminalId) : undefined
  // The person picked something that may hold secrets: it shows.
  const picked = (key: BarKey): void => {
    const found = members.find((each) => each.key === key)
    if (found?.kind === "item" && found.item.secret) itemStore.reveal(found.key, found.item.path)
  }
  const openPicked = (key: BarKey): void => {
    picked(key)
    commands.openBarTab(terminal, key)
  }
  // Whether closing it asks first: a plan placed here whose edits can't reach its files,
  // which closing loses. On its own terminal's bar a plan only hides, keeping its edits.
  const asksFirst = (each: BarMember): boolean => {
    if (each.kind !== "item" || each.item.kind !== "plan" || !each.item.from) return false
    if (isOnBar(each.item, each.item.from.terminalId)) return false
    const { plans: edits, content } = itemStore.store.getSnapshot()
    const plan = edits[each.key]
    return plan !== undefined && stuckEdits(plan, content[each.key])
  }
  // Minimizing what the pane shows minimizes everything open of its icon with it.
  const minimizeShown = (key: BarKey): void =>
    commands.minimizeOnBar(terminal, openOfGroup(slots, key, bar.stack))
  const undockMember = (each: BarMember, place?: WindowPlace): void => {
    if (each.kind !== "item" || each.placed) return
    picked(each.key)
    commands.undock(each.key, place)
  }
  const actions: Omit<SlotActions, "grab"> = {
    showing,
    stacked: bar.stack,
    fileManager: itemStore.fileManager?.(target),
    draw: terminalDrawing({ itemStore, target, messagesHandle, links, plans, shells }),
    originOf,
    // Clicking what the pane is showing minimizes it, with the rest of its icon, as a
    // taskbar does the active window; anything else comes to the top.
    activate: (key) => (key === showing ? minimizeShown(key) : openPicked(key)),
    open: openPicked,
    seen: (itemIds) => commands.markSeen(itemIds),
    close: (each) => {
      if (each.kind === "messages") return commands.hideOnBar(terminal, messagesKey)
      if (asksFirst(each))
        return setClosing((queue) =>
          queue.some((queued) => queued.id === each.key) ? queue : [...queue, each.item],
        )
      commands.closeItem(each.key)
    },
    sendBack: (each) => {
      if (each.kind === "item" && each.item.from)
        commands.place([each.key], each.item.from.terminalId)
    },
    undock: (each) => undockMember(each),
    move: (from, to) => commands.moveBarSlot(terminal, slotKeys(slots), from, to),
  }
  // Dropped on another terminal's bar, what was dragged moves there, a stack's each.
  // Dropped on free space, it undocks there.
  const land = (dragged: Dragged, ended: BarDrag): boolean => {
    const outcome = dropOutcome(dragged.members, ended, terminal)
    if (outcome?.kind === "place") commands.place(outcome.itemIds, outcome.terminalId)
    if (outcome?.kind === "undock") {
      picked(outcome.itemId)
      commands.undock(outcome.itemId, outcome.place)
    }
    return outcome !== null
  }

  const trigger = useRef<HTMLButtonElement>(null)
  const present = slots.length > 0
  // The pane stays while it animates out. Only the pane animates: the terminal beside
  // it takes its new size once, never frame by frame.
  const shown = usePresence(open)
  // The taskbar too, once the terminal first has something to show.
  const taskbar = usePresence(present)
  // And an empty one to drop on, while an icon is dragged over a terminal without a bar.
  const emptyBar = usePresence(hovered && !present)
  const wasOpen = useRef(open)
  const within = useRef<HTMLDivElement>(null)
  // Opening leaves focus on the taskbar. Hiding the pane from inside it (Escape) would
  // drop focus with the pane, which stays a moment as it animates out, so it goes back
  // to the taskbar, or to the terminal once closing what it showed left the bar empty.
  // Only focus the person had in the pane goes to the terminal, so a pane closed for them
  // never sends what they type next there.
  useEffect(() => {
    const focused = document.activeElement
    const inPane = focused?.closest(`[data-companion-of="${CSS.escape(terminal)}"]`) != null
    const lost = !focused || focused === document.body || inPane
    if (!open && wasOpen.current && lost)
      (
        trigger.current ??
        (inPane ? within.current?.querySelector<HTMLElement>("[data-terminal-input]") : null)
      )?.focus({ preventScroll: true })
    wasOpen.current = open
  }, [open, terminal])
  const paneView: PaneView = {
    member,
    leaving: !open,
    tabs,
    behind,
    itemStore,
    target,
    agent,
    messagesHandle,
    links,
    plans,
    originOf,
    shells,
    onUndock: actions.undock,
    onMinimize: (each) => minimizeShown(each.key),
    onHide: () => commands.closeBarPane(terminal),
    // Closing what the pane shows shows the tab beside it, as an editor's tabs do, unless
    // that may hold secrets, which shows only once picked, or the close asks first.
    onClose: (each) => {
      const at = tabs.findIndex((other) => other.key === each.key)
      const next = tabs[at + 1] ?? tabs[at - 1]
      if (each.key === showing && at >= 0 && next && !isSecret(next) && !asksFirst(each))
        commands.openBarTab(terminal, next.key)
      actions.close(each)
    },
    // Closing the group must not reopen a neighbour that this same close already removed.
    onClosePane: () => {
      for (const each of tabs) actions.close(each)
    },
    onRaise: (each) => openPicked(each.key),
    first: selected,
  }
  return (
    <TellContext.Provider value={tell}>
      <div ref={within} className="terminal-companion" data-view={view}>
        {shown.mounted ? (
          <ItemCommandsContext value={commands}>
            <SplitPane
              view={paneView}
              owner={terminal}
              terminalView={view}
              presence={shown}
              onScreen={onScreen}
              onCover={onCover}
            >
              {children}
            </SplitPane>
          </ItemCommandsContext>
        ) : (
          children
        )}
        {/* A terminal gains its taskbar once its agent has a plan, shows something, or can
          message others, or once another terminal's item is placed on it. */}
        {taskbar.mounted && (
          <Taskbar
            terminal={terminal}
            agent={agent}
            slots={slots}
            actions={actions}
            land={land}
            trigger={trigger}
            open={open}
            onHide={() => commands.closeBarPane(terminal)}
            presence={taskbar}
            dropTarget={overBar}
          />
        )}
        {/* Nothing to show yet, but an icon is dragged over: an empty bar to drop it on. It
          gives way to the real bar at once once something lands. */}
        {emptyBar.mounted && !taskbar.mounted && (
          <div
            {...emptyBar.props}
            className="taskbar taskbar-empty nodrag nopan"
            data-taskbar=""
            data-drop-target={overBar || undefined}
          >
            <span className="taskbar-empty-hint">Drop here to show it on this terminal</span>
          </div>
        )}
        <ConfirmDialog
          key={askingKey}
          subject={asking}
          bar={closeBar}
          title={() => "Close this plan?"}
          description={(item) =>
            uncopied?.id === item.id
              ? "Novadeck couldn't copy your edits. The plan stays open. Try again, or copy your edits from the plan."
              : "Novadeck couldn't save your edits. Closing this plan loses them. Copy them first to keep them."
          }
          confirmLabel="Copy my edits and close"
          cancelLabel="Cancel"
          onCancel={() => {
            copying.current = null
            setClosing((queue) => queue.filter((queued) => queued.id !== asking?.id))
            setUncopied(null)
          }}
          onConfirm={() => {
            const item = asking
            if (!item || copying.current !== null) return
            copying.current = item.id
            // Whether this copy's answer still counts: the person didn't cancel meanwhile.
            const answered = (): boolean => {
              if (copying.current !== item.id) return false
              copying.current = null
              return true
            }
            const copied = (): void => {
              if (!answered()) return
              setClosing((queue) => queue.filter((queued) => queued.id !== item.id))
              setUncopied(null)
              commands.closeItem(item.id)
              // Closed from the pane with something behind it: the pane, still out, takes
              // focus, which the dialog would have put back on a button that's gone.
              if (item.id === showing && behind.length > 0)
                requestAnimationFrame(() => {
                  const focused = document.activeElement
                  if (focused && focused !== document.body) return
                  document
                    .querySelector<HTMLElement>(
                      `[data-companion-of="${CSS.escape(terminal)}"] .pane-reader`,
                    )
                    ?.focus({ preventScroll: true })
                })
            }
            // Not copied, the plan stays, and the dialog says so: closing would lose the edits.
            const failed = (): void => {
              if (!answered()) return
              setUncopied((last) => ({
                id: item.id,
                tries: last?.id === item.id ? last.tries + 1 : 1,
              }))
            }
            const plan = itemStore.store.getSnapshot().plans[item.id]
            if (!plan) return copied()
            const written = navigator.clipboard?.writeText(
              plan.eol === "\n" ? plan.text : plan.text.replaceAll("\n", plan.eol),
            )
            if (!written) return failed()
            written.then(copied, failed)
          }}
          widthClassName="w-[min(360px,calc(100vw-32px))]"
        />
      </div>
    </TellContext.Provider>
  )
}
