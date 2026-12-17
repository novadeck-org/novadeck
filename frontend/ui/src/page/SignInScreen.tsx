import type { Page, PageState, SignInClosed } from "@novadeck/core/page"
import { serverGoneText, serverUpdateGoneMs } from "@novadeck/core/server-update"
import { ownServerUpdatePressed, serverUpdatePresses } from "@novadeck/core/server-update-press"
import { brandName, NovaMark, NovaPattern, Wordmark } from "@novadeck/toolkit/NovaLogo"
import { ArrowRight, Laptop, QrCode, Server, SquareTerminal } from "lucide-react"
import { useEffect, useRef, useState, useSyncExternalStore } from "react"

import { formatCode, isComplete } from "./sign-in-code"

// A store that never changes, for a page not over the tunnel, so the hooks keep their order.
const never = { subscribe: () => () => {}, getSnapshot: () => false }
const unnamed = { subscribe: () => () => {}, getSnapshot: (): string | undefined => undefined }

// What a browser's page shows before the app (architecture/multi-runner-3b-ui.md, "Signing in a
// phone or browser"), in the welcome dialog's look (welcome.css, sign-in.css): the left side says
// what this is and which address it is; the right side changes with the page's state. It reads
// that state and calls the page's actions. The web page names only its public address; a phone
// may name the exact pin its guest already knows.

// Over the tunnel (architecture/tunnel-design.md, §6) the page is a phone's, reaching its one
// computer through a relay. The loader owns fresh pairing, and an unnamed phone target is
// "your computer" where a server's page names the server.

// The address the browser shows, which is the server it signs in to.
const here = (): string => globalThis.location?.host || "this server"

type Shown = Exclude<PageState, "signed-in">

// The ways to get a code, under the form: from a Novadeck signed in already, or on the server, by
// the command its runner says it is run by there (`Page.command`), where it says one.
const Ways = ({ command }: { readonly command: string | null }): React.JSX.Element => (
  <div className="flex flex-col gap-3">
    <p className="sign-in-or m-0 text-caption">No code yet?</p>
    <ul className="sign-in-ways m-0 flex flex-col gap-3 p-0">
      <li className="flex items-center gap-3">
        <span
          className="choice-card-tile flex size-8 flex-none items-center justify-center"
          aria-hidden="true"
        >
          <Laptop size={16} strokeWidth={1.5} />
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="text-body font-medium">Make one in Novadeck</span>
          <span className="modal-description text-control">
            In Preferences &gt; Machines &gt; Advanced &gt; Direct browser sign-in, choose Get code.
          </span>
        </span>
      </li>
      {command !== null && (
        <li className="flex items-center gap-3">
          <span
            className="choice-card-tile flex size-8 flex-none items-center justify-center"
            aria-hidden="true"
          >
            <SquareTerminal size={16} strokeWidth={1.5} />
          </span>
          <span className="flex min-w-0 flex-col">
            <span className="text-body font-medium">Or on the server itself</span>
            <span className="modal-description text-control">
              Run <code className="sign-in-command whitespace-nowrap">{command} sign-in</code>.
            </span>
          </span>
        </li>
      )}
    </ul>
  </div>
)

// The relay's loader owns the link key and code for every fresh pairing.
const Pair = ({ pair }: { readonly pair: () => void }): React.JSX.Element => (
  <div className="flex flex-col gap-3">
    <button type="button" className="button min-h-10 justify-center gap-1.5" onClick={pair}>
      <QrCode size={14} aria-hidden="true" />
      Pair this phone
    </button>
    <p className="modal-description m-0 text-control">
      Make a new QR code or pairing link in Novadeck on your computer.
    </p>
  </div>
)

const Go = ({
  label,
  disabled = false,
  onClick,
}: {
  readonly label: string
  readonly disabled?: boolean
  readonly onClick?: () => void
}): React.JSX.Element => (
  <button
    type={onClick ? "button" : "submit"}
    className="button primary welcome-start relative min-h-11 w-full justify-between gap-3 overflow-hidden px-4 text-body font-medium"
    disabled={disabled}
    onClick={onClick}
  >
    {label}
    <ArrowRight size={16} className="welcome-arrow" aria-hidden="true" />
  </button>
)

// The runner doesn't answer. Over the tunnel, a phone whose computer is gone for good (a dead
// laptop, a wiped install) can still sign itself out here, to pair elsewhere: the page's sign-out,
// which waits for the computer only so long, then shows the pairing screen saying it wasn't told.
const Unreachable = ({
  page,
  address,
}: {
  readonly page: Page
  readonly address: string
}): React.JSX.Element => {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const tunnel = page.tunnel
  // Away for the update this tab started: back on its own, else said once it's been too long.
  const [awaySince] = useState(Date.now)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5_000)
    return () => clearInterval(timer)
  }, [])
  const pressed = useSyncExternalStore(
    serverUpdatePresses.subscribe,
    serverUpdatePresses.getSnapshot,
  )
  const updating = ownServerUpdatePressed(pressed, now)
  const unchecked = useSyncExternalStore(
    (tunnel?.unchecked ?? never).subscribe,
    (tunnel?.unchecked ?? never).getSnapshot,
  )
  const targetName = useSyncExternalStore(
    (tunnel?.targetName ?? unnamed).subscribe,
    (tunnel?.targetName ?? unnamed).getSnapshot,
  )
  const signOut = (): void => {
    setBusy(true)
    setFailure(null)
    page.signOut().then(
      // Native confirmation can be cancelled while this screen stays open.
      () => setBusy(false),
      (error: unknown) => {
        const reason =
          error instanceof Error && error.message.trim() ? ` ${error.message.trim()}` : ""
        setFailure(`Couldn't sign out this phone.${reason} Try again.`)
        setBusy(false)
      },
    )
  }
  return (
    <>
      {/* An address breaks anywhere; "your computer" only between its words. */}
      <h1
        className={`welcome-heading m-0 text-[25px] leading-[1.2] font-medium ${tunnel ? "" : "break-all"}`}
      >
        {unchecked
          ? "Couldn't check the connection to your computer"
          : `Can't reach ${tunnel ? "your computer" : address}`}
      </h1>
      <p className="modal-description m-0 -mt-1.5 mb-1 text-body" role="status">
        {busy
          ? "Signing this phone out."
          : unchecked
            ? "Nothing was opened. Novadeck keeps trying."
            : "It isn't answering. Novadeck keeps trying."}
      </p>
      <button
        type="button"
        className="button min-h-10 justify-center"
        disabled={busy}
        onClick={page.retry}
      >
        Try now
      </button>
      <p
        className="modal-description m-0 text-control"
        data-server-update={updating ? "away" : undefined}
      >
        {updating ? (
          now - awaySince >= serverUpdateGoneMs ? (
            serverGoneText("This server")
          ) : (
            "It's restarting for its update. Novadeck reconnects on its own."
          )
        ) : unchecked && tunnel ? (
          <>
            If it keeps happening, the relay may be faulty, or this page isn't at your computer's
            relay address.{" "}
            <button type="button" className="button link sign-in-quiet" onClick={tunnel.pair}>
              Scan a new QR code
            </button>{" "}
            from your computer.
          </>
        ) : tunnel ? (
          targetName ? (
            `Open Novadeck on ${targetName} to reach it.`
          ) : (
            "If it's asleep, wake it. Novadeck has to be running on it."
          )
        ) : (
          "If it just restarted, give it a moment."
        )}
      </p>
      {tunnel && (
        <p className="modal-description m-0 text-control">
          Computer gone for good?{" "}
          <button
            type="button"
            className="button link sign-in-quiet"
            disabled={busy}
            onClick={signOut}
          >
            {busy ? "Signing out…" : "Sign out this phone"}
          </button>{" "}
          to pair it elsewhere. Your computer lists it until you sign it out there.
        </p>
      )}
      {failure && (
        <p className="modal-description m-0 text-control" data-tone="danger" role="alert">
          {failure}
        </p>
      )}
    </>
  )
}

// The code and Sign in: while it asks for a code, while one is checked, and after one is refused.
// The code is the screen's, so it outlives the form between states; a refused one takes the focus
// back to the field, as Sign in went while it was checked.
const CodeForm = ({
  page,
  state,
  code,
  setCode,
}: {
  readonly page: Page
  readonly state: "needs-sign-in" | "signing-in" | "code-refused"
  readonly code: string
  readonly setCode: (code: string) => void
}): React.JSX.Element => {
  const checking = state === "signing-in"
  const refused = state === "code-refused"
  const field = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (refused) field.current?.select()
  }, [refused])
  return (
    <form
      className="flex flex-col gap-3.5"
      onSubmit={(event) => {
        event.preventDefault()
        if (isComplete(code)) page.signIn(code)
      }}
    >
      <label className={`field sign-in-code flex min-h-11.5 items-center px-3.5`}>
        <input
          ref={field}
          className="field-input min-w-0 flex-1"
          aria-label="Sign-in code"
          aria-invalid={refused || undefined}
          aria-describedby={refused ? "sign-in-refused" : undefined}
          placeholder="XXXX-XXXX-XXXX-XXXX"
          spellCheck={false}
          autoComplete="one-time-code"
          autoCapitalize="characters"
          // The screen is there to type the code; nothing else on it wants the keys.
          // eslint-disable-next-line jsx-a11y/no-autofocus -- the page's one field, as above
          autoFocus
          readOnly={checking}
          value={code}
          onChange={(event) => setCode(formatCode(event.target.value))}
        />
      </label>
      {refused && (
        <p id="sign-in-refused" role="alert" className="sign-in-error m-0 -mt-1.5 text-control">
          That code didn't work. It's wrong, used already, or more than ten minutes old. Make a new
          one.
        </p>
      )}
      {checking ? (
        <div className="sign-in-wait my-1.5" role="progressbar" aria-label="Signing in" />
      ) : (
        <Go label="Sign in" disabled={!isComplete(code)} />
      )}
    </form>
  )
}

// The right side: its heading, a line, and what it offers in this state.
const Side = ({
  page,
  state,
  closed,
  address,
  code,
  setCode,
}: {
  readonly page: Page
  readonly state: Shown
  readonly closed: SignInClosed
  readonly address: string
  readonly code: string
  readonly setCode: (code: string) => void
}): React.JSX.Element => {
  const tunnel = page.tunnel
  const unheard = useSyncExternalStore(
    (tunnel?.unheard ?? never).subscribe,
    (tunnel?.unheard ?? never).getSnapshot,
  )
  const moved = useSyncExternalStore(
    (tunnel?.moved ?? never).subscribe,
    (tunnel?.moved ?? never).getSnapshot,
  )
  const command = useSyncExternalStore(page.command.subscribe, page.command.getSnapshot)
  const ways = tunnel ? <Pair pair={tunnel.pair} /> : <Ways command={command} />
  switch (state) {
    case "needs-sign-in":
    case "signing-in":
    case "code-refused":
      return (
        <>
          <h1 className="welcome-heading m-0 text-[25px] leading-[1.2] font-medium">
            {state === "signing-in"
              ? tunnel
                ? "Pairing"
                : "Signing in"
              : tunnel
                ? "Pair this phone"
                : "Sign in"}
          </h1>
          <p className="modal-description m-0 -mt-1.5 mb-1 text-body" role="status">
            {state === "signing-in"
              ? tunnel
                ? "Checking with your computer."
                : "Checking with the server."
              : tunnel
                ? "Pair with a new QR code or pairing link from your computer."
                : "Type the code you made, or open the link that came with it."}
          </p>
          {unheard && state !== "signing-in" && (
            <p className="modal-description m-0 -mt-1 mb-1 text-body">
              Your computer didn't hear you sign out. It lists this phone until you sign it out
              there.
            </p>
          )}
          {tunnel ? (
            state === "signing-in" ? (
              <div className="sign-in-wait my-1.5" role="progressbar" aria-label="Pairing" />
            ) : (
              ways
            )
          ) : (
            <>
              <CodeForm page={page} state={state} code={code} setCode={setCode} />
              {state !== "signing-in" && ways}
            </>
          )}
        </>
      )
    case "signed-out-here":
      return (
        <>
          <h1 className="welcome-heading m-0 text-[25px] leading-[1.2] font-medium">
            You were signed out
          </h1>
          <p className="modal-description m-0 -mt-1.5 mb-1 text-body" role="status">
            {tunnel
              ? moved
                ? "This computer is now part of your Novadeck. Pair this phone again from any of your machines."
                : "This phone was signed out from another device. Pairing again takes a new code."
              : "This browser was signed out from another device. Signing in again takes a new code."}
          </p>
          <Go
            label={tunnel ? "Pair again" : "Sign in again"}
            onClick={tunnel?.pair ?? page.signInAgain}
          />
          {!tunnel && ways}
        </>
      )
    // A sign-in this browser holds, being checked (at start, or reconnecting): nothing to type.
    case "checking":
      return (
        <>
          <h1 className="welcome-heading m-0 text-[25px] leading-[1.2] font-medium">Connecting</h1>
          <p className="modal-description m-0 -mt-1.5 mb-1 text-body break-all" role="status">
            {tunnel ? "Waiting for your computer." : `Reaching ${address}.`}
          </p>
          <div className="sign-in-wait my-1.5" role="progressbar" aria-label="Connecting" />
        </>
      )
    case "unreachable":
      return <Unreachable page={page} address={address} />
    case "sign-in-closed":
      return (
        <>
          <h1 className="welcome-heading m-0 text-[25px] leading-[1.2] font-medium">
            {closed === "full"
              ? tunnel
                ? "No room for another phone"
                : "No room for another browser"
              : "Sign-in is off here"}
          </h1>
          <p className="modal-description m-0 -mt-1.5 mb-1 text-body" role="status">
            {closed === "full" && tunnel ? (
              "Your computer has as many devices signed in as it takes. Sign out one you no longer use in Novadeck's Preferences there, then try again."
            ) : closed === "full" ? (
              "This server has as many devices signed in as it takes. Sign out a browser you no longer use in Preferences > Machines, or remove a machine there, then try again."
            ) : (
              <>
                Machines is off on this server. Turn it on in Preferences &gt; Experimental where
                you use Novadeck
                {command !== null && (
                  <>
                    , or run{" "}
                    <code className="sign-in-command whitespace-nowrap">{command} sign-in</code> on
                    the server
                  </>
                )}
                . Then try again.
              </>
            )}
          </p>
          <button type="button" className="button min-h-10 justify-center" onClick={page.retry}>
            Try again
          </button>
          <p className="modal-description m-0 text-control">
            Your code still works until its ten minutes run out.
          </p>
        </>
      )
    // Over the tunnel, the relay's client can't be used: only an update of the relay mends it.
    case "relay-outdated":
      return (
        <>
          <h1 className="welcome-heading m-0 text-[25px] leading-[1.2] font-medium">
            This relay needs an update
          </h1>
          <p className="modal-description m-0 -mt-1.5 mb-1 text-body" role="status">
            Its phone page doesn't match your computer's Novadeck. Once the relay is updated,
            reload.
          </p>
          <button type="button" className="button min-h-10 justify-center" onClick={page.retry}>
            Reload
          </button>
        </>
      )
    // Over the tunnel, the computer's Novadeck is older than this page: only updating it mends it.
    case "computer-outdated":
      return (
        <>
          <h1 className="welcome-heading m-0 text-[25px] leading-[1.2] font-medium">
            Your computer needs an update
          </h1>
          <p className="modal-description m-0 -mt-1.5 mb-1 text-body" role="status">
            Its Novadeck is older than this phone page. Update Novadeck on your computer, then
            reload.
          </p>
          <button type="button" className="button min-h-10 justify-center" onClick={page.retry}>
            Reload
          </button>
        </>
      )
  }
}

export const SignInScreen = ({
  page,
  state,
  closed,
  address = here(),
}: {
  readonly page: Page
  readonly state: Shown
  // Why sign-in is closed, while `state` is `sign-in-closed`.
  readonly closed: SignInClosed | null
  // The server's address; the one the browser shows by default.
  readonly address?: string
}): React.JSX.Element => {
  const [code, setCode] = useState("")
  const pairFailed = page.tunnel?.pairFailed ?? never
  const showPairError = useSyncExternalStore(pairFailed.subscribe, pairFailed.getSnapshot)
  return (
    <main className="sign-in relative isolate flex min-h-dvh items-center justify-center overflow-hidden p-4">
      <NovaPattern
        ground
        className="sign-in-ground pointer-events-none absolute inset-0 -z-10 size-full"
      />
      <div className="modal sign-in-card grid w-full max-w-205 overflow-hidden min-[820px]:grid-cols-[370px_minmax(0,1fr)]">
        <div className="welcome-intro relative isolate flex min-w-0 flex-col overflow-hidden px-8 pt-8 pb-7">
          <NovaPattern className="welcome-pattern pointer-events-none absolute top-0 right-0 -z-10 h-[230px] w-[72%]" />
          <div className="flex items-center gap-2.5 text-[20px]" role="img" aria-label={brandName}>
            <NovaMark size={30} />
            <Wordmark className="translate-y-[0.07em]" />
          </div>
          <p
            className="welcome-headline m-0 mt-9 text-[40px] leading-[1.06] font-medium max-[420px]:text-[34px]"
            aria-hidden="true"
          >
            Same deck.
            <br />
            Other screen.
          </p>
          <p className="modal-description m-0 mt-4 max-w-[290px] text-lead leading-[1.7]">
            {page.tunnel
              ? "Your computer's Novadeck on this phone: its projects and terminals, through a relay that passes them on and can't read them."
              : "This server brings your Novadeck to this browser: your projects and terminals, on every machine linked to it."}
          </p>
          <div className="mt-auto flex items-center gap-2.5 pt-7">
            <span
              className="choice-card-tile flex size-8.5 flex-none items-center justify-center"
              aria-hidden="true"
            >
              <Server size={16} strokeWidth={1.5} />
            </span>
            <span className="sign-in-address min-w-0 text-control break-all">{address}</span>
          </div>
        </div>
        <div className="sign-in-side flex min-w-0 flex-col gap-3.5 px-8 pt-8 pb-7">
          <Side
            page={page}
            state={state}
            closed={closed ?? "off"}
            address={address}
            code={code}
            setCode={setCode}
          />
          {showPairError && (
            <p className="modal-description m-0 text-control" data-tone="danger" role="alert">
              Couldn't open pairing. Try again.
            </p>
          )}
        </div>
      </div>
    </main>
  )
}
