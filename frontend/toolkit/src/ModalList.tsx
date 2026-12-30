import type { ReactNode } from "react"

import { useOverflow } from "./overflow"

/**
 * What a dialog lists, however much there is of it, in a well that scrolls once it is long
 * (`.modal-list` in surface.css), by the keyboard too.
 */
export const ModalList = ({
  label,
  className,
  children,
}: {
  readonly label: string
  readonly className?: string
  readonly children: ReactNode
}): React.JSX.Element => {
  const [setList, scrolls] = useOverflow()
  return (
    <ul
      ref={setList}
      className={`modal-list ${className ?? ""}`}
      aria-label={label}
      tabIndex={scrolls ? 0 : undefined}
    >
      {children}
    </ul>
  )
}
