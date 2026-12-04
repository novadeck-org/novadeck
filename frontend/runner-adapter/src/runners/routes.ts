// Which runner's backend (slice) an id belongs to, as the slices reported it
// (architecture/multi-runner-frontend.md, 2). Ids stay as each runner made them, with no prefix:
// the composite keeps a map of each kind from what every slice told of, and routes a call by it.
// Where two slices tell of the same id, the own runner's wins, and the other is logged.

export type Route<Slice> = {
  // Notes that `slice` told of `id`. Another slice's claim to an id the own runner's holds is
  // refused and logged; the own runner's claim takes an id over from another.
  readonly note: (id: string, slice: Slice) => void
  readonly forget: (id: string) => void
  // The slice that told of `id`; undefined for one no slice told of.
  readonly of: (id: string) => Slice | undefined
}

export const createRoute = <Slice>(
  kind: string,
  own: Slice,
  // Says which slice a duplicate came from, for the log.
  name: (slice: Slice) => string,
): Route<Slice> => {
  const slices = new Map<string, Slice>()
  return {
    note: (id, slice) => {
      const held = slices.get(id)
      if (held === undefined || held === slice) {
        slices.set(id, slice)
        return
      }
      if (held === own) {
        console.warn(
          `Novadeck: ${name(slice)} told of ${kind} ${id}, which this computer's runner has too; this computer's stands.`,
        )
        return
      }
      if (slice === own)
        console.warn(
          `Novadeck: ${name(held)} told of ${kind} ${id}, which this computer's runner has too; this computer's stands.`,
        )
      slices.set(id, slice === own ? own : held)
    },
    forget: (id) => void slices.delete(id),
    of: (id) => slices.get(id),
  }
}
