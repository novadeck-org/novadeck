import type { PageState, SignInClosed } from "@novadeck/core/page"

// What a browser's page shows before the app (architecture/multi-runner-3b-ui.md, "Signing in a
// phone or browser"): how the page stands, read from its state alone. A sign-in link opened in
// this tab signs it in; the stand-in that takes a pasted code comes with step 3b.4.

// What each state says, under the page's title.
const lines: Readonly<Record<Exclude<PageState, "signed-in" | "sign-in-closed">, string>> = {
  "needs-sign-in": "Open a sign-in link in this browser to use Novadeck here.",
  "signing-in": "Signing in.",
  "code-refused":
    "That link didn't work. It's wrong, used already, or older than ten minutes. Open another.",
  "signed-out-here": "This browser was signed out. Open a new sign-in link to sign in again.",
  unreachable: "Can't reach the runner. Novadeck keeps trying on its own.",
}

// Why the runner takes no sign-in now: the link stays good for Try again once that's fixed.
const closedLines: Readonly<Record<SignInClosed, string>> = {
  off: "This runner has Machines off. Turn it on in Preferences > Experimental on a computer you use, then try again.",
  full: "This runner has as many browsers signed in as it takes. Sign out an old one, then try again.",
}

const hint =
  "Get a link in Preferences > Machines > Sign in a phone or browser, in the desktop app or a browser that's signed in. On a server nobody has signed in to, run the runner's sign-in command."

export const SignInScreen = ({
  state,
  closed = null,
  retry,
}: {
  readonly state: Exclude<PageState, "signed-in">
  readonly closed?: SignInClosed | null
  readonly retry?: () => void
}): React.JSX.Element => (
  <main className="flex min-h-dvh items-center justify-center p-4">
    <div className="flex w-full max-w-110 flex-col gap-3">
      <h1 className="m-0 text-lead font-medium">Sign in to Novadeck</h1>
      <p className="m-0 text-body" role={state === "code-refused" ? "alert" : "status"}>
        {state === "sign-in-closed" ? closedLines[closed ?? "off"] : lines[state]}
      </p>
      {state === "sign-in-closed" && retry && (
        <button
          type="button"
          className="button min-h-8 self-start px-3 text-control"
          onClick={retry}
        >
          Try again
        </button>
      )}
      {state !== "signing-in" && state !== "unreachable" && state !== "sign-in-closed" && (
        <p className="sign-in-hint m-0 text-control">{hint}</p>
      )}
    </div>
  </main>
)
