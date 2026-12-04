// Which runner's backend (slice) an id belongs to, as the slices reported it
// (architecture/multi-runner-frontend.md, 2). Ids stay as each runner made them, with no prefix:
// the composite keeps a map of each kind from what every slice told of, and routes a call by it.
// Where two slices tell of the same id, the own runner's wins, and the other is logged.

export type Route<Slice> = {
  // Notes that `slice` told of `id`. A claim to an id another slice holds is refused and logged,
  // but the own runner's, which takes the id over from another (logged too).
  readonly note: (id: string, slice: Slice) => void
  readonly forget: (id: string) => void
  // The slice that told of `id`; undefined for one no slice told of.
  readonly of: (id: string) => Slice | undefined
  // Counts each change of which slice holds an id, for what is worked out from the map.
  readonly version: () => number
  // The ids `slice` holds now.
  readonly held: (slice: Slice) => readonly string[]
}

export const createRoute = <Slice>(
  kind: string,
  own: Slice,
  // Says which slice a duplicate came from, for the log.
  name: (slice: Slice) => string,
): Route<Slice> => {
  const slices = new Map<string, Slice>()
  let version = 0
  return {
    note: (id, slice) => {
      const held = slices.get(id)
      if (held === slice) return
      if (held === undefined) {
        slices.set(id, slice)
        version += 1
        return
      }
      if (slice === own) {
        console.warn(
          `Novadeck: ${name(held)} told of ${kind} ${id}, which this computer's runner has too; this computer's stands.`,
        )
        slices.set(id, own)
        version += 1
        return
      }
      // The own runner's stands; between two others, the first to tell of it.
      console.warn(
        held === own
          ? `Novadeck: ${name(slice)} told of ${kind} ${id}, which this computer's runner has too; this computer's stands.`
          : `Novadeck: ${name(slice)} told of ${kind} ${id}, which ${name(held)} has too; ${name(held)}'s stands.`,
      )
    },
    forget: (id) => {
      if (slices.delete(id)) version += 1
    },
    of: (id) => slices.get(id),
    version: () => version,
    held: (slice) => [...slices].filter(([, each]) => each === slice).map(([id]) => id),
  }
}
