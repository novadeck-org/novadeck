import { HoverCard as ArkHoverCard } from "@ark-ui/react/hover-card"
import { Portal } from "@ark-ui/react/portal"
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react"

import { useRestingPointer } from "./resting-pointer"
import { useShown } from "./shown"

export type HoverCardProps = {
  readonly trigger: ReactElement
  readonly children: ReactNode
  readonly className?: string
  // Told when the peek opens and when it closes.
  readonly onOpenChange?: (open: boolean) => void
}

// Whether a menu is open anywhere; a peek stays out of its way.
const menuOpen = (): boolean =>
  document.querySelector('[data-scope="menu"][data-part="content"][data-state="open"]') !== null

// The peek showing now. It lingers after the pointer leaves, so the next one to open
// closes it, as tooltips hand over to each other, rather than stacking on it.
let showing: { readonly owner: object; readonly close: () => void } | undefined

// How long the pointer rests on a trigger before its peek opens, and how long it lingers
// once the pointer has left both, so a pointer that slips off doesn't lose it.
const restDelay = 250
const closeDelay = 375

// A peek above its trigger, for the pointer: it opens once the pointer rests on the
// trigger and stays while the pointer is on either, so what's in it can be clicked. Focus
// doesn't open it, so give the trigger another way to what the peek offers, such as a
// menu. Pressing the right button closes it before a context menu opens, and it doesn't
// open over a menu.
export const HoverCard = ({
  trigger,
  children,
  className,
  onOpenChange,
}: HoverCardProps): React.JSX.Element => {
  const [open, show] = useState(false)
  const [owner] = useState(() => ({}))
  // The latest, so a peek closed by the next one, or by its trigger going out of sight,
  // tells what its owner gives it now, not what it gave when the peek opened.
  const told = useRef(onOpenChange)
  useEffect(() => {
    told.current = onOpenChange
  })
  const setOpen = (next: boolean): void => {
    if (next === open) return
    if (next) {
      if (showing?.owner !== owner) showing?.close()
      showing = {
        owner,
        close: () => {
          show(false)
          told.current?.(false)
        },
      }
    } else if (showing?.owner === owner) showing = undefined
    show(next)
    onOpenChange?.(next)
  }
  useEffect(
    () => () => {
      if (showing?.owner === owner) showing = undefined
    },
    [owner],
  )
  // Its trigger going out of sight takes the peek with it, and one about to open stays shut.
  const shown = useShown()
  const onScreen = useRef(shown)
  useEffect(() => {
    onScreen.current = shown
    if (shown || showing?.owner !== owner) return
    showing.close()
    showing = undefined
  }, [shown, owner])
  const resting = useRestingPointer(restDelay, () => {
    if (onScreen.current && !menuOpen()) setOpen(true)
  })
  return (
    <ArkHoverCard.Root
      open={open}
      // Resting opens it; Ark only keeps it open, as the pointer moves onto the peek.
      onOpenChange={({ open: next }) => setOpen(next && open)}
      openDelay={restDelay}
      closeDelay={closeDelay}
      positioning={{ placement: "top-start", strategy: "fixed", gutter: 8, overflowPadding: 12 }}
      lazyMount
      unmountOnExit
    >
      <ArkHoverCard.Trigger
        asChild
        onPointerMove={resting.handlers.onPointerMove}
        onPointerLeave={resting.handlers.onPointerLeave}
        // The right button, or Control with the left on a Mac, asks for the context menu.
        onPointerDown={(event) => {
          resting.handlers.onPointerDown()
          if (event.button === 2 || (event.button === 0 && event.ctrlKey)) setOpen(false)
        }}
      >
        {trigger}
      </ArkHoverCard.Trigger>
      <Portal>
        <ArkHoverCard.Positioner className="z-40">
          <ArkHoverCard.Content
            className={`floating peek z-40 max-h-(--available-height) overflow-y-auto ${className ?? ""}`}
          >
            {children}
          </ArkHoverCard.Content>
        </ArkHoverCard.Positioner>
      </Portal>
    </ArkHoverCard.Root>
  )
}
