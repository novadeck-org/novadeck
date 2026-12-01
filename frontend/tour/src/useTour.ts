import type { AgentName } from "@novadeck/core/harnesses"
import { useCallback, useMemo, useState, useSyncExternalStore } from "react"

import {
  agentChanged,
  offerTour,
  startingTour,
  tourAgent,
  tourAgentNote,
  tourFailed,
  type TourAgentNote,
  type TourConsent,
} from "./consent"
import { startTour, type TourEffects, type TourStarted } from "./start"
import type { TourHost } from "./tour-host"

const never = (): (() => void) => () => {}
const off = { state: "off" } as const

export type TourOffer = {
  // The consent while it is offered, null otherwise.
  readonly consent: TourConsent | null
  // Where Pi's download stands for the tour: under way, failed, or ready to start.
  readonly agent: TourAgentNote
  // Opens the consent, and starts Pi's download (where the backend downloads it for the tour; a
  // runner with a Nova switch started it as Nova was switched on), so it is usually in place
  // before the person presses Start.
  readonly offer: () => void
  readonly start: () => void
  // Tries Pi's download again, once it failed.
  readonly retry: () => void
  readonly close: () => void
}

/**
 * The tour as the app offers it: the consent, and starting the run once the person agrees.
 * The consent closes once the tour's project and terminal are open; one the backend refused
 * stays open with its reason. Absent (`undefined`) where the backend has no tour (one whose
 * runner is older than the tour on Pi).
 */
export const useTour = (
  { backend, commands }: Pick<TourHost, "backend" | "commands">,
  // A run started, for the tour's driver to follow.
  onStarted: (agent: AgentName, started: TourStarted) => void,
): TourOffer | undefined => {
  const [consent, setConsent] = useState<TourConsent | null>(null)
  const { tour, nova } = backend
  const fetched = useSyncExternalStore(
    tour?.agent.subscribe ?? never,
    () => tour?.agent.getSnapshot() ?? off,
  )
  const agent = useMemo((): TourAgentNote => tourAgentNote(fetched), [fetched])
  // Where Nova still has a switch (a runner before revision 33, with no `download`), it switched
  // off (here, in another window or on another device) takes the tour away: an offer still open
  // closes, as nothing would download for it; a run already starting goes on.
  const switched = tour?.download === undefined
  const novaOn = useSyncExternalStore(
    switched ? (nova?.enabled.subscribe ?? never) : never,
    () => !switched || (nova?.enabled.getSnapshot() ?? false),
  )
  if (!novaOn && consent && !consent.starting) setConsent(null)
  // As Pi's state changes, an error about starting it is dropped (see `agentChanged`).
  const [seen, setSeen] = useState(agent.step)
  if (seen !== agent.step) {
    setSeen(agent.step)
    setConsent((current) => current && agentChanged(current))
  }
  // Starts or tries again Pi's download: the backend's own call, or, where Nova still has a
  // switch, switching it on again. One under way or in place goes on.
  const download = useCallback(
    () => (tour?.download ? tour.download() : nova?.set(true)),
    [tour, nova],
  )
  const offer = useCallback(() => {
    tour?.download?.()
    // One already starting stays as it is.
    setConsent((current) => (current?.starting ? current : offerTour()))
  }, [tour])
  const start = useCallback(() => {
    if (!tour || !consent || consent.starting || agent.step !== "ready") return
    setConsent(startingTour(consent))
    const effects: TourEffects = {
      tour,
      openTour: ({ directory, removed }) =>
        commands.openProjectInPlace({ name: "Tour", directory, replaces: removed }),
      add: (options) => commands.add(options),
    }
    startTour(effects).then(
      (started) => {
        setConsent(null)
        onStarted(tourAgent, started)
      },
      (error: unknown) => setConsent((current) => current && tourFailed(current, error)),
    )
  }, [tour, consent, agent, commands, onStarted])
  return useMemo(
    () =>
      tour && {
        consent,
        agent,
        offer,
        start,
        retry: download,
        close: () => setConsent((current) => (current?.starting ? current : null)),
      },
    [tour, consent, agent, offer, start, download],
  )
}
