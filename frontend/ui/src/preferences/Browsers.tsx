import type { Machines } from "@novadeck/core/machines"
import type { Browsers, Door, SignedInBrowser, SignInLink } from "@novadeck/core/page"
import { ConfirmDialog } from "@novadeck/toolkit/ConfirmDialog"
import { Dialog, DialogTitle } from "@novadeck/toolkit/Dialog"
import { Select } from "@novadeck/toolkit/Select"
import { ExternalLink, Globe, KeyRound, Smartphone, X } from "lucide-react"
import { useEffect, useState, useSyncExternalStore } from "react"

import { AddonFailure, addonRowClasses } from "./addon-parts"
import { seenText, untilText } from "./browser-words"
import { compactCardClasses, compactRowClasses, RowTile } from "./CompactRows"
import { machineActionClasses, settingsCardClasses, settingsStackClasses } from "./settings"

// Preferences > Machines > Browsers (Experimental `machines`): signing in a browser through a
// machine's door, and every browser signed in, one list across machines, each with Rename and
// Sign out (architecture/multi-runner-3b-ui.md). Inside a browser, "This browser" stands above it.
// It reads and calls only the seam's `browsers`: `list`, `doors`, `signInLink(machine)`,
// `browser.rename(name)` and `browser.signOut()`.

const descriptionClasses = "settings-description text-control leading-5"

// Why an action failed, as a sentence of its own, where the error gives one.
const reasonOf = (error: unknown): string => {
  const message = error instanceof Error ? error.message.trim() : ""
  if (!message) return ""
  return /[.!?]$/.test(message) ? `${message} ` : `${message}. `
}

// For a backend with no browsers' side: stores that never change, so the hooks keep their order.
const emptyDoors: Readonly<Record<string, Door>> = {}
const noBrowsers: Pick<Browsers, "list" | "doors" | "ownWord"> = {
  list: { getSnapshot: () => null, subscribe: () => () => {} },
  doors: { getSnapshot: () => emptyDoors, subscribe: () => () => {} },
}

// The browsers' stores and the machines' names, for the views below. A machine this frontend
// doesn't follow is its own: the server a browser's page comes from, or the desktop app's
// computer.
const useBrowsers = (machines: Machines) => {
  const stores = machines.browsers ?? noBrowsers
  const list = useSyncExternalStore(stores.list.subscribe, stores.list.getSnapshot)
  const doors = useSyncExternalStore(stores.doors.subscribe, stores.doors.getSnapshot)
  const followed = useSyncExternalStore(machines.list.subscribe, machines.list.getSnapshot)
  const wordOf = (id: string): string =>
    followed.find((machine) => machine.id === id)?.word ?? stores.ownWord ?? "this server"
  return { list, doors, wordOf }
}

// Runs a browser's action, keeping what failed to say it: `failed` leads, the error's reason
// follows, then what to try.
const useAction = () => {
  const [failure, setFailure] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const run = (work: () => Promise<unknown>, failed: string, after?: () => void): void => {
    setBusy(true)
    setFailure(null)
    work()
      .then(after, (error: unknown) => setFailure(`${failed} ${reasonOf(error)}Try again.`))
      .finally(() => setBusy(false))
  }
  return { failure, busy, run }
}

const Failure = ({ children }: { readonly children: string | null }): React.JSX.Element | null =>
  children ? (
    <div className={addonRowClasses}>
      <AddonFailure>{children}</AddonFailure>
    </div>
  ) : null

// A new name for a browser, under its row.
const RenameForm = ({
  browser,
  busy,
  onSave,
}: {
  readonly browser: SignedInBrowser
  readonly busy: boolean
  readonly onSave: (name: string) => void
}): React.JSX.Element => {
  const [name, setName] = useState(browser.name)
  return (
    <form
      className={addonRowClasses}
      onSubmit={(event) => {
        event.preventDefault()
        if (name.trim()) onSave(name.trim())
      }}
    >
      <label className="field flex min-h-8 min-w-0 flex-1 items-center px-2.5">
        <input
          className="field-input min-w-0 flex-1 text-control"
          aria-label={`New name for ${browser.name}`}
          // Opened by the person's own press of Rename, so the field takes the focus.
          // eslint-disable-next-line jsx-a11y/no-autofocus -- opened by a press, as above
          autoFocus
          maxLength={64}
          spellCheck={false}
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
      </label>
      <button type="submit" className={machineActionClasses} disabled={busy || !name.trim()}>
        Save
      </button>
    </form>
  )
}

// Rename and Sign out, with the rename form and what failed under the row. This browser's Sign out
// fails only where its server didn't answer, which leaves it signed in.
const useRowActions = (browser: SignedInBrowser, word: string) => {
  const [signingOut, setSigningOut] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const { failure, busy, run } = useAction()
  const buttons = (
    <span className="flex shrink-0 gap-1">
      <button
        type="button"
        className={machineActionClasses}
        aria-label={`Rename ${browser.name}`}
        aria-expanded={renaming}
        disabled={busy}
        onClick={() => setRenaming(!renaming)}
      >
        Rename
      </button>
      <button
        type="button"
        className={machineActionClasses}
        aria-label={`Sign out ${browser.name}`}
        disabled={busy}
        onClick={() => setSigningOut(true)}
      >
        Sign out
      </button>
    </span>
  )
  const under = (
    <>
      <ConfirmDialog
        quietActions
        subject={signingOut ? browser : null}
        title={(device) => `Sign out ${device.name}?`}
        description={() => "This device will need to sign in again to reach your machines."}
        cancelLabel="Cancel"
        confirmLabel="Sign out"
        widthClassName="w-[min(380px,calc(100vw-32px))]"
        onCancel={() => setSigningOut(false)}
        onConfirm={() => {
          setSigningOut(false)
          run(
            () => browser.signOut(),
            browser.thisOne
              ? `Still signed in through ${word}.`
              : `Couldn't sign ${browser.name} out.`,
          )
        }}
      />
      {renaming && (
        <RenameForm
          browser={browser}
          busy={busy}
          onSave={(name) =>
            run(
              () => browser.rename(name),
              `Couldn't rename ${browser.name}.`,
              () => setRenaming(false),
            )
          }
        />
      )}
      <Failure>{failure}</Failure>
    </>
  )
  return { buttons, under }
}

const BrowserRow = ({
  browser,
  word,
  now,
  phone,
}: {
  readonly browser: SignedInBrowser
  readonly word: string
  readonly now: number
  // Whether it is a phone paired over this computer's tunnel.
  readonly phone: boolean
}): React.JSX.Element => {
  const { buttons, under } = useRowActions(browser, word)
  return (
    <>
      <div
        className={compactRowClasses}
        data-browser={browser.id}
        // Its tile lights while a session of it is open.
        data-on={browser.connected || undefined}
      >
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <RowTile icon={phone ? Smartphone : Globe} />
          <span className="flex min-w-0 flex-col">
            <span className="settings-label">
              {browser.name}
              {browser.thisOne && <span className="settings-description"> · This browser</span>}
            </span>
            <span className={descriptionClasses}>
              {seenText(browser, now)}
              {!phone && ` · through ${word}`}
            </span>
          </span>
        </div>
        {/* This browser's own actions stand in its card above. */}
        {!browser.thisOne && buttons}
      </div>
      {under}
    </>
  )
}

// The browser this Preferences is open in, where it is one: Rename, and Sign out, which ends it on
// every machine and asks this page for a new code.
export const ThisBrowser = ({
  browser,
  word,
}: {
  readonly browser: SignedInBrowser
  readonly word: string
}): React.JSX.Element => {
  const { buttons, under } = useRowActions(browser, word)
  return (
    <div className={compactCardClasses}>
      <div className={compactRowClasses} data-on>
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <RowTile icon={Globe} />
          <span className="flex min-w-0 flex-col">
            <span className="settings-label">{browser.name}</span>
            <span className={descriptionClasses}>
              Signed in through {word}. Signing out disconnects this browser from all machines.
            </span>
          </span>
        </div>
        {buttons}
      </div>
      {under}
    </div>
  )
}

// The browser this Preferences is open in, and its machine's name; null outside a browser.
export const useThisBrowser = (
  machines: Machines,
): { readonly browser: SignedInBrowser; readonly word: string } | null => {
  const { list, wordOf } = useBrowsers(machines)
  const browser = list?.find((each) => each.thisOne)
  return browser ? { browser, word: wordOf(browser.through) } : null
}

// The link and the code once made: the link opens the sign-in page (here, outside a browser), the
// code is there to type on another computer.
const MadeLink = ({
  link,
  inBrowser,
  onNew,
  making,
}: {
  readonly link: SignInLink
  readonly inBrowser: boolean
  readonly onNew: () => void
  readonly making: boolean
}): React.JSX.Element => {
  const [spent, setSpent] = useState(() => Date.now() >= link.expiresAt)
  // Keyed by its code, so a new code starts afresh; this only turns it spent when its time is up.
  useEffect(() => {
    const timer = setTimeout(() => setSpent(true), Math.max(0, link.expiresAt - Date.now()))
    return () => clearTimeout(timer)
  }, [link.expiresAt])
  const shown = link.url.replace(/^https?:\/\//, "")
  const labelClasses = "settings-description w-23 flex-none text-control"
  return (
    <>
      <div className={`${addonRowClasses} flex-wrap`}>
        <span className={labelClasses}>Sign-in page</span>
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          {inBrowser ? (
            // Opened here, it would spend the code on a browser signed in already.
            <code className="settings-command">{shown}</code>
          ) : (
            <a
              className="button link settings-url min-h-0 max-w-full justify-start gap-1.5 p-0 text-control"
              href={link.url}
              target="_blank"
              rel="noopener noreferrer"
            >
              <span className="truncate">{shown}</span>
              <ExternalLink size={12} aria-hidden="true" className="flex-none" />
            </a>
          )}
          <span className={descriptionClasses}>
            {inBrowser
              ? "Open this link or enter the code in the other browser."
              : "Open to sign in here. On another computer, use the code or copy the link."}
          </span>
        </span>
      </div>
      <div className={addonRowClasses}>
        <span className={labelClasses}>Code</span>
        <label className="field flex min-h-8 w-58 max-w-full items-center px-2.5">
          <input
            className="field-input settings-code min-w-0 flex-1 text-body"
            aria-label="Sign-in code"
            readOnly
            value={link.code}
            onFocus={(event) => event.currentTarget.select()}
          />
        </label>
        <span className="flex-1" />
      </div>
      <div className={addonRowClasses}>
        <span className={`${descriptionClasses} flex-1`} role="status">
          {spent
            ? `Code expired at ${untilText(link.expiresAt)}. Get a new code.`
            : `Valid once until ${untilText(link.expiresAt)}.`}
        </span>
        <button type="button" className={machineActionClasses} disabled={making} onClick={onNew}>
          New code
        </button>
      </div>
    </>
  )
}

// Direct browser sign-in uses through the own machine's door when it has one, else the first that does;
// a choice of door only where more than one is open.
const SignInRow = ({
  browsers,
  doors,
  here,
  inBrowser,
  wordOf,
}: {
  readonly browsers: Browsers
  readonly doors: Readonly<Record<string, Door>>
  readonly here: string
  readonly inBrowser: boolean
  readonly wordOf: (id: string) => string
}): React.JSX.Element | null => {
  const open = Object.entries(doors)
    .filter(([, door]) => "url" in door)
    .map(([id]) => id)
  const [picked, setPicked] = useState<string | null>(null)
  const through =
    picked !== null && open.includes(picked) ? picked : open.includes(here) ? here : open[0]
  const [made, setMade] = useState<SignInLink | null>(null)
  const [showing, setShowing] = useState(false)
  const { failure, busy, run } = useAction()
  const make = (): void => {
    if (through === undefined) return
    run(
      async () => {
        const link = await browsers.signInLink(through)
        setMade(link)
        setShowing(true)
      },
      `Couldn't make a code on ${wordOf(through)}.`,
    )
  }
  if (through === undefined) return null
  return (
    <div className={settingsCardClasses}>
      <div className={`${addonRowClasses} flex-wrap`}>
        <RowTile icon={KeyRound} />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="settings-label">Direct browser sign-in</span>
          <span className={descriptionClasses}>
            Use the address for {wordOf(through)} to sign in.
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          {open.length > 1 && through !== undefined && (
            <>
              <span className="settings-description text-control" aria-hidden="true">
                through
              </span>
              <Select
                disabled={busy}
                label="Sign in through"
                labelClassName="sr-only"
                items={open.map((id) => ({ label: wordOf(id), value: id }))}
                value={through}
                onValueChange={(id) => {
                  setPicked(id)
                  setMade(null)
                }}
              />
            </>
          )}
          <button
            type="button"
            className={`${machineActionClasses} gap-1.5`}
            disabled={busy || through === undefined}
            onClick={make}
          >
            Get code
          </button>
        </span>
      </div>
      <Dialog
        open={showing}
        onOpenChange={setShowing}
        label="Direct browser sign-in"
        backdropClassName="overlay fixed inset-0 z-50"
        positionerClassName="fixed inset-0 z-50 flex items-center justify-center p-4"
        className="modal-shell flex max-h-[90dvh] w-[min(460px,calc(100vw-32px))] flex-col overflow-y-auto rounded-lg p-4"
      >
        <div className="mb-3 flex items-center justify-between gap-3">
          <DialogTitle className="modal-title m-0 text-heading font-medium">
            Direct browser sign-in
          </DialogTitle>
          <button
            type="button"
            className={machineActionClasses}
            aria-label="Close sign-in code"
            onClick={() => setShowing(false)}
          >
            <X size={16} aria-hidden />
          </button>
        </div>
        {made && (
          <MadeLink key={made.code} link={made} inBrowser={inBrowser} onNew={make} making={busy} />
        )}
        <p className="settings-description m-0 mt-3 text-control leading-5">
          Keep this code private. It gives access to your machines and terminals.
        </p>
        <Failure>{failure}</Failure>
      </Dialog>
      {!showing && <Failure>{failure}</Failure>}
    </div>
  )
}

// Direct sign-in is useful only where a machine serves its own browser page.
export const DirectSignIn = ({
  machines,
}: {
  readonly machines: Machines
}): React.JSX.Element | null => {
  const { list, doors, wordOf } = useBrowsers(machines)
  if (!machines.browsers) return null
  return (
    <SignInRow
      browsers={machines.browsers}
      doors={doors}
      here={machines.here}
      inBrowser={list?.some((browser) => browser.thisOne) ?? false}
      wordOf={wordOf}
    />
  )
}

// The minute, so "today" and "yesterday" turn over while Preferences stays open.
const useMinute = (): number => {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

// Every device signed in through the machines followed, with rename and sign-out actions.
export const BrowsersList = ({
  machines,
  phoneOrigin = null,
}: {
  readonly machines: Machines
  // This computer's address on its tunnel's relay, where it has one: a browser signed in from
  // there is a phone paired over the tunnel.
  readonly phoneOrigin?: string | null
}): React.JSX.Element | null => {
  const { list, wordOf } = useBrowsers(machines)
  const now = useMinute()
  const browsers = machines.browsers
  if (!browsers) return null
  return (
    <div className={settingsStackClasses}>
      {list === null ? (
        // Null until the first machine answers.
        <p className={`${descriptionClasses} m-0 px-0.5`}>Checking signed-in devices…</p>
      ) : list.length === 0 ? (
        <p className={`${descriptionClasses} m-0 px-0.5`}>No devices signed in.</p>
      ) : (
        <div className={compactCardClasses}>
          {list.map((browser) => (
            <BrowserRow
              key={`${browser.through}/${browser.id}`}
              browser={browser}
              word={wordOf(browser.through)}
              now={now}
              phone={phoneOrigin !== null && browser.origin === phoneOrigin}
            />
          ))}
        </div>
      )}
    </div>
  )
}
