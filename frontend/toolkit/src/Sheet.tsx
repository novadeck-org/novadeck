import { Popover as ArkPopover, usePopoverContext } from "@ark-ui/react/popover"
import { Portal } from "@ark-ui/react/portal"
import { useLayoutEffect, useMemo, useRef, type ReactNode, type RefObject } from "react"

/** A box in the viewport, in CSS pixels. */
export type SheetBounds = {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export type SheetProps = {
  readonly label: string
  readonly open: boolean
  // Where its anchor is now, read each time the sheet places itself: an element, or a box of the
  // viewport's, in CSS pixels, as a row's width at the height of a mark in it.
  readonly anchor: () => HTMLElement | SheetBounds | null
  // What it stays within: the area it slides along to fit, an element's box or a box of the
  // viewport's, in CSS pixels.
  readonly boundary: () => HTMLElement | SheetBounds | null
  // What the anchor is: the sheet starts over, and places itself anew, when it changes.
  readonly anchorKey: string
  // Where the anchor stands among what is around it: the sheet moves to it, as it is, when
  // that changes, as when its row moves in a list.
  readonly placeKey?: string
  // A click or focus outside the sheet; `preventDefault()` keeps it open.
  readonly onInteractOutside: (event: {
    readonly target: EventTarget | null
    readonly preventDefault: () => void
  }) => void
  // The sheet asks to close, as a click outside it does.
  readonly onDismiss: () => void
  // A key pressed anywhere in the sheet, its own surface too: Escape and Tab are the owner's.
  readonly onKeyDown?: ((event: React.KeyboardEvent<HTMLDivElement>) => void) | undefined
  readonly children: ReactNode
  readonly className?: string
}

// A card that opens beside an element of the page and points at it with an arrow, as a
// popover does, but with no trigger of its own: the page says what it is anchored to. It
// is not modal and takes no focus; its owner closes it (Esc and its close button are the
// owner's), or a click outside does, unless the owner vetoes that.
export const Sheet = ({
  label,
  open,
  anchor,
  boundary,
  anchorKey,
  placeKey,
  onInteractOutside,
  onDismiss,
  onKeyDown,
  children,
  className,
}: SheetProps): React.JSX.Element => {
  // What the placement reads, as of the last commit: it reads them again at every
  // placement, as the page scrolls or resizes.
  const reads = useRef({ anchor, boundary })
  useLayoutEffect(() => {
    reads.current = { anchor, boundary }
  })
  return (
    <Placed
      // A sheet placed for one anchor is placed again, from nothing, for the next: where
      // the last anchor was counts for nothing.
      key={anchorKey}
      label={label}
      open={open}
      reads={reads}
      placeKey={placeKey}
      onInteractOutside={onInteractOutside}
      onDismiss={onDismiss}
      onKeyDown={onKeyDown}
      className={className}
    >
      {children}
    </Placed>
  )
}

// The anchor's box moved up or down only as far as it takes to stand within the boundary, as
// the boundary's top or bottom edge; a box within it, or no boundary, is as it is.
const within = (rect: SheetBounds, boundary: HTMLElement | SheetBounds | null): SheetBounds => {
  const box = boundary instanceof HTMLElement ? boundary.getBoundingClientRect() : boundary
  const { x, width, height } = rect
  if (!box) return { x, y: rect.y, width, height }
  const top = box.y
  const bottom = Math.max(top, box.y + box.height - height)
  return { x, y: Math.min(Math.max(rect.y, top), bottom), width, height }
}

// The sheet as placed for one anchor.
const Placed = ({
  label,
  open,
  reads,
  placeKey,
  onInteractOutside,
  onDismiss,
  onKeyDown,
  children,
  className,
}: Pick<
  SheetProps,
  "label" | "open" | "onInteractOutside" | "onDismiss" | "onKeyDown" | "children"
> & {
  readonly reads: RefObject<Pick<SheetProps, "anchor" | "boundary">>
  readonly placeKey: string | undefined
  readonly className: string | undefined
}): React.JSX.Element => {
  const last = useRef<SheetBounds | null>(null)
  const positioning = useMemo(
    () => ({
      placement: "right-start" as const,
      strategy: "fixed" as const,
      // 8 px from the anchor, so a sheet beside a sidebar's row starts over its gutter.
      gutter: 8,
      offset: { mainAxis: 8, crossAxis: -12 },
      overflowPadding: 12,
      flip: false,
      fitViewport: true,
      boundary: () => reads.current.boundary() ?? document.body,
      // Where the anchor last was, where it has gone: the sheet stays put. An anchor scrolled
      // past the boundary's edge stands at that edge, so the sheet stays whole within it
      // rather than following its row off the page.
      getAnchorRect: () => {
        const anchor = reads.current.anchor()
        const rect = anchor instanceof HTMLElement ? anchor.getBoundingClientRect() : anchor
        if (rect) last.current = rect
        return last.current && within(last.current, reads.current.boundary())
      },
    }),
    [reads],
  )
  return (
    <ArkPopover.Root
      open={open}
      onOpenChange={({ open: next }) => {
        if (!next) onDismiss()
      }}
      modal={false}
      autoFocus={false}
      restoreFocus={false}
      closeOnEscape={false}
      onInteractOutside={(event) =>
        onInteractOutside({
          target: event.detail.target ?? null,
          preventDefault: () => event.preventDefault(),
        })
      }
      positioning={positioning}
      lazyMount
      unmountOnExit
    >
      <Replaced placeKey={placeKey} />
      <ArkPopover.Anchor asChild>
        <span className="absolute size-0" aria-hidden="true" />
      </ArkPopover.Anchor>
      <Portal>
        <ArkPopover.Positioner className="z-40">
          <ArkPopover.Content
            aria-label={label}
            className={`sheet ${className ?? ""}`}
            {...(onKeyDown && { onKeyDown })}
          >
            <ArkPopover.Arrow className="sheet-arrow">
              <ArkPopover.ArrowTip />
            </ArkPopover.Arrow>
            {children}
          </ArkPopover.Content>
        </ArkPopover.Positioner>
      </Portal>
    </ArkPopover.Root>
  )
}

// Places the sheet again when its anchor has moved, after the move is on the page.
const Replaced = ({ placeKey }: { placeKey: string | undefined }): null => {
  const { reposition } = usePopoverContext()
  const placed = useRef(placeKey)
  useLayoutEffect(() => {
    if (placed.current === placeKey) return
    placed.current = placeKey
    reposition()
  }, [placeKey, reposition])
  return null
}
