import { Dialog as ArkDialog } from "@ark-ui/react/dialog"
import { Portal } from "@ark-ui/react/portal"
import type { ReactNode, RefObject } from "react"

import { useOverflow } from "./overflow"

export type DialogProps = {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly onExitComplete?: (() => void) | undefined
  readonly label: string
  readonly children: ReactNode
  readonly className?: string
  readonly backdropClassName?: string
  readonly positionerClassName?: string
  readonly initialFocusEl?: () => HTMLElement | null
  readonly finalFocusEl?: () => HTMLElement | null
  readonly contentRef?: RefObject<HTMLDivElement | null>
  readonly modal?: boolean
  // "alertdialog" for a confirmation: outside clicks do not dismiss it unless
  // allowed here. Set the first focus with initialFocusEl.
  readonly role?: "dialog" | "alertdialog"
  readonly closeOnInteractOutside?: boolean
  // False for a dialog only its own button closes.
  readonly closeOnEscape?: boolean
  // Called on Escape before the dialog closes; preventing its default keeps the dialog open, as
  // for Escape taking something away inside it first.
  readonly onEscapeKeyDown?: (event: KeyboardEvent) => void
}

// Parts that name and describe a dialog; Ark wires their ids.
export const DialogTitle = ArkDialog.Title
export const DialogDescription = ArkDialog.Description

/**
 * What a dialog padded `p-5` says between its title and its answers. In a dialog with a
 * `max-height` it scrolls once it doesn't fit, by the keyboard too, so both stay in sight. It
 * reaches the dialog's edges, so no focus ring in it is cut.
 */
export const DialogBody = ({
  label,
  spacing = "-my-1 gap-2 py-1",
  children,
}: {
  // Names it while it scrolls, as it is a Tab stop then.
  readonly label: string
  // Its margins, gap and padding up and down.
  readonly spacing?: string
  readonly children: ReactNode
}): React.JSX.Element => {
  const [setBody, scrolls] = useOverflow()
  return (
    <div
      ref={setBody}
      className={`-mx-5 flex min-h-0 flex-col overflow-y-auto px-5 *:shrink-0 empty:hidden ${spacing}`}
      {...(scrolls ? { role: "group", "aria-label": label, tabIndex: 0 } : {})}
    >
      {children}
    </div>
  )
}

export const Dialog = ({
  open,
  onOpenChange,
  onExitComplete,
  label,
  children,
  className,
  backdropClassName,
  positionerClassName,
  initialFocusEl,
  finalFocusEl,
  contentRef,
  modal = true,
  role = "dialog",
  closeOnInteractOutside,
  closeOnEscape,
  onEscapeKeyDown,
}: DialogProps): React.JSX.Element => (
  <ArkDialog.Root
    open={open}
    role={role}
    {...(closeOnInteractOutside === undefined ? {} : { closeOnInteractOutside })}
    {...(closeOnEscape === undefined ? {} : { closeOnEscape })}
    {...(onEscapeKeyDown === undefined ? {} : { onEscapeKeyDown })}
    onOpenChange={(details) => onOpenChange(details.open)}
    aria-label={label}
    onExitComplete={onExitComplete}
    initialFocusEl={initialFocusEl}
    finalFocusEl={finalFocusEl}
    modal={modal}
    onFocusOutside={(event) => {
      // A modal keeps focus inside, including while another dialog restores its opener.
      if (modal) event.preventDefault()
    }}
    restoreFocus
    lazyMount
    unmountOnExit
  >
    <Portal>
      <ArkDialog.Backdrop className={backdropClassName} />
      <ArkDialog.Positioner className={positionerClassName}>
        <ArkDialog.Content ref={contentRef} className={className} inert={!open} aria-hidden={!open}>
          {children}
        </ArkDialog.Content>
      </ArkDialog.Positioner>
    </Portal>
  </ArkDialog.Root>
)
