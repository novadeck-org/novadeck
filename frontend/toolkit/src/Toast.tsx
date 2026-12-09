import {
  createToaster,
  Toast,
  Toaster,
  type CreateToasterReturn,
  type ToastOptions,
  type ToastStatusChangeDetails,
} from "@ark-ui/react/toast"
import { ChevronRight, X } from "lucide-react"
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react"

import { createArrival, ignoresClick, moreOf, type Arrival } from "./toast-rules"

// A stack of toasts in the manner of Sonner, on Ark's Toast (Zag's toast machine): the newest
// in front, at rest the older ones peeking out behind it, spread into a list while the
// pointer is over them. The machine keeps the timers, their pause and each toast's life;
// the stack adds what Ark has not: a toast per key that a newer one replaces and brings to
// the front, a cap on what shows with the rest counted rather than queued (Ark's `max` holds
// extras back until room frees; here they stand hidden, their timers running, and come into
// view as the front ones leave, so none rings late), the countdown, and the guards (a click
// as a toast lands or moves under the pointer, a pointer resting where a toast lands, focus
// kept where it was).

// How many toasts show; any more are counted in a pill.
export const shownToasts = 3

// A banner (a phone's) shows one toast, the rest counted: the screen has no room for a stack.
const shownInBanner = 1

// A banner swiped up past this share of its height, or flicked up, goes away.
const swipeShare = 1 / 3
// A flick: still moving up at this many px a millisecond as it lets go, some way up.
const flickSpeed = 0.5
const flickTravel = 16
// A finger that held still this long before letting go flicked nothing.
const flickHoldMs = 80
// A press that travelled this far was a swipe, not a tap.
const tapSlop = 8
// A click this soon after a swipe let go is the swipe's own, which the browser may still send.
const swipeClickMs = 400

type Entry<T> = {
  readonly key: string
  readonly data: T
  // When it landed, for the click guard.
  readonly landedAt: number
  // Whether it took the place of its key's older toast, and so doesn't slide in.
  readonly replaced: boolean
}

type Snapshot<T> = {
  // The ids of the toasts standing, newest first.
  readonly order: readonly string[]
  // The toasts to draw, those leaving included.
  readonly entries: ReadonlyMap<string, Entry<T>>
  // Where a toast that is leaving stood, so it fades out as it was.
  readonly left: ReadonlyMap<string, number>
  // When each last took another place, which may put it under the pointer.
  readonly moved: ReadonlyMap<string, number>
}

export type Toasts<T> = {
  // Shows `data` as the toast of `key`, replacing its older one, in front.
  readonly show: (key: string, data: T) => void
  // Takes the toast of `key` away.
  readonly close: (key: string) => void
  // Takes every toast away.
  readonly clear: () => void
  // What `ToastRegion` draws from.
  readonly view: {
    readonly toaster: CreateToasterReturn
    readonly duration: number
    readonly subscribe: (listener: () => void) => () => void
    readonly snapshot: () => Snapshot<T>
    readonly arrival: Arrival
    // The element holding the stack, to ask whether the pointer or focus is on it.
    readonly region: { current: HTMLElement | null }
    readonly attach: (element: HTMLElement | null) => void
    // Whether the pointer is on the pill that counts the rest, which it may press where it
    // stands: that pill doesn't spread the stack as the pointer reaches it.
    readonly pill: { readonly enter: () => void; readonly leave: () => void }
    // Holds every timer while the page is hidden, and lets them go once it is shown (unless
    // the pointer holds them).
    readonly hold: (held: boolean) => void
    // Where focus was before it came into the stack, to give back.
    readonly focus: {
      // Focus came into / went out of the stack: it pauses and spreads it as the pointer does.
      readonly into: () => void
      readonly out: () => void
      readonly enter: (from: EventTarget | null) => void
      readonly leave: (to: EventTarget | null) => void
      readonly restore: () => void
      // Gives focus back if the toast that had it is gone.
      readonly recover: () => void
    }
  }
}

// Every toast leaves after `duration` ms, its timer paused while the pointer is over the
// stack or the page is hidden.
export const createToasts = <T,>({ duration = 30_000 }: { duration?: number } = {}): Toasts<T> => {
  const store = createToaster({
    placement: "top-end",
    overlap: true,
    // Ark holds back what is past `max`; the stack shows what it can and counts the rest.
    max: Number.MAX_SAFE_INTEGER,
    gap: 8,
    removeDelay: 250,
    duration,
    // The page's visibility is the stack's own `hold`: Zag's would pause through the gate, which
    // spreads the stack for a pointer that moved anywhere, and its resume never collapses it.
    pauseOnPageIdle: false,
    // Alt+T is the terminal's (readline transposes words), and Ark's hotkey focuses the
    // stack; four modifiers are not typed by chance.
    hotkey: ["altKey", "ctrlKey", "metaKey", "shiftKey", "KeyT"],
    // Where it sits is the CSS's (--toast-top, --toast-right).
    offsets: {
      top: "var(--toast-top, 7px)",
      right: "var(--toast-right, 12px)",
      left: "0px",
      bottom: "0px",
    },
  })
  const arrival = createArrival()
  const region: { current: HTMLElement | null } = { current: null }
  let overPill = false
  // Whether the stack is really under the pointer or holds focus.
  const onStack = (): boolean => {
    try {
      return region.current?.matches(":hover, :focus-within") ?? false
    } catch {
      return false
    }
  }
  // Whether the pointer (or focus) has paused the stack. Zag pauses and spreads on every
  // mouse event over it, one a browser sends for a pointer resting where a toast has
  // appeared included; they get through only after the pointer has really moved (see
  // `createArrival`). Spreading is asked for when the pause begins, for Zag asks for it only
  // as the pointer enters from rest, and the entering one may be the blocked.
  let engaged = false
  const release = (): void => {
    if (!engaged) return
    engaged = false
    overPill = false
    arrival.reset()
    store.resume()
  }
  // The pause and the spread end once nothing holds the stack, neither the pointer nor focus.
  const settle = (): void => {
    if (!engaged || onStack()) return
    release()
    store.collapse()
  }
  const gated: typeof store = {
    ...store,
    pause: (id) => {
      if (id !== undefined) return store.pause(id)
      if (!engaged) {
        if (overPill || !arrival.arrived()) {
          // Zag 1.47 spreads the stack on the mouse event itself (its group machine goes to
          // `stack`), not by asking the store, so the refusal puts the stack back.
          store.collapse()
          return
        }
        engaged = true
        store.expand()
      }
      store.pause()
    },
    expand: () => {
      if (engaged) store.expand()
    },
    resume: (id) => {
      if (id !== undefined) return store.resume(id)
      engaged = false
      arrival.reset()
      store.resume()
    },
  }

  let serial = 0
  let order: readonly string[] = []
  let entries: ReadonlyMap<string, Entry<T>> = new Map()
  let left: ReadonlyMap<string, number> = new Map()
  const current = new Map<string, string>()
  const listeners = new Set<() => void>()
  let moved: ReadonlyMap<string, number> = new Map()
  let snapshot: Snapshot<T> = { order, entries, left, moved }
  const emit = (): void => {
    const places = new Map(moved)
    for (const [rank, id] of order.entries())
      if (snapshot.order.indexOf(id) !== rank) places.set(id, performance.now())
    moved = places
    snapshot = { order, entries, left, moved }
    // A toast closed or clicked away from under the pointer sends no leave, and the stack
    // that empties is no longer held.
    if (order.length === 0) release()
    // The pill that counts the rest is gone once there is nothing to count, and sends no
    // leave as it goes.
    if (order.length <= shownToasts) overPill = false
    listeners.forEach((listener) => listener())
  }
  // Takes a toast out of the standing order, keeping where it stood while it leaves.
  const retire = (id: string): void => {
    const rank = order.indexOf(id)
    if (rank >= 0) left = new Map(left).set(id, rank)
    order = order.filter((each) => each !== id)
    for (const [key, standingId] of current) if (standingId === id) current.delete(key)
  }
  const forget = (id: string): void => {
    retire(id)
    const next = new Map(entries)
    next.delete(id)
    entries = next
    const gone = new Map(left)
    gone.delete(id)
    left = gone
    const placed = new Map(moved)
    placed.delete(id)
    moved = placed
  }

  // Focus, kept where it was: a toast is no place to leave it.
  let returnTo: HTMLElement | null = null
  let inside = false
  const focus: Toasts<T>["view"]["focus"] = {
    into: () => {
      if (engaged) return
      engaged = true
      store.expand()
      store.pause()
    },
    out: () => {
      // Once focus has settled: it may only have moved from one toast to its button.
      requestAnimationFrame(settle)
    },
    enter: (from) => {
      if (inside) return
      inside = true
      returnTo =
        from instanceof HTMLElement && !region.current?.contains(from) && from !== document.body
          ? from
          : null
    },
    leave: (to) => {
      if (!(to instanceof Element) || region.current?.contains(to)) return
      // Focus went somewhere on purpose: it is not ours to take back.
      inside = false
      returnTo = null
    },
    restore: () => {
      const active = document.activeElement
      const here = !active || active === document.body || region.current?.contains(active)
      inside = false
      if (here && returnTo?.isConnected) returnTo.focus({ preventScroll: true })
      returnTo = null
      settle()
    },
    recover: () => {
      if (inside && document.activeElement === document.body) focus.restore()
      // A toast removed with focus on it sends no blur.
      else settle()
    },
  }

  const toasts: Toasts<T> = {
    show: (key, data) => {
      // One that lands as the pointer is no longer on the stack doesn't join its pause.
      if (engaged && !onStack()) release()
      const previous = current.get(key)
      if (previous !== undefined) {
        // It leaves as the new one lands. (`remove` would skip Ark's cleanup of its height.)
        store.dismiss(previous)
        retire(previous)
      }
      const id = `${key}#${++serial}`
      arrival.reset()
      entries = new Map(entries).set(id, {
        key,
        data,
        landedAt: performance.now(),
        replaced: previous !== undefined,
      })
      order = [id, ...order]
      current.set(key, id)
      emit()
      store.create({
        id,
        onStatusChange: ({ status }: ToastStatusChangeDetails) => {
          if (status === "visible") return
          retire(id)
          if (status === "unmounted") forget(id)
          emit()
        },
      })
      // One that lands while the pointer holds the stack joins the spread list and the pause.
      if (engaged) {
        store.expand()
        requestAnimationFrame(() => engaged && store.pause(id))
      }
    },
    close: (key) => {
      const id = current.get(key)
      if (id !== undefined) store.dismiss(id)
    },
    clear: () => {
      overPill = false
      store.dismiss()
    },
    view: {
      toaster: gated,
      duration,
      subscribe: (listener) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
      },
      snapshot: () => snapshot,
      arrival,
      region,
      attach: (element) => {
        region.current = element
      },
      pill: {
        enter: () => {
          overPill = true
        },
        leave: () => {
          overPill = false
        },
      },
      hold: (hold) => {
        if (hold) store.pause()
        else if (!engaged) store.resume()
      },
      focus,
    },
  }
  return toasts
}

// Tells whoever reads the event next that its focus came from, or went to, nothing.
const unrelated = (event: FocusEvent): void => {
  Object.defineProperty(event, "relatedTarget", { value: null })
}

const defaultMore = (count: number): string => `+${count} more`
const defaultSpread = (count: number): string => `${count} more`

type ItemProps<T> = {
  readonly entry: Entry<T>
  readonly rank: number
  // How many show: the rest stand hidden, counted.
  readonly shown: number
  // Whether it is a banner: one at a time, swiped up to go.
  readonly banner: boolean
  // When it last took another place in the stack.
  readonly movedAt: number
  readonly more: number
  readonly toasts: Toasts<T>
  readonly children: (data: T) => ReactNode
  readonly onSelect: (data: T, via: { readonly keyboard: boolean }) => void
  readonly onMore: () => void
  readonly moreLabel: (count: number) => string
  readonly spreadLabel: (count: number) => string
}

// One toast: Ark's root with the caller's content, its close button, countdown and pills.
const ToastItem = <T,>({
  entry,
  rank,
  shown,
  banner,
  movedAt,
  more,
  toasts,
  children,
  onSelect,
  onMore,
  moreLabel,
  spreadLabel,
}: ItemProps<T>): React.JSX.Element => {
  const { duration, focus, pill, region } = toasts.view
  // A toast that goes with focus on it gives it back, once it is gone.
  useLayoutEffect(
    () => () => {
      if (region.current?.contains(document.activeElement)) queueMicrotask(focus.recover)
    },
    [focus, region],
  )
  // What `onSelect` takes the person to takes focus itself; the toast gives none back.
  const select = (keyboard: boolean): void => {
    onSelect(entry.data, { keyboard })
    toasts.close(entry.key)
  }
  const pressed = (): void => {
    onMore()
    toasts.clear()
  }
  // A finger swiping the banner up: where it went down, how far up it has gone and how fast.
  const swipe = useRef<{
    id: number
    start: number
    travel: number
    at: number
    speed: number
  } | null>(null)
  // When the last swipe let go, so the click it may still bring does nothing.
  const swipedAt = useRef(Number.NEGATIVE_INFINITY)
  const root = useRef<HTMLDivElement>(null)
  // Where it stands now, which a toast landing in front changes under the finger.
  const ranked = useRef(rank)
  // Lets go of the finger's swipe, the toast back in its place.
  const drop = (element: HTMLElement | null): void => {
    swipe.current = null
    if (!element) return
    delete element.dataset.dragging
    element.style.removeProperty("--_drag")
  }
  useLayoutEffect(() => {
    ranked.current = rank
    // The finger's toast moved back as another came: the swipe is the front one's no more.
    if (rank === 0 || !swipe.current) return
    swipe.current = null
    const element = root.current
    if (!element) return
    delete element.dataset.dragging
    element.style.removeProperty("--_drag")
  }, [rank])
  const letGo = (event: React.PointerEvent<HTMLDivElement>, cancelled: boolean): void => {
    const held = swipe.current
    if (!held || held.id !== event.pointerId) return
    const element = event.currentTarget
    if (held.travel > tapSlop) swipedAt.current = performance.now()
    const still = event.timeStamp - held.at > flickHoldMs
    const flicked = !still && held.speed > flickSpeed && held.travel > flickTravel
    const front = ranked.current === 0 && element.getAttribute("data-state") === "open"
    const away = !cancelled && front && (held.travel > element.offsetHeight * swipeShare || flicked)
    if (!away) return drop(element)
    swipe.current = null
    delete element.dataset.dragging
    // It leaves from where the finger left it.
    toasts.close(entry.key)
  }
  return (
    <Toast.Root
      className="toast floating"
      role="group"
      aria-atomic="false"
      data-rank={rank}
      data-beyond={rank >= shown ? "" : undefined}
      data-replaced={entry.replaced ? "" : undefined}
      style={{ "--_life": `${duration}ms`, "--_rank": rank } as React.CSSProperties}
      // A pointer press takes no focus from where the person is typing.
      onMouseDown={(event) => event.preventDefault()}
      ref={root}
      onPointerDown={(event) => {
        if (!banner || event.pointerType === "mouse" || swipe.current) return
        if ((event.target as Element).closest("button")) return
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
          // A pointer the browser no longer tracks: the swipe goes on without capture.
        }
        swipe.current = {
          id: event.pointerId,
          start: event.clientY,
          travel: 0,
          at: event.timeStamp,
          speed: 0,
        }
      }}
      onPointerMove={(event) => {
        const held = swipe.current
        if (!held || held.id !== event.pointerId) return
        const travel = Math.max(0, held.start - event.clientY)
        const elapsed = Math.max(1, event.timeStamp - held.at)
        swipe.current = {
          ...held,
          travel,
          at: event.timeStamp,
          speed: (travel - held.travel) / elapsed,
        }
        const element = event.currentTarget
        element.dataset.dragging = ""
        element.style.setProperty("--_drag", `${-travel}px`)
      }}
      onPointerUp={(event) => letGo(event, false)}
      onPointerCancel={(event) => letGo(event, true)}
      onClickCapture={(event) => {
        const target = event.target as Element
        if (performance.now() - swipedAt.current < swipeClickMs) {
          event.stopPropagation()
          event.preventDefault()
          return
        }
        // One that is leaving, its ghost layer, or one a moment old at its place does nothing,
        // whatever it was aimed at.
        if (
          event.currentTarget.getAttribute("data-state") !== "open" ||
          target.closest("[data-ghost]") ||
          ignoresClick(Math.max(entry.landedAt, movedAt), performance.now())
        ) {
          event.stopPropagation()
          event.preventDefault()
        }
      }}
      onClick={(event) => {
        // Its close button and pills act for themselves.
        if ((event.target as Element).closest("button")) return
        select(event.detail === 0)
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") queueMicrotask(focus.restore)
        if (event.target !== event.currentTarget) return
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault()
          select(true)
        }
      }}
    >
      {children(entry.data)}
      <Toast.CloseTrigger
        className="toast-close"
        onClick={(event) => {
          if (event.detail === 0) focus.restore()
        }}
      >
        <X size={13} strokeWidth={2} />
      </Toast.CloseTrigger>
      <span className="toast-countdown" aria-hidden="true" />
      {banner ? <span className="toast-grab" aria-hidden="true" /> : null}
      {more > 0 && rank === 0 ? (
        <button
          type="button"
          className="toast-more"
          data-pose="rest"
          onPointerEnter={pill.enter}
          onPointerLeave={pill.leave}
          onClick={pressed}
        >
          {moreLabel(more)}
        </button>
      ) : null}
      {more > 0 && !banner && rank === shown - 1 ? (
        <button type="button" className="toast-more" data-pose="spread" onClick={pressed}>
          {spreadLabel(more)}
          <ChevronRight size={11} strokeWidth={2} />
        </button>
      ) : null}
    </Toast.Root>
  )
}

// The stack's place and look are the toast recipe's (toast.css). `children` draws one
// toast's content; a click on a toast (after the guard) or Enter on it calls `onSelect` and
// takes it away; the pill that counts the rest calls `onMore`.
export const ToastRegion = <T,>({
  toasts,
  label,
  children,
  onSelect,
  onMore,
  moreLabel = defaultMore,
  spreadLabel = defaultSpread,
  banner = false,
}: {
  readonly toasts: Toasts<T>
  // What a screen reader calls the region.
  readonly label: string
  readonly children: (data: T) => ReactNode
  // `via.keyboard` says it was chosen with a key.
  readonly onSelect: (data: T, via: { readonly keyboard: boolean }) => void
  readonly onMore: () => void
  readonly moreLabel?: (count: number) => string
  readonly spreadLabel?: (count: number) => string
  // A phone's banner: one toast at a time over the top of the screen, the rest counted, swiped
  // up to put it away (toast.css, `.toasts[data-banner]`).
  readonly banner?: boolean
}): React.JSX.Element => {
  const { toaster, subscribe, snapshot, arrival, hold, attach, focus } = toasts.view
  const { order, entries, left, moved } = useSyncExternalStore(subscribe, snapshot)
  const shown = banner ? shownInBanner : shownToasts
  const more = moreOf(order.length, shown)
  useEffect(() => {
    const travel = (event: MouseEvent): void =>
      arrival.moved({ x: event.movementX, y: event.movementY })
    // Before Zag's own handlers, which are React's, at the root.
    document.addEventListener("mousemove", travel, { capture: true })
    // A hidden page holds the timers, without spreading the stack.
    const visibility = (): void => hold(document.hidden)
    document.addEventListener("visibilitychange", visibility)
    return () => {
      document.removeEventListener("mousemove", travel, { capture: true })
      document.removeEventListener("visibilitychange", visibility)
    }
  }, [arrival, hold])
  return (
    <div className="toast-layer" ref={(element) => attach(element)}>
      <Toaster
        toaster={toaster}
        label={label}
        aria-label={label}
        // Each toast is announced once as it arrives, not again as its text changes.
        aria-relevant="additions"
        className="toasts"
        data-banner={banner ? "" : undefined}
        // Focus is the stack's own to follow: Zag takes it back to where it came from when
        // it leaves, even for another field the person chose. Its handlers, which React builds
        // from the native event once these have run, are told nothing came from anywhere.
        // The page's own listeners still hear the event, with no relatedTarget either.
        onFocusCapture={(event) => {
          focus.enter(event.relatedTarget)
          focus.into()
          unrelated(event.nativeEvent)
        }}
        onBlurCapture={(event) => {
          focus.leave(event.relatedTarget)
          focus.out()
          unrelated(event.nativeEvent)
        }}
      >
        {(toast: ToastOptions) => {
          const id = toast.id
          const entry = id === undefined ? undefined : entries.get(id)
          if (id === undefined || !entry) return null
          const at = order.indexOf(id)
          return (
            <ToastItem
              entry={entry}
              rank={at >= 0 ? at : (left.get(id) ?? 0)}
              shown={shown}
              banner={banner}
              movedAt={moved.get(id) ?? entry.landedAt}
              more={more}
              toasts={toasts}
              onSelect={onSelect}
              onMore={onMore}
              moreLabel={moreLabel}
              spreadLabel={spreadLabel}
            >
              {children}
            </ToastItem>
          )
        }}
      </Toaster>
    </div>
  )
}
