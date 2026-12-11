import { Portal } from "@ark-ui/react/portal"
import { Tooltip as ArkTooltip } from "@ark-ui/react/tooltip"
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from "react"

import { useRestingPointer } from "./resting-pointer"
import { useShown } from "./shown"

export type TooltipProps = {
  readonly content: ReactNode
  readonly children: ReactElement<{ id?: string }>
  readonly disabled?: boolean
  // Under its trigger, or beside it, as a sidebar's rows want so it covers none of them.
  readonly placement?: "bottom" | "right-start"
}

// How long the pointer rests on a trigger before its tooltip opens, and how long it
// lingers once the pointer leaves, so a pointer that slips off doesn't lose it.
const restDelay = 400
const closeDelay = 375

// A tooltip by its trigger: it opens once the pointer rests there, or at once for
// keyboard focus, and closes a moment after the pointer moves anywhere else, as the focus
// moves, or as it's pressed.
// Its text keeps the lines it's given.
export const Tooltip = ({
  content,
  children,
  disabled,
  placement = "bottom",
}: TooltipProps): React.JSX.Element => {
  const [open, setOpen] = useState(false)
  // Its trigger going out of sight takes the tooltip with it, and one about to open
  // stays shut.
  const shown = useShown()
  if (!shown && open) setOpen(false)
  const onScreen = useRef(shown)
  useEffect(() => {
    onScreen.current = shown
  }, [shown])
  const resting = useRestingPointer(restDelay, () => {
    if (onScreen.current && !disabled) setOpen(true)
  })
  const trigger = useRef<HTMLButtonElement | null>(null)
  // Ark closes it as the pointer leaves the trigger, but one keyboard focus opened has no
  // pointer on it to leave, so it stayed while the person went on with the mouse; and a
  // leave the system loses would hold one the pointer opened. Any move elsewhere counts.
  const left = useRef(resting.handlers.onPointerLeave)
  useEffect(() => {
    left.current = resting.handlers.onPointerLeave
  })
  useEffect(() => {
    if (!open) return undefined
    let closing: ReturnType<typeof setTimeout> | undefined
    const away = (): void => {
      if (closing !== undefined) return
      left.current()
      closing = setTimeout(() => setOpen(false), closeDelay)
    }
    // A trigger that hides its element from the ref can't tell a move on it from one
    // elsewhere, so it keeps Ark's leave alone.
    const moved = (event: PointerEvent): void => {
      if (event.pointerType === "touch" || !trigger.current) return
      if (event.target instanceof Node && trigger.current.contains(event.target)) return
      away()
    }
    // Out of the window, where no move comes back to tell.
    const out = (event: PointerEvent): void => {
      if (event.pointerType !== "touch" && event.relatedTarget === null) away()
    }
    document.addEventListener("pointermove", moved, { capture: true, passive: true })
    document.addEventListener("pointerout", out, { capture: true, passive: true })
    return () => {
      document.removeEventListener("pointermove", moved, { capture: true })
      document.removeEventListener("pointerout", out, { capture: true })
      clearTimeout(closing)
    }
  }, [open])
  return (
    <ArkTooltip.Root
      disabled={disabled}
      ids={children.props.id ? { trigger: children.props.id } : undefined}
      open={open && shown && !disabled}
      // The pointer opens it by resting, not by Ark's delay; keyboard focus still does.
      onOpenChange={({ open: next }) => {
        if (!next || !resting.over()) setOpen(next)
      }}
      openDelay={restDelay}
      closeDelay={closeDelay}
      positioning={{ placement, gutter: 6, strategy: "fixed" }}
      lazyMount
      unmountOnExit
    >
      <ArkTooltip.Trigger
        asChild
        ref={trigger}
        {...resting.handlers}
        // Ark would open it on its own as the pointer moves, at once while another
        // tooltip shows; only resting opens it, so Ark never sees the pointer hover. A
        // move with a button held is a drag's, which a sortable trigger needs whole.
        onPointerMoveCapture={(event) => {
          if (event.buttons === 0) event.preventDefault()
        }}
        onPointerOverCapture={(event) => {
          if (event.buttons === 0) event.preventDefault()
        }}
      >
        {children}
      </ArkTooltip.Trigger>
      <Portal>
        <ArkTooltip.Positioner className="z-50">
          <ArkTooltip.Content className="floating z-50 max-w-64 px-2 py-1.5 text-control whitespace-pre-line">
            {content}
          </ArkTooltip.Content>
        </ArkTooltip.Positioner>
      </Portal>
    </ArkTooltip.Root>
  )
}
