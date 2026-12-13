import type { PoolView, RunnerRef } from "@novadeck/protocol"

// JSON escapes a control or an unpaired surrogate as six bytes. Keep names
// within three bytes per UTF-16 unit, including in repeated blocker and cut
// entries. Only touch display copies, never the identity bound to a vote.
const display = ({ id, name }: RunnerRef): RunnerRef => ({
  id,
  name: name.replace(/[\p{Cc}\p{Cs}]/gu, "\uFFFD"),
})

const change = (value: PoolView["change"]): PoolView["change"] =>
  value && {
    ...value,
    coordinator: display(value.coordinator),
    target: value.target && display(value.target),
    cut: value.cut.map(display),
    pending: value.pending.map(display),
  }

export const displayPool = (view: PoolView): PoolView => ({
  ...view,
  self: display(view.self),
  members: view.members.map((row) => ({
    ...row,
    runner: display(row.runner),
    ...(row.blocking && { blocking: display(row.blocking) }),
  })),
  requests: view.requests.map((row) => ({ ...row, peer: display(row.peer) })),
  admissions: view.admissions.map((row) => ({
    ...row,
    joining: display(row.joining),
    sponsor: display(row.sponsor),
  })),
  change: change(view.change),
  lastChange: change(view.lastChange),
})
