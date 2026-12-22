import type { MachineTunnel, TunnelView } from "@novadeck/core/machine-links"
import { Dialog, DialogTitle } from "@novadeck/toolkit/Dialog"
import { X } from "lucide-react"
import { useEffect, useRef, useState, type ReactNode } from "react"

import { addonNoteClasses } from "./addon-parts"
import { CopyCommand } from "./CopyCommand"
import { machineActionClasses } from "./settings"
import {
  canPair,
  leftText,
  pairingWarning,
  promiseText,
  relayName,
  tunnelHostNote,
  tunnelPrivacyNote,
  tunnelStatusText,
} from "./tunnel-words"
import { TunnelQr } from "./TunnelQr"

export const PairDialog = ({
  title,
  close,
  children,
}: {
  readonly title: string
  readonly close: () => void
  readonly children: ReactNode
}): React.JSX.Element => (
  <Dialog
    open
    label={title}
    onOpenChange={(open) => {
      if (!open) close()
    }}
    backdropClassName="overlay fixed inset-0 z-50"
    positionerClassName="fixed inset-0 z-50 flex items-center justify-center p-4"
    className="modal flex max-h-[calc(100dvh-32px)] w-[min(460px,calc(100vw-32px))] flex-col overflow-hidden"
  >
    <header className="modal-header flex shrink-0 items-center justify-between gap-3 px-5 py-3">
      <DialogTitle className="modal-title m-0 text-heading font-medium">{title}</DialogTitle>
      <button
        type="button"
        className={machineActionClasses}
        onClick={close}
        aria-label="Close pairing"
      >
        <X size={16} aria-hidden />
      </button>
    </header>
    <div className="flex min-h-0 flex-col gap-3 overflow-y-auto p-5 text-control wrap-anywhere">
      {children}
    </div>
  </Dialog>
)

type Invite = Awaited<ReturnType<MachineTunnel["invite"]>>
const failureOf = (error: unknown): string =>
  error instanceof Error ? error.message : "Couldn't make a pairing code. Try again."

// Opening a pairing dialog is the only automatic request for relay access. Release that
// request even if Preferences closes during admission or the person leaves a code to expire.
export const PairDevice = ({
  tunnel,
  view,
  host,
  close,
  custom,
  useDefault,
  takeOver,
  forget,
  onFailure,
}: {
  readonly tunnel: MachineTunnel
  readonly view: TunnelView
  readonly host: boolean
  readonly close: () => void
  readonly custom: () => void
  readonly useDefault: () => void
  readonly takeOver: () => void
  readonly forget: () => void
  readonly onFailure: (message: string) => void
}): React.JSX.Element => {
  const [now, setNow] = useState(Date.now)
  const [started, setStarted] = useState(Date.now)
  const [active, setActive] = useState<number | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [code, setCode] = useState<(Invite & { origin: string | null }) | null>(null)
  const [attempt, setAttempt] = useState(0)
  const requested = useRef<{ origin: string | null; phones: number } | null>(null)
  const left = (code?.expiresAt ?? started + 600_000) - now
  const expired = left <= 0
  useEffect(() => {
    if (expired) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [expired])
  useEffect(() => {
    if (expired) return
    let live = true
    tunnel.pairing(true).then(
      () => {
        if (live) setActive(attempt)
      },
      (error: unknown) => {
        if (live) setFailure(failureOf(error))
      },
    )
    return () => {
      live = false
      tunnel.pairing(false).catch((error: unknown) => onFailure(failureOf(error)))
    }
  }, [expired, tunnel, onFailure, attempt])
  const ready = canPair(view)
  useEffect(() => {
    if (active !== attempt || expired || !ready || failure || code || requested.current) return
    const request = { origin: view.origin, phones: view.phones }
    requested.current = request
    tunnel.invite().then(
      (invite) => {
        if (requested.current === request) {
          setNow(Date.now())
          setCode({ ...invite, origin: request.origin })
        }
      },
      (error: unknown) => {
        if (requested.current === request) setFailure(failureOf(error))
      },
    )
  }, [active, ready, expired, failure, code, tunnel, view.origin, view.phones, attempt])
  useEffect(() => {
    const request = requested.current
    if (request && (request.origin !== view.origin || view.phones > request.phones)) close()
  }, [close, view.origin, view.phones])
  useEffect(() => {
    // Losing admission invalidates the invite, even if the relay address stays the same.
    // Ignore any late reply and request a new code once admitted again.
    if (!ready && !expired && requested.current) {
      requested.current = null
      setCode(null)
    }
  }, [ready, expired])
  const renew = (): void => {
    requested.current = null
    setCode(null)
    setFailure(null)
    setStarted(Date.now())
    setNow(Date.now())
    if (expired || active !== attempt) setAttempt((n) => n + 1)
  }
  return (
    <PairDialog title="Pair a device" close={close}>
      {expired ? (
        <span role="status">This code expired.</span>
      ) : failure ? (
        <span className="settings-note" data-tone="danger" role="alert">
          {failure}
        </span>
      ) : code && ready && code.origin === view.origin ? (
        <>
          <div className="flex justify-center">
            <TunnelQr key={code.url} url={code.url} label="QR code to pair a device" />
          </div>
          <div className="text-center leading-5">
            Scan with your phone or open the link on your laptop.
            <div className={addonNoteClasses}>One use. Expires in {leftText(left)}.</div>
          </div>
          <CopyCommand ghost command={code.url} label="Pairing link" wrap />
          <span className={addonNoteClasses}>{pairingWarning}</span>
        </>
      ) : (
        <span role="status">
          {ready
            ? "Making a pairing code…"
            : (tunnelStatusText(view) ?? "Connecting to the relay…")}
        </span>
      )}
      {view.binding === "other" && (
        <button type="button" className={machineActionClasses} onClick={takeOver}>
          Take over
        </button>
      )}
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <span className={addonNoteClasses}>{relayName(view)}</span>
        {!view.phones && view.relay !== null ? (
          <button type="button" className="button link min-h-8 text-control" onClick={useDefault}>
            Use Novadeck's relay
          </button>
        ) : null}
        {(!view.phones || view.relay !== null) && (
          <button type="button" className="button link min-h-8 text-control" onClick={custom}>
            {view.relay === null ? "Use my own relay" : "Edit relay"}
          </button>
        )}
      </div>
      <details className={addonNoteClasses}>
        <summary className="cursor-pointer">How pairing works</summary>
        <p className="mt-2">{promiseText(view.relay)}</p>
        <p>{tunnelPrivacyNote}</p>
        {host && <p>{tunnelHostNote}</p>}
        {view.origin && (
          <button type="button" className={machineActionClasses} onClick={forget}>
            Forget paired devices
          </button>
        )}
      </details>
      {(code || expired || failure) && (
        <div className="flex justify-end">
          <button type="button" className={machineActionClasses} onClick={renew}>
            {failure ? "Try again" : "New code"}
          </button>
        </div>
      )}
    </PairDialog>
  )
}
