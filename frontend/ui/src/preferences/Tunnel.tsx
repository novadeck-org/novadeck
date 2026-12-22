import type { MachineTunnel, TunnelChange, TunnelView } from "@novadeck/core/machine-links"
import { ConfirmDialog } from "@novadeck/toolkit/ConfirmDialog"
import { Select } from "@novadeck/toolkit/Select"
import { SubjectBar, SubjectDetail, SubjectName, SubjectSide } from "@novadeck/toolkit/SubjectBar"
import { QrCode, Smartphone } from "lucide-react"
import { useEffect, useState, useSyncExternalStore, type RefObject } from "react"

import { AddonFailure, AddonRow, addonNoteClasses, addonRowClasses } from "./addon-parts"
import { ForgetPhones } from "./ForgetPhones"
import { PairDevice, PairDialog } from "./PairDevice"
import { machineActionClasses, settingsCardClasses } from "./settings"
import {
  canPair,
  forgetDescription,
  forgotText,
  phonesText,
  relayChangeQuestion,
  relayHost,
  relayName,
  relayProblem,
  sameRelay,
  secretProblem,
  takeOverDescription,
  tunnelDescription,
  tunnelLabel,
  tunnelStatusText,
  tunnelTrouble,
} from "./tunnel-words"
// What a failed call tells the person: the runner's own words where it gave some.
const failureOf = (error: unknown): string =>
  error instanceof Error && error.message ? error.message : "Something went wrong. Try again."

const noView = { subscribe: () => () => {}, getSnapshot: () => null }

// The tunnel's view, followed while its section shows: null until read, "none" where the runner
// has no tunnel.
export const useTunnel = (tunnel: MachineTunnel | undefined): TunnelView | "none" | null => {
  useEffect(() => tunnel?.follow(), [tunnel])
  return useSyncExternalStore(
    tunnel?.view.subscribe ?? noView.subscribe,
    tunnel?.view.getSnapshot ?? noView.getSnapshot,
  )
}

// What a confirm asks: a relay change that signs devices out, "Forget paired devices", or taking a
// one-computer relay over.
type Asking =
  | {
      readonly kind: "relay"
      readonly change: TunnelChange
      readonly to: string
      readonly phones: number
    }
  | { readonly kind: "forget"; readonly phones: number }
  | { readonly kind: "take-over"; readonly relay: string }

const RelaySetup = ({
  view,
  apply,
  close,
}: {
  readonly view: TunnelView
  readonly apply: (change: TunnelChange, to: string) => void
  readonly close: () => void
}): React.JSX.Element => {
  const [address, setAddress] = useState(view.relay ?? "")
  const [secret, setSecret] = useState("")
  const [problem, setProblem] = useState<string | null>(null)
  // Nothing typed is no change from Novadeck's relay.
  const changedAddress =
    address.trim() === "" ? view.relay !== null : !sameRelay(address, view.relay)
  const save = (): void => {
    const wrong =
      relayProblem(address) ??
      (secret || !view.secret || changedAddress ? secretProblem(secret) : null)
    // A secret already kept for this relay stays where the person types none.
    if (wrong) return setProblem(wrong)
    setProblem(null)
    const relay = address.trim()
    apply(
      {
        ...(changedAddress && { relay }),
        ...(secret !== "" && { secret }),
      },
      relayHost(relay),
    )
  }
  return (
    <PairDialog title={view.relay === null ? "Use my own relay" : "Edit relay"} close={close}>
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault()
          save()
        }}
      >
        <label className="field flex min-h-8 min-w-0 items-center px-2.5">
          <input
            className="field-input min-w-0 flex-1 text-control"
            aria-label="Your relay's address"
            placeholder="https://relay.example.com"
            spellCheck={false}
            autoComplete="off"
            inputMode="url"
            value={address}
            onChange={(event) => setAddress(event.target.value)}
          />
        </label>
        <label className="field flex min-h-8 min-w-0 items-center px-2.5">
          <input
            className="field-input min-w-0 flex-1 text-control"
            aria-label="Your relay's secret"
            aria-describedby="tunnel-secret-note"
            type="password"
            placeholder={view.secret ? "Saved. Enter a new secret to replace it" : "Relay secret"}
            autoComplete="new-password"
            spellCheck={false}
            value={secret}
            onChange={(event) => setSecret(event.target.value)}
          />
        </label>
        <span id="tunnel-secret-note" className={addonNoteClasses}>
          Novadeck saves the secret on this computer and never displays it again.
        </span>
        {problem && <AddonFailure>{problem}</AddonFailure>}
        <div className="flex justify-end gap-2">
          <button type="button" className="button link min-h-8 px-2 text-control" onClick={close}>
            Cancel
          </button>
          {(changedAddress || secret !== "") && (
            <button type="submit" className={machineActionClasses}>
              Save
            </button>
          )}
        </div>
      </form>
    </PairDialog>
  )
}

const bar = (asking: Asking, view: TunnelView): React.JSX.Element => (
  <SubjectBar>
    <SubjectSide>
      <Smartphone size={14} strokeWidth={1.5} aria-hidden="true" />
      <SubjectName>
        {asking.kind === "take-over"
          ? asking.relay
          : asking.kind === "relay"
            ? asking.to
            : relayName(view)}
      </SubjectName>
    </SubjectSide>
    {asking.kind !== "take-over" && <SubjectDetail end>{phonesText(asking.phones)}</SubjectDetail>}
  </SubjectBar>
)

export const Tunnel = ({
  tunnel,
  view,
  host,
  portalContainer,
}: {
  readonly tunnel: MachineTunnel
  readonly view: TunnelView
  // Whether this is a desktop app's own computer, the host that goes when the app does.
  readonly host: boolean
  readonly portalContainer?: RefObject<HTMLElement | null>
}): React.JSX.Element => {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const [asking, setAsking] = useState<Asking | null>(null)
  const [forgetting, setForgetting] = useState(false)
  const pool = useSyncExternalStore(
    tunnel.pool?.subscribe ?? noView.subscribe,
    tunnel.pool?.getSnapshot ?? noView.getSnapshot,
  )
  const shared = pool?.members.some((member) => member.runner.id !== pool.self.id)
  const [dialog, open] = useState<"pair" | "setup" | null>(null)
  const close = (): void => open(null)
  const forget = (): void => {
    close()
    setFailure(null)
    setDone(null)
    if (shared) setForgetting(true)
    else setAsking({ kind: "forget", phones: view.phones })
  }
  const run = (work: () => Promise<unknown>, after?: (answer: unknown) => void): void => {
    setBusy(true)
    setFailure(null)
    setDone(null)
    work()
      .then(after, (error: unknown) => setFailure(failureOf(error)))
      .finally(() => setBusy(false))
  }
  const changeRelay = (change: TunnelChange): void => {
    run(
      () => tunnel.set(change),
      () => open("pair"),
    )
  }
  const apply = (change: TunnelChange, to: string): void => {
    close()
    if (change.relay !== undefined && !sameRelay(change.relay, view.relay) && view.phones > 0)
      setAsking({ kind: "relay", change, to, phones: view.phones })
    else changeRelay(change)
  }
  const useDefault = (): void => apply({ relay: null, secret: null }, "Novadeck's relay")
  const takeOver = (): void => setAsking({ kind: "take-over", relay: relayName(view) })
  const status = tunnelStatusText(view)
  const missing = view.library === "missing"
  const paired = view.phones > 0
  return (
    <div className={settingsCardClasses}>
      <AddonRow
        scope="tunnel"
        id="pair"
        icon={<QrCode size={16} aria-hidden />}
        label={tunnelLabel}
        description={
          paired ? (
            <div className="flex min-w-0 flex-wrap items-center">
              <span>
                {view.phones} {view.phones === 1 ? "device" : "devices"} paired via
              </span>
              <Select
                label="Relay"
                variant="inline"
                disabled={busy}
                {...(portalContainer && { portalContainer })}
                items={[
                  { value: "novadeck", label: "Novadeck's relay" },
                  { value: "own", label: view.relay ? relayHost(view.relay) : "My own relay" },
                  ...(view.relay ? [{ value: "edit", label: "Edit relay" }] : []),
                  { value: "forget", label: "Forget paired devices" },
                ]}
                value={view.relay ? "own" : "novadeck"}
                onValueChange={(choice) => {
                  if (choice === "forget") forget()
                  else if (choice === "novadeck") useDefault()
                  else open("setup")
                }}
              />
            </div>
          ) : (
            tunnelDescription
          )
        }
        note={
          (missing || (paired && !canPair(view))) &&
          status && (
            <span
              role="status"
              className={tunnelTrouble(view) ? "settings-note text-control" : addonNoteClasses}
              data-tone={tunnelTrouble(view) ? "warning" : undefined}
            >
              {status}
            </span>
          )
        }
      >
        {paired && view.binding === "other" ? (
          <button type="button" className={machineActionClasses} disabled={busy} onClick={takeOver}>
            Take over
          </button>
        ) : (
          <button
            type="button"
            className={machineActionClasses}
            disabled={busy || missing || view.reason === "machines-off"}
            onClick={() => {
              setFailure(null)
              setDone(null)
              open("pair")
            }}
          >
            Show QR code and link
          </button>
        )}
      </AddonRow>
      {dialog === "pair" && (
        <PairDevice
          tunnel={tunnel}
          view={view}
          host={host}
          close={close}
          custom={() => open("setup")}
          useDefault={useDefault}
          takeOver={takeOver}
          forget={forget}
          onFailure={setFailure}
        />
      )}
      {dialog === "setup" && <RelaySetup view={view} apply={apply} close={close} />}
      {done && !failure && (
        <div className={addonRowClasses}>
          <span className={addonNoteClasses} role="status">
            {done}
          </span>
        </div>
      )}
      {failure && (
        <div className={addonRowClasses}>
          <AddonFailure>{failure}</AddonFailure>
        </div>
      )}
      {forgetting && pool && (
        <ForgetPhones
          tunnel={tunnel}
          pool={pool}
          view={view}
          onCancel={() => setForgetting(false)}
          onForgot={(phones) => {
            setForgetting(false)
            setDone(forgotText(phones, true))
          }}
        />
      )}
      <ConfirmDialog
        quietActions
        subject={asking}
        bar={(shown) => bar(shown, view)}
        title={(shown) =>
          shown.kind === "relay"
            ? "Switch relays?"
            : shown.kind === "forget"
              ? "Forget paired devices?"
              : "Take this relay over?"
        }
        description={(shown) =>
          shown.kind === "relay"
            ? relayChangeQuestion(shown.phones, shown.to)
            : shown.kind === "forget"
              ? forgetDescription(shown.phones, view.binding === null)
              : takeOverDescription
        }
        confirmLabel={
          asking?.kind === "relay"
            ? "Switch"
            : asking?.kind === "forget"
              ? "Forget paired devices"
              : "Take over"
        }
        cancelLabel="Cancel"
        onConfirm={() => {
          const shown = asking
          setAsking(null)
          if (shown?.kind === "relay") changeRelay(shown.change)
          else if (shown?.kind === "forget") {
            if (shared) {
              setForgetting(true)
              return
            }
            run(async () => {
              const answer = await tunnel.forget()
              setDone(forgotText(answer.phones, answer.shared))
            })
          } else if (shown?.kind === "take-over") run(() => tunnel.set({ rebind: true }))
        }}
        onCancel={() => setAsking(null)}
        widthClassName="w-[min(380px,calc(100vw-32px))]"
      />
    </div>
  )
}
