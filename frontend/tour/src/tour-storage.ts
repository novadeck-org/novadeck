// Where a run and its closing card are kept, in this window's session storage: a reload while the
// tour runs, or its closing card shows, follows them again, as their terminal survives the reload.
// Kept apart from the run's machinery, so a page can tell by these keys whether to load it.
export const storageKey = "novadeck.tour"
export const closingKey = "novadeck.tour.closing"
// Where a run's clock is, beside it, for a failure to tell what the driver last did (a story that
// never moved on past a hold long over, a loaded Windows runner, 2026-12-01): when its next tick
// is due and when it last fired, and the last event it took. Read by frontend/specs, never here.
export const clockKey = "novadeck.tour.clock"

// Whether a run or a closing card was kept: the cheap check that decides whether the machinery
// loads at startup.
export const tourKept = (): boolean => {
  try {
    return (
      sessionStorage.getItem(storageKey) !== null || sessionStorage.getItem(closingKey) !== null
    )
  } catch {
    return false
  }
}
