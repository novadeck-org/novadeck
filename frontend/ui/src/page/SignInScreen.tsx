import type { Page, PageState, SignInClosed } from "@novadeck/core/page"
import { brandName, NovaMark, NovaPattern, Wordmark } from "@novadeck/toolkit/NovaLogo"
import { ArrowRight, Laptop, Server, SquareTerminal } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import { formatCode, isComplete } from "./sign-in-code"

// What a browser's page shows before the app (architecture/multi-runner-3b-ui.md, "Signing in a
// phone or browser"), in the welcome dialog's look (welcome.css, sign-in.css): the left side says
// what this is and which address it is; the right side changes with the page's state. It reads
// that state and calls the page's actions, and nothing else. It names the address only, never the
// machine: anyone who finds the address sees this screen.

// The address the browser shows, which is the server it signs in to.
const here = (): string => globalThis.location?.host || "this server"

type Shown = Exclude<PageState, "signed-in">

// The ways to get a code, under the form: from a Novadeck signed in already, or on the server.
const Ways = (): React.JSX.Element => (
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
            Where you're signed in: Preferences &gt; Machines &gt; Sign in a browser.
          </span>
        </span>
      </li>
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
            Run <code className="sign-in-command whitespace-nowrap">novadeck-runner sign-in</code>.
          </span>
        </span>
      </li>
    </ul>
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
  switch (state) {
    case "needs-sign-in":
    case "signing-in":
    case "code-refused":
      return (
        <>
          <h1 className="welcome-heading m-0 text-[25px] leading-[1.2] font-medium">
            {state === "signing-in" ? "Signing in" : "Sign in"}
          </h1>
          <p className="modal-description m-0 -mt-1.5 mb-1 text-body" role="status">
            {state === "signing-in"
              ? "Checking with the server."
              : "Type the code you made, or open the link that came with it."}
          </p>
          <CodeForm page={page} state={state} code={code} setCode={setCode} />
          {state !== "signing-in" && <Ways />}
        </>
      )
    case "signed-out-here":
      return (
        <>
          <h1 className="welcome-heading m-0 text-[25px] leading-[1.2] font-medium">
            You were signed out
          </h1>
          <p className="modal-description m-0 -mt-1.5 mb-1 text-body" role="status">
            This browser was signed out from another device. Signing in again takes a new code.
          </p>
          <Go label="Sign in again" onClick={page.signInAgain} />
          <Ways />
        </>
      )
    // A sign-in this browser holds, being checked (at start, or reconnecting): nothing to type.
    case "checking":
      return (
        <>
          <h1 className="welcome-heading m-0 text-[25px] leading-[1.2] font-medium">Connecting</h1>
          <p className="modal-description m-0 -mt-1.5 mb-1 text-body break-all" role="status">
            Reaching {address}.
          </p>
          <div className="sign-in-wait my-1.5" role="progressbar" aria-label="Connecting" />
        </>
      )
    case "unreachable":
      return (
        <>
          <h1 className="welcome-heading m-0 text-[25px] leading-[1.2] font-medium break-all">
            Can't reach {address}
          </h1>
          <p className="modal-description m-0 -mt-1.5 mb-1 text-body" role="status">
            It isn't answering. Novadeck keeps trying.
          </p>
          <button type="button" className="button min-h-10 justify-center" onClick={page.retry}>
            Try now
          </button>
          <p className="modal-description m-0 text-control">
            If it just restarted, give it a moment.
          </p>
        </>
      )
    case "sign-in-closed":
      return (
        <>
          <h1 className="welcome-heading m-0 text-[25px] leading-[1.2] font-medium">
            {closed === "full" ? "No room for another browser" : "Sign-in is off here"}
          </h1>
          <p className="modal-description m-0 -mt-1.5 mb-1 text-body" role="status">
            {closed === "full" ? (
              "This server has as many devices signed in as it takes. Sign out a browser you no longer use in Preferences > Machines, or remove a machine there, then try again."
            ) : (
              <>
                Machines is off on this server. Turn it on in Preferences &gt; Experimental where
                you use Novadeck, or run{" "}
                <code className="sign-in-command whitespace-nowrap">novadeck-runner sign-in</code>{" "}
                on the server. Then try again.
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
            This server brings your Novadeck to this browser: your projects and terminals, on every
            machine linked to it.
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
        </div>
      </div>
    </main>
  )
}
