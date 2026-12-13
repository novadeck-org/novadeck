import {
  machineLinkStateText,
  machineLinkWaitingText,
  type MachineInvite,
  type MachinePoolView,
  type PoolRemovePlan,
  type MachineLinks,
} from "@novadeck/core/machine-links"
import type {
  LinkingResult,
  Machine,
  MachineLinking as Linking,
  Machines,
} from "@novadeck/core/machines"
import type { ServerUpdate, ServerUpdates } from "@novadeck/core/server-update"
import { useEffect, useState, useSyncExternalStore } from "react"

import { AddonFailure, AddonRow, addonRowClasses } from "./addon-parts"
import { CopyCommand } from "./CopyCommand"
import { machineRows, phoneNote, type Confirmation, type MachineEntry } from "./machine-rows"
import { LinkConfirmation, RemoveMachine } from "./MachineChanges"
import { ServerUpdateRow } from "./ServerUpdate"
import { settingsCardClasses, settingsStackClasses } from "./settings"

// Preferences > Machines (Experimental): linking this computer's runner to Novadeck runners on
// other machines. One runner others can reach makes an invite; the other pastes it to join.
// The list says how each link stands, and, where this app follows the machines, how this app
// reaches each: one that signed this app out offers to sign in again. Where it follows them, a
// machine added here is linked to every other one followed, a pair that isn't can be finished
// from its row, and a rename takes on every machine (`MachineLinking`).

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
// A row's own Rename and Remove, quiet until hovered.
const quietClasses = "button ghost min-h-8 shrink-0 px-2.5 text-control"

// What linking a machine to the others came to, as the person is told; none where all went.
const linkedText = (result: LinkingResult, added: boolean): string | null => {
  if (result.unreached)
    return added
      ? `Linked to ${result.word}. Once this app reaches it, use Finish on its row to link it to the other machines.`
      : `This app can't reach ${result.word} now. Try again once it can.`
  const failed = result.failed.map(
    ({ word, why }) => `Couldn't link ${result.word} to ${word}. ${why}`,
  )
  const linked = !added
    ? []
    : result.linked.length > 0
      ? [`Linked to ${result.word}, and ${result.word} to ${result.linked.join(", ")}.`]
      : [`Linked to ${result.word}.`]
  if (failed.length > 0) return [...linked, ...failed, "Try Finish on its row later."].join(" ")
  return linked.length > 0 ? linked.join(" ") : null
}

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
        description="Makes a code another Novadeck runner joins with, good once for ten minutes. Only a runner others can reach makes one: this computer once you let other devices reach it, or a server with NOVADECK_PUBLIC_URL set."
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

const noPool = { subscribe: () => () => {}, getSnapshot: () => null }

const usePool = (links: MachineLinks): MachinePoolView | null => {
  const store = links.pool ?? noPool
  return useSyncExternalStore(store.subscribe, store.getSnapshot)
}

type Review = { readonly self: MachinePoolView["self"]; readonly pending: Confirmation }

const JoinRow = ({
  links,
  linking,
}: {
  readonly links: MachineLinks
  // Where this app follows the machines: the machine added is linked to every one followed.
  readonly linking?: Linking | undefined
}): React.JSX.Element => {
  const [code, setCode] = useState("")
  const [failure, setFailure] = useState<string | null>(null)
  const [joined, setJoined] = useState<string | null>(null)
  const [joining, setJoining] = useState(false)
  // Only surface a sign-out decision automatically for the just-redeemed
  // invite. A later upgrade or reconnect waits for Confirm on the row.
  const pool = usePool(links)
  const [fresh, setFresh] = useState<string | null>(null)
  const [review, setReview] = useState<Review | null>(null)
  const pending = pool?.confirmations.find((entry) => entry.peer === fresh)
  if (pool && pending && links.linkPlan && links.confirmLink) {
    setReview({ self: pool.self, pending })
    setFresh(null)
  }
  useEffect(() => {
    if (!fresh) return
    const timer = setTimeout(() => setFresh(null), 30_000)
    return () => clearTimeout(timer)
  }, [fresh])
  const join = (event: React.FormEvent): void => {
    event.preventDefault()
    if (!code.trim()) return
    setFresh(null)
    setReview(null)
    setJoining(true)
    setFailure(null)
    setJoined(null)
    const joinedText = linking
      ? linking.add(code, setFresh).then((result) => linkedText(result, true))
      : links.join(code).then((machine) => {
          setFresh(machine.id)
          return `Linked to ${machine.name}.`
        })
    joinedText
      .then(
        (text) => {
          setCode("")
          setJoined(text)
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
        label={linking ? "Add a machine" : "Join a runner"}
        description={
          linking
            ? "Paste an invite code from another machine's runner. This computer links to it, then links it to every other machine this app follows."
            : "Paste the invite code another runner made, to link this one to it."
        }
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
          {linking ? "Add" : "Join"}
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
      {review && (
        <LinkConfirmation
          key={review.pending.tx}
          links={links}
          pool={pool}
          {...review}
          close={() => setReview(null)}
        />
      )}
    </form>
  )
}

const MachineRow = ({
  machine,
  pool,
  links,
  onReview,
  followed,
  signIn,
  linking,
  unlinked,
  server,
  servers,
}: {
  readonly machine: MachineEntry
  readonly onReview: (review: Review) => void
  readonly pool: MachinePoolView | null
  readonly links: MachineLinks
  // Its update, where it's a server and the backend can update one.
  readonly server?: ServerUpdate | undefined
  readonly servers?: ServerUpdates | undefined
  // How this app reaches it, where it follows the machines.
  readonly followed?: Machine | undefined
  readonly signIn?: Machines["signIn"]
  // Where it follows them: linking the machines to each other, and the words of those this one
  // isn't linked to.
  readonly linking?: Linking | undefined
  readonly unlinked?: readonly string[] | undefined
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
  const finish = (): void =>
    run(async () => {
      const told = linkedText(await linking!.finish(machine.id), false)
      if (told) throw new Error(told)
    })
  const [removing, setRemoving] = useState<PoolRemovePlan | null | undefined>()
  const { link, member, confirmation, through } = machine
  const remove = (): void => {
    if (!member) return setRemoving(null)
    run(async () => {
      if (!links.removePlan || !links.removePool)
        throw new Error("Update Novadeck to remove this machine.")
      setRemoving(await links.removePlan(machine.id))
    })
  }
  const note = phoneNote(machine, pool?.self)
  const where = link
    ? link.url === null
      ? "Dials this runner"
      : `Dialled at ${link.url}`
    : through
      ? `Through ${through}`
      : "Linked to your machines"
  const named = !link || machine.word === link.name ? "" : ` · calls itself ${link.name}`
  return (
    <div className={settingsCardClasses}>
      <AddonRow
        scope="machine"
        id={machine.id}
        label={machine.word}
        description={[
          link
            ? machineLinkStateText[link.state]
            : through
              ? machine.away
                ? "Away"
                : "Connected"
              : null,
          machineLinkWaitingText(link?.waiting),
          followed ? reachText(followed) : null,
          unlinked?.length ? `Not linked to ${unlinked.join(", ")}` : null,
          `${where}${named}`,
        ]
          .filter((part) => part !== null)
          .join(" · ")}
        note={
          note && (
            <span
              className={
                note.muted
                  ? "settings-description text-control leading-5"
                  : "settings-note text-control leading-5"
              }
              {...(!note.muted && { "data-tone": "warning" })}
            >
              {note.text}
            </span>
          )
        }
      >
        <span className="flex max-w-full shrink-0 flex-wrap gap-2">
          {pool && confirmation && links.linkPlan && links.confirmLink && (
            <button
              type="button"
              className={buttonClasses}
              aria-label={`Confirm linking ${machine.word}`}
              disabled={busy}
              onClick={() => onReview({ self: pool.self, pending: confirmation })}
            >
              Confirm…
            </button>
          )}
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
          {linking && unlinked?.length ? (
            <button
              type="button"
              className={buttonClasses}
              aria-label={`Finish linking ${machine.word}`}
              disabled={busy}
              onClick={finish}
            >
              Finish
            </button>
          ) : null}
          <button
            type="button"
            className={quietClasses}
            aria-label={`Rename ${machine.word}`}
            aria-expanded={renaming !== null}
            disabled={busy}
            onClick={() => setRenaming(renaming === null ? machine.word : null)}
          >
            Rename
          </button>
          <button
            type="button"
            className={quietClasses}
            aria-label={`Remove ${machine.word}`}
            disabled={busy}
            onClick={remove}
          >
            Remove
          </button>
        </span>
      </AddonRow>
      {removing !== undefined && (
        <RemoveMachine
          links={links}
          machine={machine}
          plan={removing}
          close={() => setRemoving(undefined)}
        />
      )}
      {server && servers && (
        <ServerUpdateRow
          update={server}
          updates={servers}
          id={machine.id}
          word={machine.word}
          // Its update's state comes over the own runner's link to it, so that link says
          // whether the state is fresh.
          reachable={link?.state === "connected"}
        />
      )}
      {renaming !== null && (
        <form
          className={addonRowClasses}
          onSubmit={(event) => {
            event.preventDefault()
            run(
              () =>
                linking ? linking.rename(machine.id, renaming) : links.rename(machine.id, renaming),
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
const noUnlinked: Readonly<Record<string, readonly string[]>> = {}
const noServerUpdates: Readonly<Record<string, ServerUpdate>> = {}
const noServers = {
  subscribe: () => () => {},
  getSnapshot: () => noServerUpdates,
}
const noLinking = {
  subscribe: () => () => {},
  getSnapshot: () => noUnlinked,
}

// Making an invite, and joining with one: the page's first section.
export const MachineLinking = ({
  links,
  machines,
}: {
  readonly links: MachineLinks
  // The machines this app follows; absent where it follows none.
  readonly machines?: Machines
}): React.JSX.Element => (
  <div className={settingsStackClasses}>
    <InviteRow links={links} />
    <JoinRow links={links} linking={machines?.linking} />
  </div>
)

// The linked machines, each with how its link stands: the page's second section.
export const LinkedMachines = ({
  links,
  machines: following,
  servers,
}: {
  readonly links: MachineLinks
  // The machines this app follows, by how it reaches each; absent where it follows none.
  readonly machines?: Machines
  // Updating those that are servers; absent where the backend can't.
  readonly servers?: ServerUpdates
}): React.JSX.Element => {
  const updates = useSyncExternalStore(
    servers?.linked.subscribe ?? noServers.subscribe,
    servers?.linked.getSnapshot ?? noServers.getSnapshot,
  )
  const machines = useSyncExternalStore(links.list.subscribe, links.list.getSnapshot)
  const pool = usePool(links)
  const rows = machineRows(machines, pool)
  const followed = useSyncExternalStore(
    following?.list.subscribe ?? noFollowing.subscribe,
    following?.list.getSnapshot ?? noFollowing.getSnapshot,
  )
  const linking = following?.linking
  const unlinked = useSyncExternalStore(
    linking?.unlinked.subscribe ?? noLinking.subscribe,
    linking?.unlinked.getSnapshot ?? noLinking.getSnapshot,
  )
  const wordOf = (id: string): string =>
    followed.find((each) => each.id === id)?.word ??
    machines.find((each) => each.id === id)?.word ??
    "another machine"
  // A review outlives its row if the link changes on another screen.
  const [review, setReview] = useState<Review | null>(null)
  return (
    <div className={settingsStackClasses}>
      {rows.length === 0 && (
        <p className="settings-description m-0 text-control">No machine is linked yet.</p>
      )}
      {rows.map((machine) => (
        <MachineRow
          key={machine.id}
          machine={machine}
          onReview={setReview}
          pool={pool}
          links={links}
          followed={machine.link && followed.find((each) => each.id === machine.id)}
          {...(following?.signIn && { signIn: following.signIn })}
          linking={machine.link && linking}
          unlinked={unlinked[machine.id]?.map(wordOf)}
          server={updates[machine.id]}
          servers={servers}
        />
      ))}
      {review && (
        <LinkConfirmation
          key={review.pending.tx}
          links={links}
          pool={pool}
          {...review}
          close={() => setReview(null)}
        />
      )}
    </div>
  )
}

// Machines came on after this window opened. A window follows the other machines only where the
// switch was on as it started (connectRunnerBackend), which keeps the app as it was before
// machines while the switch is off; a reload starts it again following them. The runner, and
// every terminal on it, keep running.
export const ReloadToFollow = ({ reload }: { readonly reload: () => void }): React.JSX.Element => (
  <div className={settingsCardClasses}>
    <AddonRow
      scope="machines"
      id="reload"
      label="Reload to see your machines"
      description="Machines came on after this window opened. Reload it to see your other machines and sign in browsers here. Your terminals keep running."
    >
      <button
        type="button"
        className={buttonClasses}
        aria-describedby="machines-reload-description"
        onClick={reload}
      >
        Reload
      </button>
    </AddonRow>
  </div>
)
