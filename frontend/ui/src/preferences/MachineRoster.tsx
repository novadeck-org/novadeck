import type { MachineLinks, MachinePoolView, PoolRunnerRef } from "@novadeck/core/machine-links"
import type { ServerUpdates } from "@novadeck/core/server-update"
import { ConfirmDialog } from "@novadeck/toolkit/ConfirmDialog"
import { Laptop, Monitor, Server } from "lucide-react"
import { createContext, useContext, useMemo, useSyncExternalStore } from "react"

const Kinds = createContext<NonNullable<MachinePoolView["kinds"]>>({})
const empty = { subscribe: () => () => {}, getSnapshot: () => null }

export const MachineIcons = ({
  links,
  servers,
  children,
}: {
  readonly links: MachineLinks
  readonly servers: ServerUpdates | undefined
  readonly children: React.ReactNode
}): React.JSX.Element => {
  const view = useSyncExternalStore(
    links.pool?.subscribe ?? empty.subscribe,
    links.pool?.getSnapshot ?? empty.getSnapshot,
  )
  const here = useSyncExternalStore(
    servers?.here.subscribe ?? empty.subscribe,
    servers?.here.getSnapshot ?? empty.getSnapshot,
  )
  const linked = useSyncExternalStore(
    servers?.linked.subscribe ?? empty.subscribe,
    servers?.linked.getSnapshot ?? empty.getSnapshot,
  )
  const kinds = useMemo(() => {
    const known = { ...view?.kinds }
    if (here && view) known[view.self.id] = "server"
    for (const id of Object.keys(linked ?? {})) known[id] = "server"
    return known
  }, [here, linked, view])
  return <Kinds.Provider value={kinds}>{children}</Kinds.Provider>
}

export const MachineIcon = ({
  id,
  className,
}: {
  readonly id: string
  readonly className?: string
}): React.JSX.Element => {
  const kind = useContext(Kinds)[id]
  const Icon = kind === "server" ? Server : kind === "laptop" ? Laptop : Monitor
  return <Icon size={14} className={className} aria-hidden />
}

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
  <ul className="m-0 mt-3 flex flex-col settings-roster p-0">
    {rows.map(({ runner, note, warning, action }) => {
      return (
        <li
          key={runner.id}
          className="settings-row flex min-h-8.5 flex-wrap items-center gap-x-2.5 gap-y-1 px-2.5 py-1.5 text-control"
        >
          <MachineIcon id={runner.id} className="settings-description shrink-0" />
          <span className="min-w-0 wrap-anywhere">{runner.name}</span>
          <span className="settings-description settings-roster-id text-caption" title={runner.id}>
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
      quietActions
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
