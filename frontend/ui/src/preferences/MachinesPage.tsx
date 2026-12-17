import {
  machineLinkStateText,
  machineLinkWaitingText,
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
import { ChevronRight, ServerCog } from "lucide-react"
import { useEffect, useState, useSyncExternalStore } from "react"

import { AddonFailure, AddonRow, addonRowClasses } from "./addon-parts"
import { compactCardClasses } from "./CompactRows"
import { machineRows, phoneNote, type Confirmation, type MachineEntry } from "./machine-rows"
import { LinkConfirmation, RemoveMachine } from "./MachineChanges"
import { MachineIcon } from "./MachineRoster"
import { ServerSetup } from "./ServerSetup"
import { ServerUpdateRow } from "./ServerUpdate"
import { machineActionClasses, settingsCardClasses, settingsStackClasses } from "./settings"

// Preferences > Machines (Experimental): linking this computer's runner to Novadeck runners on
// other machines. Paste an invite from the other runner to join it.
// The list says how each link stands, and, where this app follows the machines, how this app
// reaches each: one that signed this app out offers to sign in again. Where it follows them, a
// machine added here is linked to every other one followed, a pair that isn't can be finished
// from its row, and a rename takes on every machine (`MachineLinking`).

// How this app reaches a machine it follows, as a row says it; none where the link says it all.
const reachText = (machine: Machine): string | null => {
  switch (machine.state) {
    case "connected":
      return "App connected"
    case "connecting":
      return "App connecting"
    case "unreachable":
      return "This app can't reach it"
    case "signed-out":
      return "App signed out"
    case "refused":
      return "App connection refused"
    case "incompatible":
      return machine.update === "app"
        ? "Update this app to connect"
        : `Update Novadeck on ${machine.word}`
    case "partly-linked":
    case "not-from-here":
      return null
  }
}

// What a failed call tells the person: the runner's own words where it gave some.
const failureOf = (error: unknown): string =>
  error instanceof Error && error.message ? error.message : "Something went wrong."

// What linking a machine to the others came to, as the person is told; none where all went.
const linkedText = (result: LinkingResult, added: boolean): string | null => {
  if (result.unreached)
    return added
      ? `Linked to ${result.word}. Once it connects, choose Finish to link your other machines.`
      : `Can't reach ${result.word}. Try again when it's online.`
  const failed = result.failed.map(
    ({ word, why }) => `Couldn't link ${result.word} to ${word}. ${why}`,
  )
  const linked = !added
    ? []
    : result.linked.length > 0
      ? [`Linked to ${result.word}, and ${result.word} to ${result.linked.join(", ")}.`]
      : [`Linked to ${result.word}.`]
  if (failed.length > 0) return [...linked, ...failed, "Choose Finish to try again."].join(" ")
  return linked.length > 0 ? linked.join(" ") : null
}

const noPool = { subscribe: () => () => {}, getSnapshot: () => null }

const usePool = (links: MachineLinks): MachinePoolView | null => {
  const store = links.pool ?? noPool
  return useSyncExternalStore(store.subscribe, store.getSnapshot)
}

type Review = { readonly self: MachinePoolView["self"]; readonly pending: Confirmation }

const LinkMachine = ({
  links,
  linking,
  pool,
}: {
  readonly links: MachineLinks
  readonly linking: Linking | undefined
  readonly pool: MachinePoolView | null
}): React.JSX.Element => {
  const [setup, setSetup] = useState(false)
  const [code, setCode] = useState("")
  const [failure, setFailure] = useState<string | null>(null)
  const [joined, setJoined] = useState<string | null>(null)
  const [joining, setJoining] = useState(false)
  // Only surface a sign-out decision automatically for the just-redeemed
  // invite. A later upgrade or reconnect waits for Confirm on the row.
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
        label="Link a remote runner"
        icon={<ServerCog size={16} aria-hidden />}
        description={
          <>
            Run <code>novadeck-server invite</code> on the server and paste the code here.
          </>
        }
      >
        <button
          type="button"
          className={machineActionClasses}
          aria-label="Set up a server"
          onClick={() => setSetup(true)}
        >
          Set up a server <ChevronRight size={14} aria-hidden />
        </button>
      </AddonRow>
      {setup && <ServerSetup close={() => setSetup(false)} />}
      <div className="flex min-w-0 items-center gap-2 px-4 pb-3">
        <label className="field flex min-h-8 min-w-0 flex-1 items-center px-2.5">
          <input
            className="field-input min-w-0 flex-1 text-control"
            aria-label="Invite code"
            aria-describedby="machines-join-description"
            placeholder="Invite code"
            spellCheck={false}
            autoComplete="off"
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
        </label>
        <button type="submit" className={machineActionClasses} disabled={joining || !code.trim()}>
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
      ? "Incoming connection"
      : link.url
    : through
      ? `Through ${through}`
      : "Linked to your machines"
  const named = !link || machine.word === link.name ? "" : ` · reported name ${link.name}`
  return (
    <>
      <AddonRow
        scope="machine"
        id={machine.id}
        label={machine.word}
        icon={<MachineIcon id={machine.id} />}
        description={[
          link
            ? machineLinkStateText[link.state]
            : through
              ? machine.away
                ? "Away"
                : "Connected"
              : null,
          machineLinkWaitingText(link?.waiting),
          followed && !(followed.state === "connected" && link?.state === "connected")
            ? reachText(followed)
            : null,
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
              className={machineActionClasses}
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
              className={machineActionClasses}
              aria-label={`Sign in to ${machine.word} again`}
              disabled={busy}
              onClick={() =>
                run(async () => {
                  if (!(await signIn(machine.id)))
                    throw new Error(`${machine.word} refused sign-in. Try again later.`)
                })
              }
            >
              Sign in again
            </button>
          )}
          {linking && unlinked?.length ? (
            <button
              type="button"
              className={machineActionClasses}
              aria-label={`Finish linking ${machine.word}`}
              disabled={busy}
              onClick={finish}
            >
              Finish
            </button>
          ) : null}
          <button
            type="button"
            className={machineActionClasses}
            aria-label={`Rename ${machine.word}`}
            aria-expanded={renaming !== null}
            disabled={busy}
            onClick={() => setRenaming(renaming === null ? machine.word : null)}
          >
            Rename
          </button>
          <button
            type="button"
            className={machineActionClasses}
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
              aria-label={`New name for ${machine.word}`}
              // Opened by the person's own press of Rename, so the field takes the focus.
              // eslint-disable-next-line jsx-a11y/no-autofocus -- opened by a press, as above
              autoFocus
              maxLength={64}
              spellCheck={false}
              value={renaming}
              onChange={(event) => setRenaming(event.target.value)}
            />
          </label>
          <button
            type="submit"
            className={machineActionClasses}
            disabled={busy || !renaming.trim()}
          >
            Save
          </button>
        </form>
      )}
      {failure && (
        <div className={addonRowClasses}>
          <AddonFailure>{failure}</AddonFailure>
        </div>
      )}
    </>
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

// Keep the invite form available even when there are no linked machines.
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
      <LinkMachine links={links} linking={linking} pool={pool} />
      {rows.length > 0 && (
        <div className={compactCardClasses}>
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
      description="Reload this window to show linked machines and sign in browsers. Your terminals keep running."
    >
      <button
        type="button"
        className={machineActionClasses}
        aria-describedby="machines-reload-description"
        onClick={reload}
      >
        Reload
      </button>
    </AddonRow>
  </div>
)
