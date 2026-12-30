import { Dialog, DialogBody, DialogDescription, DialogTitle } from "@novadeck/toolkit/Dialog"
import { Clock, Download, FolderLock, Globe } from "lucide-react"
import { useState } from "react"

import type { TourAgentNote, TourConsent } from "./consent"
import arena from "./still/arena.webp"

export const tourHeading = "Watch a team build you a game"

// What the person agrees to, kept short under the pitch: how long, that Novadeck pays, where
// what the agents read and write goes, the sandbox, and Pi downloaded once.
const facts = [
  { icon: Clock, text: "About 8 minutes. Novadeck pays for it." },
  {
    icon: Globe,
    text: "What the agents read and write goes through novadeck.dev to OpenRouter and Microsoft Azure, which runs OpenAI's models.",
  },
  {
    icon: FolderLock,
    text: "Runs in a sandbox repository under ~/.novadeck. The game is yours to keep.",
  },
  { icon: Download, text: "Downloads Pi, Novadeck's own agent, once. About 50–60 MB." },
] as const

/**
 * Offers the tour and asks the person before it runs: the game a team builds, on top, one line on
 * what they'll see, then what it costs and where their words go. There is no agent to pick. Pi
 * downloads in the background from the moment the tour is offered; Start waits for it, and a
 * download that failed shows why, with a button to try again. Starting waits for the backend to
 * ready the run; one it refuses (its service has no free run to give) shows why and stays open.
 */
export const TourConsentDialog = ({
  consent,
  agent,
  onRetry,
  onStart,
  onClose,
}: {
  // Absent while it is closed.
  readonly consent: TourConsent | null
  readonly agent: TourAgentNote
  readonly onRetry: () => void
  readonly onStart: () => void
  readonly onClose: () => void
}): React.JSX.Element => {
  // The dialog keeps its last content while it animates out.
  const [last, setLast] = useState(consent)
  if (consent !== null && consent !== last) setLast(consent)
  const shown = consent ?? last
  return (
    <Dialog
      open={consent !== null}
      onOpenChange={(open) => {
        if (!open && !consent?.starting) onClose()
      }}
      label={tourHeading}
      initialFocusEl={() => document.querySelector<HTMLElement>("[data-tour-start]")}
      backdropClassName="overlay fixed inset-0 z-50"
      positionerClassName="fixed inset-0 z-50 flex items-center justify-center px-5"
      className="modal tour-consent flex max-h-[calc(100dvh-32px)] w-[min(520px,calc(100vw-32px))] flex-col gap-3 overflow-hidden p-5"
    >
      {shown && (
        <TourConsentBody
          consent={shown}
          agent={agent}
          onRetry={onRetry}
          onStart={onStart}
          onClose={onClose}
        />
      )}
    </Dialog>
  )
}

const TourConsentBody = ({
  consent,
  agent,
  onRetry,
  onStart,
  onClose,
}: {
  readonly consent: TourConsent
  readonly agent: TourAgentNote
  readonly onRetry: () => void
  readonly onStart: () => void
  readonly onClose: () => void
}): React.JSX.Element => {
  const { starting } = consent
  const ready = agent.step === "ready"
  return (
    <>
      <DialogBody label={tourHeading} spacing="-mt-5 -mb-1 gap-3 pb-1">
        <img
          src={arena}
          alt=""
          width={1040}
          height={456}
          className="tour-consent-still -mx-5 mb-1 block h-[228px] w-[calc(100%+40px)] max-w-none object-cover"
        />
        <DialogTitle className="modal-title m-0 text-heading font-medium">
          {tourHeading}
        </DialogTitle>
        <DialogDescription className="modal-description m-0 text-body leading-[1.6]">
          Nova agents form a team and build a small browser game while you watch. You answer a
          question or two, approve one command, and play it at the end.
        </DialogDescription>
        <ul className="tour-facts m-0 flex flex-col gap-1.5 p-0">
          {facts.map(({ icon: Icon, text }) => (
            <li
              key={text}
              className="tour-fact flex items-start gap-2.5 text-caption leading-[1.5]"
            >
              <Icon size={13} className="tour-fact-icon mt-0.5 shrink-0" aria-hidden="true" />
              <span>{text}</span>
            </li>
          ))}
        </ul>
        {agent.step === "waiting" && (
          <p className="tour-agent m-0 text-body leading-[1.5]" role="status">
            {agent.text}
          </p>
        )}
        {agent.step === "failed" && (
          <div className="tour-agent flex items-start justify-between gap-3" role="alert">
            <p className="tour-error m-0 min-w-0 text-body">{agent.text}</p>
            <button
              type="button"
              className="button min-h-8 shrink-0 px-3 text-control"
              aria-disabled={starting || undefined}
              onClick={() => {
                if (!starting) onRetry()
              }}
            >
              Try again
            </button>
          </div>
        )}
        {consent.error && (
          <div role="alert">
            <p className="tour-error m-0 text-body">{consent.error}</p>
          </div>
        )}
      </DialogBody>
      <div className="mt-2 flex shrink-0 flex-wrap items-center justify-end gap-x-2 gap-y-3">
        <p className="tour-fact m-0 mr-auto text-caption">
          Close the tour's terminal to stop it any time.
        </p>
        <button type="button" className="button" disabled={starting} onClick={onClose}>
          Not now
        </button>
        <button
          type="button"
          className="button primary"
          data-tour-start=""
          aria-disabled={starting || !ready || undefined}
          onClick={() => {
            if (!starting && ready) onStart()
          }}
        >
          {starting ? "Starting…" : agent.step === "waiting" ? "Waiting for Pi…" : "Start the tour"}
        </button>
      </div>
    </>
  )
}
