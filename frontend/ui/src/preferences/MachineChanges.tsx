import type {
  MachineLinks,
  MachinePoolView,
  PoolLinkPlan,
  PoolRemovePlan,
  PoolRunnerRef,
} from "@novadeck/core/machine-links"
import {
  SubjectArrow,
  SubjectBar,
  SubjectDetail,
  SubjectName,
  SubjectSide,
} from "@novadeck/toolkit/SubjectBar"
import { useCallback, useEffect, useState } from "react"

import type { Confirmation, MachineEntry } from "./machine-rows"
import { MachineDialog, MachineIcon, MachineRoster } from "./MachineRoster"
import { phonesText } from "./tunnel-words"

const changed = "The plan changed. Open it again."
const names = (runners: readonly PoolRunnerRef[], here?: string): string =>
  new Intl.ListFormat("en-GB", { style: "long", type: "conjunction" }).format(
    runners.map((r) => (r.id === here ? "this computer" : r.name)),
  )
const words = "modal-description m-0 text-body text-pretty"
const warning = "settings-note m-0 mt-3 text-control leading-5"
const caption = "m-0 mt-3 settings-description text-caption"

const useChange = (close: () => void) => {
  const [failure, setFailure] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const fail = useCallback(
    (error: unknown): void => setFailure((error instanceof Error && error.message) || changed),
    [],
  )
  const save = (work: Promise<void>): void => {
    setBusy(true)
    work.then(close, fail).finally(() => setBusy(false))
  }
  return { failure, busy, fail, save }
}

export const LinkConfirmation = ({
  links,
  self,
  pool,
  pending,
  close,
}: {
  readonly links: MachineLinks
  readonly self: PoolRunnerRef
  readonly pool: MachinePoolView | null
  readonly pending: Confirmation
  readonly close: () => void
}): React.JSX.Element => {
  const [plan, setPlan] = useState<PoolLinkPlan | null>(null)
  const { failure, busy, fail, save } = useChange(close)
  const { peer, tx, joining, phones } = pending
  const matches = (view: MachinePoolView | null | undefined): boolean =>
    view?.self.id === self.id &&
    view.confirmations.some(
      (row) =>
        row.tx === tx && row.peer === peer && row.joining === joining && row.phones === phones,
    )
  const currentPlan = matches(pool)
  useEffect(() => {
    if (pool && !currentPlan && !busy) fail(new Error(changed))
  }, [pool, busy, currentPlan, fail])
  // A lost stream invalidates the preview. Only a replacement snapshot
  // can tell us that the confirmation changed.
  if (!pool && plan) setPlan(null)
  useEffect(() => {
    if (!currentPlan || failure) return
    let current = true
    const read = async (): Promise<void> => {
      const next = await links.linkPlan?.(peer)
      if (!current) return
      if (
        !next ||
        next.request.tx !== tx ||
        next.request.joining.id !== joining ||
        next.phones !== phones
      )
        throw new Error(changed)
      setPlan(next)
    }
    void read().catch((error: unknown) => {
      if (current) fail(error)
    })
    return () => {
      current = false
    }
  }, [links, peer, tx, joining, phones, fail, currentPlan, failure])
  const request = plan?.request
  const here = self.id === joining
  const destination = request?.roster.filter((r) => r.id !== joining) ?? []
  const other = here ? destination.find((r) => r.id === peer) : request?.joining
  const target = request?.joining.name
  const rows = request
    ? [...(here ? [] : [request.joining]), ...destination].map((runner) => ({
        runner,
        ...(runner.id === self.id
          ? {
              note:
                runner.id === request.issuer ? "This computer · Made the invite" : "This computer",
            }
          : runner.id === request.issuer
            ? { note: "Made the invite" }
            : {}),
      }))
    : []
  const confirm = (): void => {
    if (!request || !links.confirmLink || !matches(links.pool?.getSnapshot()))
      return fail(new Error(changed))
    save(links.confirmLink(tx, request.digest))
  }
  const total = destination.length + 1
  const reaches =
    total === 2
      ? "both machines"
      : total === 3
        ? "all three"
        : total === 4
          ? "all four"
          : `all ${total} machines`
  return (
    <MachineDialog
      subject={
        <SubjectBar>
          <SubjectSide>
            <MachineIcon id={self.id} />
            <SubjectName>{self.name}</SubjectName>
          </SubjectSide>
          {other && (
            <>
              <SubjectArrow />
              <SubjectSide>
                <MachineIcon id={other.id} />
                <SubjectName>{other.name}</SubjectName>
              </SubjectSide>
            </>
          )}
        </SubjectBar>
      }
      title={
        other
          ? here
            ? `Link ${self.name} to ${other.name}?`
            : `Link ${other.name}?`
          : "Link machines?"
      }
      confirm="Link"
      busy={busy}
      failure={failure}
      disabled={!currentPlan || !other || !!failure || !links.confirmLink}
      onConfirm={confirm}
      onCancel={close}
    >
      {other && (
        <>
          <p className={words}>
            {target} joins{" "}
            {here && destination.length > 1
              ? `${other.name} and the machines linked to it`
              : names(destination, self.id)}
            . Phones then reach {reaches}.
          </p>
          <MachineRoster rows={rows} />
          <p className={warning} data-tone="warning">
            {here ? "" : `${target}'s `}
            {phonesText(phones)} will pair again.{" "}
            {here
              ? `The ${phones === 1 ? "phone" : "phones"} paired with ${target} ${phones === 1 ? "signs" : "sign"} out, then ${phones === 1 ? "scans" : "scan"} a new code on any of these machines.`
              : `${phones === 1 ? "It signs" : "They sign"} out of ${target}, then ${phones === 1 ? "scans" : "scan"} a new code on any of your machines.`}
          </p>
        </>
      )}
      {!other && !failure && (
        <p className={words} role="status">
          Checking linked machines…
        </p>
      )}
    </MachineDialog>
  )
}

export const RemoveMachine = ({
  links,
  machine,
  plan,
  close,
}: {
  readonly links: MachineLinks
  readonly machine: MachineEntry
  readonly plan: PoolRemovePlan | null
  readonly close: () => void
}): React.JSX.Element => {
  useEffect(() => links.pool?.follow?.(), [links.pool])
  const { id, word, through } = machine
  const { failure, busy, fail, save } = useChange(close)
  const view = links.pool?.getSnapshot()
  const cut = plan?.cut ?? []
  const keep = plan?.keep ?? []
  const leaving = [{ id, name: word }, ...cut]
  const split = cut.length > 0
  const away = plan?.away ?? []
  const confirm = (): void => {
    if (plan && links.removePool) return save(links.removePool(id, plan.tx))
    const live = links.pool?.getSnapshot()
    if (plan || live?.members.some((m) => m.runner.id === id)) return fail(new Error(changed))
    save(links.remove(id))
  }
  const detail =
    split && cut.length === 1
      ? `${names(cut)}'s only link`
      : through
        ? "through " + through
        : undefined
  return (
    <MachineDialog
      subject={
        <SubjectBar>
          <SubjectSide>
            <MachineIcon id={id} />
            <SubjectName>{word}</SubjectName>
          </SubjectSide>
          {detail && <SubjectDetail end>{detail}</SubjectDetail>}
        </SubjectBar>
      }
      title={
        `Remove ${word}?` +
        (split
          ? cut.length === 1
            ? ` ${names(cut)} goes with it`
            : ` ${cut.length} machines go with it`
          : "")
      }
      confirm={split && word.length <= 18 ? "Remove " + word : "Remove"}
      busy={busy}
      disabled={!!failure || away.length > 0 || (split && !keep.length)}
      onCancel={close}
      onConfirm={confirm}
      failure={failure}
    >
      {split && plan ? (
        <>
          {keep.length ? (
            <>
              <p className={words}>
                {cut.length === 1 && `${names(cut)} is linked only to ${word}. `}
                Removing {word} leaves {cut.length === 1 ? "the two of them" : names(leaving)}{" "}
                linked to each other, apart from {names(keep)}.
              </p>
              <p className={caption}>Keep their phones</p>
              <MachineRoster rows={leaving.map((runner) => ({ runner }))} />
              <p className={caption}>Pair phones again</p>
              <MachineRoster
                rows={keep.map((runner) => ({
                  runner,
                  ...(runner.id === view?.self.id && { note: "This computer" }),
                }))}
              />
              <p className={warning} data-tone="warning">
                {plan.phones
                  ? `${phonesText(plan.phones)} will pair again with ${names(keep)}. `
                  : ""}
                Phones stay signed in on {names(leaving)}. Sign them out there too if you need to.
              </p>
            </>
          ) : (
            <p className={words}>Update Novadeck here to see which machines stay together.</p>
          )}
        </>
      ) : (
        <p className={words}>
          {through
            ? `It's linked to ${through}, not to this computer. Removing it unlinks it from every machine, ${through} too, and your phones stop reaching it.`
            : plan
              ? "This unlinks it from every machine. Your phones stop reaching it. To bring it back, link it again."
              : links.pool && (!view || view.members.some((m) => m.runner.id === id))
                ? "This removes the link. If this machine shares phone access, it unlinks from every machine and your phones stop reaching it."
                : "This removes the link between these machines. To bring it back, link it again."}
        </p>
      )}
      {away.length > 0 && (
        <p className={warning} data-tone="warning">
          Open Novadeck on {names(away)}, then try again.
        </p>
      )}
    </MachineDialog>
  )
}
