import type { MachineTunnel, TunnelChange, TunnelView } from "@novadeck/core/machine-links"
import { ConfirmDialog } from "@novadeck/toolkit/ConfirmDialog"
import { SegmentGroup } from "@novadeck/toolkit/SegmentGroup"
import { SubjectBar, SubjectDetail, SubjectName, SubjectSide } from "@novadeck/toolkit/SubjectBar"
import { Switch } from "@novadeck/toolkit/Switch"
import { Smartphone } from "lucide-react"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"

import { AddonFailure, addonNoteClasses, addonRowClasses } from "./addon-parts"
import { CopyCommand } from "./CopyCommand"
import { ForgetPhones } from "./ForgetPhones"
import { settingsCardClasses } from "./settings"
import {
  canPair,
  forgetDescription,
  forgetRowText,
  forgotText,
  leftText,
  pairingWarning,
  phonesText,
  promiseText,
  relayChangeQuestion,
  relayHost,
  relayName,
  relayProblem,
  sameRelay,
  secretProblem,
  takeOverDescription,
  tunnelDescription,
  tunnelHostNote,
  tunnelLabel,
  tunnelPrivacyNote,
  tunnelStatusText,
  tunnelTrouble,
} from "./tunnel-words"
import { TunnelQr } from "./TunnelQr"

// Preferences > Machines > From anywhere (Experimental `machines`): a phone reaches this
// computer from any network through a relay (architecture/tunnel-phase4.md). The switch, how it
// stands, pairing a phone by QR code, the relay (Novadeck's or the person's own), and "Forget
// every phone". Its phones are listed with the browsers, below it.

const buttonClasses = "button min-h-8 shrink-0 px-3 text-control"

// What a failed call tells the person: the runner's own words where it gave some.
const failureOf = (error: unknown): string =>
  error instanceof Error && error.message ? error.message : "Something went wrong. Try again."

// A pairing link, as `invite` answers it.
type TunnelInvite = Awaited<ReturnType<MachineTunnel["invite"]>>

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

// What a confirm asks: a relay change that signs phones out, "Forget every phone", or taking a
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

// The pairing area: a button for a code, then the code as a QR and a link, its time left, a new
// one on demand, and the promise beside it. A phone pairing on it puts the code away.
const Pairing = ({
  tunnel,
  view,
  status,
}: {
  readonly tunnel: MachineTunnel
  readonly view: TunnelView
  // How it stands, which leads the row while no code shows.
  readonly status: string | null
}): React.JSX.Element => {
  const [invite, setInvite] = useState<TunnelInvite | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [paired, setPaired] = useState(false)
  // How many phones there were when the code was made, to see one pair on it.
  const phonesAt = useRef(view.phones)
  useEffect(() => {
    if (!invite) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [invite])
  useEffect(() => {
    if (invite && view.phones > phonesAt.current) {
      setInvite(null)
      setPaired(true)
    }
  }, [invite, view.phones])
  const make = (): void => {
    setBusy(true)
    setFailure(null)
    tunnel
      .invite()
      .then(
        (next) => {
          phonesAt.current = view.phones
          setPaired(false)
          setNow(Date.now())
          setInvite(next)
        },
        (error: unknown) => setFailure(failureOf(error)),
      )
      .finally(() => setBusy(false))
  }
  const left = invite ? invite.expiresAt - now : 0
  const ranOut = invite !== null && left <= 0
  return (
    <>
      {invite ? (
        <div className={`${addonRowClasses} tunnel-pairing`}>
          {ranOut ? (
            <div className="tunnel-qr" data-spent>
              <span className={addonNoteClasses}>This code ran out.</span>
            </div>
          ) : (
            <TunnelQr url={invite.url} label="QR code to pair a phone" />
          )}
          <div className="flex min-w-0 flex-[1_1_16rem] flex-col gap-3">
            <p className={`${addonNoteClasses} m-0`}>{promiseText(view.relay)}</p>
            {/* The countdown ticks each second, so it isn't a live region: only running out is
                announced. */}
            {ranOut ? (
              <span className={addonNoteClasses} role="status">
                Make a new code to pair a phone.
              </span>
            ) : (
              <>
                <span className={addonNoteClasses}>
                  Scan it with your phone's camera. Works once, for {leftText(left)} more.
                </span>
                <span className={addonNoteClasses}>{pairingWarning}</span>
              </>
            )}
            {!ranOut && <CopyCommand command={invite.url} label="Pairing link" wrap />}
            <span>
              <button type="button" className={buttonClasses} disabled={busy} onClick={make}>
                New code
              </button>
            </span>
          </div>
        </div>
      ) : (
        <div className={addonRowClasses}>
          <span className={`${addonNoteClasses} flex-1`} role="status">
            {paired ? "Paired. It's with your browsers below." : status}
          </span>
          <button type="button" className={buttonClasses} disabled={busy} onClick={make}>
            Pair a phone
          </button>
        </div>
      )}
      {failure && (
        <div className={addonRowClasses}>
          <AddonFailure>{failure}</AddonFailure>
        </div>
      )}
    </>
  )
}

type Choice = "novadeck" | "own"

// The relay: Novadeck's, or the person's own with its address and secret. Picking Novadeck's
// changes it at once; the person's own takes Save. `apply` asks first where phones go.
const RelayChoice = ({
  view,
  busy,
  apply,
}: {
  readonly view: TunnelView
  readonly busy: boolean
  readonly apply: (change: TunnelChange, to: string) => void
}): React.JSX.Element => {
  const [choice, setChoice] = useState<Choice>(view.relay === null ? "novadeck" : "own")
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
    if (wrong && !(secret === "" && view.secret && !changedAddress)) return setProblem(wrong)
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
    <>
      <div className={addonRowClasses}>
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="settings-label">Relay</span>
          <span id="tunnel-relay-description" className={addonNoteClasses}>
            {choice === "novadeck"
              ? `Novadeck's${view.relay === null ? `, at ${relayHost(view.relayAddress)}` : ""}. Free, and nothing to set up.`
              : "One you deployed yourself. Its address and the secret it was deployed with."}
          </span>
        </span>
        <SegmentGroup
          label="Relay"
          describedBy="tunnel-relay-description"
          items={[
            { value: "novadeck", label: "Novadeck's" },
            { value: "own", label: "My own" },
          ]}
          value={choice}
          disabled={busy}
          onValueChange={(next) => {
            const picked = next === "own" ? "own" : "novadeck"
            setChoice(picked)
            setProblem(null)
            // Your relay's secret goes with it: Novadeck's relay never gets it.
            if (picked === "novadeck" && view.relay !== null)
              apply({ relay: null, secret: null }, "Novadeck's relay")
          }}
          className="flex shrink-0 gap-1"
          itemClassName="flex h-7 min-w-14 items-center justify-center gap-1.5 px-2.5 text-control data-disabled:cursor-not-allowed"
          indicatorClassName="absolute"
        />
      </div>
      {choice === "own" && (
        <form
          className={`${addonRowClasses} flex-wrap gap-y-2`}
          onSubmit={(event) => {
            event.preventDefault()
            save()
          }}
        >
          <label className="field flex min-h-8 min-w-0 flex-[1_1_14rem] items-center px-2.5">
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
          <label className="field flex min-h-8 min-w-0 flex-[1_1_12rem] items-center px-2.5">
            <input
              className="field-input min-w-0 flex-1 text-control"
              aria-label="Your relay's secret"
              aria-describedby="tunnel-secret-note"
              type="password"
              placeholder={view.secret ? "Kept. Type one to replace it" : "Its secret"}
              autoComplete="new-password"
              spellCheck={false}
              value={secret}
              onChange={(event) => setSecret(event.target.value)}
            />
          </label>
          {(changedAddress || secret !== "") && (
            <button type="submit" className={buttonClasses} disabled={busy}>
              Save
            </button>
          )}
          <span id="tunnel-secret-note" className={`${addonNoteClasses} basis-full`}>
            {view.secret && !changedAddress
              ? "Novadeck keeps the secret on this computer and never shows it again."
              : "The secret your relay was deployed with. Novadeck keeps it here and never shows it again."}
          </span>
        </form>
      )}
      {problem && (
        <div className={addonRowClasses}>
          <AddonFailure>{problem}</AddonFailure>
        </div>
      )}
    </>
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
}: {
  readonly tunnel: MachineTunnel
  readonly view: TunnelView
  // Whether this is a desktop app's own computer, the host that goes when the app does.
  readonly host: boolean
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
  // Started again after a cancelled relay change, so the choice shows what is kept.
  const [relayKey, setRelayKey] = useState(0)
  const run = (work: () => Promise<unknown>, after?: (answer: unknown) => void): void => {
    setBusy(true)
    setFailure(null)
    setDone(null)
    work()
      .then(after, (error: unknown) => setFailure(failureOf(error)))
      .finally(() => setBusy(false))
  }
  // A relay change, made or failed, leaves the picker showing what is kept.
  const changeRelay = (change: TunnelChange): void => {
    setBusy(true)
    setFailure(null)
    setDone(null)
    tunnel
      .set(change)
      .catch((error: unknown) => setFailure(failureOf(error)))
      .finally(() => {
        setBusy(false)
        setRelayKey((key) => key + 1)
      })
  }
  const apply = (change: TunnelChange, to: string): void => {
    if (change.relay !== undefined && !sameRelay(change.relay, view.relay) && view.phones > 0)
      setAsking({ kind: "relay", change, to, phones: view.phones })
    else changeRelay(change)
  }
  const missing = view.library === "missing"
  const status = tunnelStatusText(view)
  return (
    <div className={settingsCardClasses}>
      <div className={addonRowClasses}>
        <span className="flex min-w-0 flex-col gap-1">
          <span id="tunnel-label" className="settings-label">
            {tunnelLabel}
          </span>
          <span id="tunnel-description" className={addonNoteClasses}>
            {tunnelDescription}
            {host && ` ${tunnelHostNote}`}
          </span>
        </span>
        <Switch
          checked={view.enabled}
          onChange={(next) => run(() => tunnel.set({ enabled: next }))}
          labelledBy="tunnel-label"
          describedBy="tunnel-description"
          // A build with no library can't turn it on, but can turn it off.
          disabled={busy || (missing && !view.enabled)}
        />
      </div>
      <p className={`${addonNoteClasses} m-0 px-4 pb-3`}>{tunnelPrivacyNote}</p>
      {canPair(view) ? (
        // A code is good for one address: a new one (forget, a relay change) puts it away.
        <Pairing key={view.origin ?? ""} tunnel={tunnel} view={view} status={status} />
      ) : (
        status && (
          <div className={addonRowClasses}>
            <span
              className={`${tunnelTrouble(view) ? "settings-note" : "settings-description"} m-0 flex-1 text-control leading-5`}
              role="status"
              data-tone={tunnelTrouble(view) ? "warning" : undefined}
            >
              {status}
            </span>
            {view.enabled && view.binding === "other" && (
              <button
                type="button"
                className={buttonClasses}
                disabled={busy}
                onClick={() => setAsking({ kind: "take-over", relay: relayName(view) })}
              >
                Take over
              </button>
            )}
          </div>
        )
      )}
      {!missing && (
        <RelayChoice
          key={`${relayKey} ${view.relay ?? ""} ${view.secret}`}
          view={view}
          busy={busy}
          apply={apply}
        />
      )}
      {view.origin !== null && (
        <div className={addonRowClasses}>
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="settings-label">Forget every phone</span>
            <span className={addonNoteClasses}>{forgetRowText(view.binding === null)}</span>
          </span>
          <button
            type="button"
            className={buttonClasses}
            disabled={busy || (tunnel.pool !== undefined && pool === null)}
            onClick={() => {
              setFailure(null)
              setDone(null)
              if (shared) setForgetting(true)
              else setAsking({ kind: "forget", phones: view.phones })
            }}
          >
            Forget every phone
          </button>
        </div>
      )}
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
        subject={asking}
        bar={(shown) => bar(shown, view)}
        title={(shown) =>
          shown.kind === "relay"
            ? "Switch relays?"
            : shown.kind === "forget"
              ? "Forget every phone?"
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
              ? "Forget every phone"
              : "Take over"
        }
        cancelLabel="Cancel"
        onConfirm={() => {
          const shown = asking
          setAsking(null)
          if (shown?.kind === "relay") changeRelay(shown.change)
          else if (shown?.kind === "forget") {
            if (tunnel.pool !== undefined && (!pool || shared)) {
              if (pool) setForgetting(true)
              else setFailure("The machine list changed. Try again once it arrives.")
              return
            }
            run(
              () => tunnel.forget(),
              (answer) => setDone(forgotText((answer as { phones: number }).phones)),
            )
          } else if (shown?.kind === "take-over") run(() => tunnel.set({ rebind: true }))
        }}
        onCancel={() => {
          // Only a cancelled relay change left the picker on a choice not made.
          if (asking?.kind === "relay") setRelayKey((key) => key + 1)
          setAsking(null)
        }}
        widthClassName="w-[min(380px,calc(100vw-32px))]"
      />
    </div>
  )
}
