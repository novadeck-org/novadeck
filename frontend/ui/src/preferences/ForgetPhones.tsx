import type {
  MachinePoolView,
  MachineTunnel,
  PoolForgetPlan,
  TunnelView,
} from "@novadeck/core/machine-links"
import { Checkbox } from "@novadeck/toolkit/Checkbox"
import { SubjectBar, SubjectDetail, SubjectName, SubjectSide } from "@novadeck/toolkit/SubjectBar"
import { Smartphone } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import { MachineDialog, MachineRoster } from "./MachineRoster"
import { forgetPoolDescription, phonesText, relayName } from "./tunnel-words"

const failureOf = (error: unknown): string =>
  error instanceof Error && error.message ? error.message : "Something went wrong. Try again."

/** A fresh preview binds the exact kept, excluded and away machines to one confirmation. */
export const ForgetPhones = ({
  tunnel,
  pool,
  view,
  onCancel,
  onForgot,
}: {
  readonly tunnel: MachineTunnel
  readonly pool: MachinePoolView
  readonly view: TunnelView
  readonly onCancel: () => void
  readonly onForgot: (phones: number) => void
}): React.JSX.Element => {
  useEffect(() => tunnel.pool?.follow?.(), [tunnel.pool])
  const [selected, setSelected] = useState<readonly string[]>([])
  const [plan, setPlan] = useState<PoolForgetPlan | null>(null)
  const [preparedFor, setPreparedFor] = useState<string | null>(null)
  const [planning, setPlanning] = useState(true)
  const [busy, setBusy] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [failure, setFailure] = useState<string | null>(null)
  const saving = useRef(false)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  // Identical watch snapshots do not discard a preview; a changed membership needs a new one.
  const requestKey = JSON.stringify([pool.members, selected, attempt])
  const ready = preparedFor === requestKey
  useEffect(() => {
    if (saving.current) return
    let current = true
    setPreparedFor(null)
    setPlanning(true)
    setFailure(null)
    const request = async (): Promise<void> => {
      try {
        if (!tunnel.forgetPlan || !tunnel.forgetPool)
          throw new Error("Update Novadeck here to forget phones on your machines.")
        const next = await tunnel.forgetPlan(selected)
        const all = [...next.keep, ...next.excluded, ...next.away]
        if (
          !next.keep.some((runner) => runner.id === pool.self.id) ||
          new Set(all.map((runner) => runner.id)).size !== all.length ||
          next.excluded.length !== selected.length ||
          next.excluded.some((runner) => !selected.includes(runner.id))
        )
          throw new Error("The machine list changed. Close this and try again.")
        if (!current) return
        setPlan(next)
        setPreparedFor(requestKey)
      } catch (error) {
        if (current) setFailure(failureOf(error))
      } finally {
        if (current) setPlanning(false)
      }
    }
    void request()
    return () => {
      current = false
    }
  }, [tunnel, requestKey, selected, pool.self.id])

  const choose = (id: string, leaveOut: boolean): void => {
    setPreparedFor(null)
    setSelected((previous) =>
      leaveOut ? [...previous, id].toSorted() : previous.filter((runner) => runner !== id),
    )
  }
  const confirm = (): void => {
    if (!ready || !plan || !tunnel.forgetPool || saving.current) return
    saving.current = true
    setBusy(true)
    setFailure(null)
    tunnel
      .forgetPool(plan.tx)
      .then(
        (answer) => {
          if (alive.current) onForgot(answer.phones)
        },
        (error: unknown) => {
          if (!alive.current) return
          setFailure(failureOf(error))
          setPreparedFor(null)
        },
      )
      .finally(() => {
        saving.current = false
        if (alive.current) setBusy(false)
      })
  }
  const away = new Set(plan?.away.map((runner) => runner.id))
  const excluded = new Set(plan?.excluded.map((runner) => runner.id))
  const outdated = new Set(
    pool.members
      .filter(
        (member) =>
          member.pool === "outdated" &&
          (!member.blocking || member.blocking.id === member.runner.id),
      )
      .map((member) => member.runner.id),
  )
  const rows = plan
    ? [
        pool.self,
        ...plan.keep.filter((runner) => runner.id !== pool.self.id),
        ...plan.excluded,
        ...plan.away,
      ]
    : pool.members.map((member) => member.runner)
  return (
    <MachineDialog
      subject={
        <SubjectBar>
          <SubjectSide>
            <Smartphone size={14} strokeWidth={1.5} aria-hidden="true" />
            <SubjectName>{relayName(view)}</SubjectName>
          </SubjectSide>
          <SubjectDetail end>{phonesText(view.phones)}</SubjectDetail>
        </SubjectBar>
      }
      title="Forget every phone?"
      confirm="Forget"
      onConfirm={confirm}
      onCancel={onCancel}
      busy={busy}
      disabled={!ready || planning}
      failure={failure}
    >
      <div className="flex flex-col gap-3">
        <p className="modal-description m-0 text-control leading-5">{forgetPoolDescription}</p>
        <p className="modal-description m-0 text-caption leading-5">
          Leave out any machine you no longer trust. It gets unlinked from the rest.
        </p>
        <MachineRoster
          rows={rows.map((runner) => ({
            runner,
            ...(runner.id === pool.self.id
              ? { note: "This computer" }
              : away.has(runner.id)
                ? {
                    note: `${outdated.has(runner.id) ? "Needs an update" : "Away"} · gets unlinked`,
                    warning: true,
                  }
                : excluded.has(runner.id)
                  ? { note: "Gets unlinked", warning: true }
                  : {}),
            ...(runner.id !== pool.self.id &&
              !away.has(runner.id) && {
                action: (
                  <label className="flex shrink-0 cursor-pointer items-center gap-2 settings-description text-caption">
                    <Checkbox
                      aria-label={`Leave out ${runner.name} (${runner.id})`}
                      checked={selected.includes(runner.id)}
                      disabled={busy}
                      onChange={(checked) => choose(runner.id, checked)}
                    />
                    Leave out
                  </label>
                ),
              }),
          }))}
        />
        <p className="modal-description m-0 text-caption leading-5">
          To bring one back, link it again.
        </p>
        {failure && !planning && !busy && (
          <button
            type="button"
            className="button min-h-8 self-start px-3 text-control"
            onClick={() => {
              setPreparedFor(null)
              setAttempt((previous) => previous + 1)
            }}
          >
            Try again
          </button>
        )}
      </div>
    </MachineDialog>
  )
}
