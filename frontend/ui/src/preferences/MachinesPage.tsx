import {
  machineLinkStateText,
  machineLinkWaitingText,
  type MachineInvite,
  type MachineLink,
  type MachineLinks,
} from "@novadeck/core/machine-links"
import type { Machine, Machines } from "@novadeck/core/machines"
import { useState, useSyncExternalStore } from "react"

import { AddonFailure, AddonRow, addonRowClasses } from "./addon-parts"
import { CopyCommand } from "./CopyCommand"
import { settingsCardClasses, settingsStackClasses } from "./settings"

// Preferences > Machines (Experimental): linking this computer's runner to Novadeck runners on
// other machines. One runner others can reach makes an invite; the other pastes it to join.
// The list says how each link stands, and, where this app follows the machines, how this app
// reaches each: one that signed this app out offers to sign in again.

// How this app reaches a machine it follows, as a row says it; none where the link says it all.
const reachText = (machine: Machine): string | null => {
  switch (machine.state) {
    case "connected":
      return "This app is connected to it"
    case "connecting":
      return "This app is connecting to it"
    case "unreachable":
      return "This app can't reach it"
    case "signed-out":
      return "It signed this app out"
    case "refused":
      return "It refused this app"
    case "incompatible":
      return machine.update === "app"
        ? "It's newer than this app. Update this app to reach it"
        : `Its Novadeck is too old for this app. Update Novadeck on ${machine.word}`
    case "partly-linked":
    case "not-from-here":
      return null
  }
}

// What a failed call tells the person: the runner's own words where it gave some.
const failureOf = (error: unknown): string =>
  error instanceof Error && error.message ? error.message : "Something went wrong."

const at = (ms: number): string =>
  new Date(ms).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })

const buttonClasses = "button min-h-8 shrink-0 px-3 text-control"

const InviteRow = ({ links }: { readonly links: MachineLinks }): React.JSX.Element => {
  const [invite, setInvite] = useState<MachineInvite | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [making, setMaking] = useState(false)
  const make = (): void => {
    setMaking(true)
    setFailure(null)
    links
      .invite()
      .then(setInvite, (error: unknown) => setFailure(failureOf(error)))
      .finally(() => setMaking(false))
  }
  return (
    <div className={settingsCardClasses}>
      <AddonRow
        scope="machines"
        id="invite"
        label="Invite another runner"
        description="Makes a code another Novadeck runner joins with, good once for ten minutes. Only a runner others can reach makes one: it needs NOVADECK_PUBLIC_URL."
      >
        <button
          type="button"
          className={buttonClasses}
          aria-describedby="machines-invite-description"
          disabled={making}
          onClick={make}
        >
          {invite ? "New invite" : "Make invite"}
        </button>
      </AddonRow>
      {invite && (
        <div className={addonRowClasses}>
          <span className="flex min-w-0 flex-1 flex-col gap-1.5">
            <CopyCommand command={invite.code} label={`Invite to ${invite.runnerName}`} />
            <span className="settings-description text-control">
              Good until {at(invite.expiresAt)}. Paste it into the other runner's Preferences &gt;
              Machines, or give it to its command after join.
            </span>
          </span>
        </div>
      )}
      {failure && (
        <div className={addonRowClasses}>
          <AddonFailure>{failure}</AddonFailure>
        </div>
      )}
    </div>
  )
}

const JoinRow = ({ links }: { readonly links: MachineLinks }): React.JSX.Element => {
  const [code, setCode] = useState("")
  const [failure, setFailure] = useState<string | null>(null)
  const [joined, setJoined] = useState<string | null>(null)
  const [joining, setJoining] = useState(false)
  const join = (event: React.FormEvent): void => {
    event.preventDefault()
    if (!code.trim()) return
    setJoining(true)
    setFailure(null)
    setJoined(null)
    links
      .join(code)
      .then(
        (machine) => {
          setCode("")
          setJoined(`Linked to ${machine.name}.`)
        },
        (error: unknown) => setFailure(failureOf(error)),
      )
      .finally(() => setJoining(false))
  }
  return (
    <form className={settingsCardClasses} onSubmit={join}>
      <AddonRow
        scope="machines"
        id="join"
        label="Join a runner"
        description="Paste the invite code another runner made, to link this one to it."
      />
      <div className={addonRowClasses}>
        <label className="field flex min-h-8 min-w-0 flex-1 items-center px-2.5">
          <input
            className="field-input min-w-0 flex-1 text-control"
            aria-label="Invite code"
            aria-describedby="machines-join-description"
            placeholder="wss://…#ndi_…"
            spellCheck={false}
            autoComplete="off"
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
        </label>
        <button type="submit" className={buttonClasses} disabled={joining || !code.trim()}>
          Join
        </button>
      </div>
      {(failure || joined) && (
        <div className={addonRowClasses}>
          {failure ? (
            <AddonFailure>{failure}</AddonFailure>
          ) : (
            <span className="settings-description text-control" role="status">
              {joined}
            </span>
          )}
        </div>
      )}
    </form>
  )
}

const MachineRow = ({
  machine,
  links,
  followed,
  signIn,
}: {
  readonly machine: MachineLink
  readonly links: MachineLinks
  // How this app reaches it, where it follows the machines.
  readonly followed?: Machine | undefined
  readonly signIn?: Machines["signIn"]
}): React.JSX.Element => {
  const [renaming, setRenaming] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const run = (work: () => Promise<unknown>, after?: () => void): void => {
    setBusy(true)
    setFailure(null)
    work()
      .then(after, (error: unknown) => setFailure(failureOf(error)))
      .finally(() => setBusy(false))
  }
  const where = machine.url === null ? "Dials this runner" : `Dialled at ${machine.url}`
  const named = machine.word === machine.name ? "" : ` · calls itself ${machine.name}`
  return (
    <div className={settingsCardClasses}>
      <AddonRow
        scope="machine"
        id={machine.id}
        label={machine.word}
        description={[
          machineLinkStateText[machine.state],
          machineLinkWaitingText(machine.waiting),
          followed ? reachText(followed) : null,
          `${where}${named}`,
        ]
          .filter((part) => part !== null)
          .join(" · ")}
      >
        <span className="flex shrink-0 gap-2">
          {followed?.state === "signed-out" && signIn && (
            <button
              type="button"
              className={buttonClasses}
              aria-label={`Sign in to ${machine.word} again`}
              disabled={busy}
              onClick={() =>
                run(async () => {
                  if (!(await signIn(machine.id)))
                    throw new Error(`${machine.word} didn't let this app in. Try again later.`)
                })
              }
            >
              Sign in again
            </button>
          )}
          <button
            type="button"
            className={buttonClasses}
            aria-label={`Rename ${machine.word}`}
            aria-expanded={renaming !== null}
            disabled={busy}
            onClick={() => setRenaming(renaming === null ? machine.word : null)}
          >
            Rename
          </button>
          <button
            type="button"
            className={buttonClasses}
            aria-label={`Remove ${machine.word}`}
            disabled={busy}
            onClick={() => run(() => links.remove(machine.id))}
          >
            Remove
          </button>
        </span>
      </AddonRow>
      {renaming !== null && (
        <form
          className={addonRowClasses}
          onSubmit={(event) => {
            event.preventDefault()
            run(
              () => links.rename(machine.id, renaming),
              () => setRenaming(null),
            )
          }}
        >
          <label className="field flex min-h-8 min-w-0 flex-1 items-center px-2.5">
            <input
              className="field-input min-w-0 flex-1 text-control"
              aria-label={`New word for ${machine.word}`}
              // Opened by the person's own press of Rename, so the field takes the focus.
              // eslint-disable-next-line jsx-a11y/no-autofocus -- opened by a press, as above
              autoFocus
              maxLength={64}
              spellCheck={false}
              value={renaming}
              onChange={(event) => setRenaming(event.target.value)}
            />
          </label>
          <button type="submit" className={buttonClasses} disabled={busy || !renaming.trim()}>
            Save
          </button>
        </form>
      )}
      {failure && (
        <div className={addonRowClasses}>
          <AddonFailure>{failure}</AddonFailure>
        </div>
      )}
    </div>
  )
}

// No machine followed, for a page whose app follows none.
const noMachines: readonly Machine[] = []
const noFollowing = {
  subscribe: () => () => {},
  getSnapshot: () => noMachines,
}

// Making an invite, and joining with one: the page's first section.
export const MachineLinking = ({ links }: { readonly links: MachineLinks }): React.JSX.Element => (
  <div className={settingsStackClasses}>
    <InviteRow links={links} />
    <JoinRow links={links} />
  </div>
)

// The linked machines, each with how its link stands: the page's second section.
export const LinkedMachines = ({
  links,
  machines: following,
}: {
  readonly links: MachineLinks
  // The machines this app follows, by how it reaches each; absent where it follows none.
  readonly machines?: Machines
}): React.JSX.Element => {
  const machines = useSyncExternalStore(links.list.subscribe, links.list.getSnapshot)
  const followed = useSyncExternalStore(
    following?.list.subscribe ?? noFollowing.subscribe,
    following?.list.getSnapshot ?? noFollowing.getSnapshot,
  )
  return machines.length === 0 ? (
    <p className="settings-description m-0 text-control">No machine is linked yet.</p>
  ) : (
    <div className={settingsStackClasses}>
      {machines.map((machine) => (
        <MachineRow
          key={machine.id}
          machine={machine}
          links={links}
          followed={followed.find((each) => each.id === machine.id)}
          {...(following?.signIn && { signIn: following.signIn })}
        />
      ))}
    </div>
  )
}
