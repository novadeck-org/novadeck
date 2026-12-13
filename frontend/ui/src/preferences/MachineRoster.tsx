import type { PoolRunnerRef } from "@novadeck/core/machine-links"
import { ConfirmDialog } from "@novadeck/toolkit/ConfirmDialog"
import { Laptop, Server } from "lucide-react"

// Names may repeat. Keep a piece of the runner id beside each one in every review.
export const MachineRoster = ({
  rows,
}: {
  readonly rows: readonly {
    readonly runner: PoolRunnerRef
    readonly note?: string
    readonly warning?: boolean
    readonly action?: React.ReactNode
  }[]
}): React.JSX.Element => (
  <ul className="m-0 mt-1.5 flex list-none flex-col settings-roster p-0">
    {rows.map(({ runner, note, warning, action }) => {
      const Icon = note === "This computer" ? Laptop : Server
      return (
        <li
          key={runner.id}
          className="settings-row flex min-h-8.5 flex-wrap items-center gap-x-2.5 gap-y-1 px-2.5 py-1.5 text-control"
        >
          <Icon size={14} className="settings-description shrink-0" aria-hidden />
          <span className="min-w-0 wrap-anywhere">{runner.name}</span>
          <span className="settings-description font-mono text-caption" title={runner.id}>
            {runner.id.slice(0, 8)}
          </span>
          <span
            className="settings-note ml-auto text-caption"
            data-tone={warning ? "warning" : undefined}
          >
            {note}
          </span>
          {action}
        </li>
      )
    })}
  </ul>
)

export const MachineDialog = ({
  subject,
  title,
  children,
  confirm,
  onConfirm,
  onCancel,
  busy,
  disabled,
  failure,
}: {
  readonly subject: React.ReactNode
  readonly title: string
  readonly children: React.ReactNode
  readonly confirm: string
  readonly onConfirm: () => void
  readonly onCancel: () => void
  readonly busy: boolean
  readonly disabled?: boolean
  readonly failure?: string | null
}): React.JSX.Element => {
  const content = (
    <div className="max-h-[max(5rem,calc(100dvh-14rem))] overflow-y-auto wrap-anywhere">
      {children}
      {failure && (
        <p
          className="settings-note m-0 mt-2 text-control leading-5"
          data-tone="danger"
          role="alert"
        >
          {failure}
        </p>
      )}
    </div>
  )
  return (
    <ConfirmDialog
      subject={title}
      bar={() => subject}
      title={(question) => question}
      description={() => null}
      body={() => content}
      confirmLabel={confirm}
      confirmDisabled={busy || !!disabled}
      cancelLabel="Cancel"
      onConfirm={onConfirm}
      onCancel={() => {
        if (!busy) onCancel()
      }}
      widthClassName="w-[min(460px,calc(100vw-32px))]"
    />
  )
}
