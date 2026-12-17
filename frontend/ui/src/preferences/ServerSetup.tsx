import { Dialog, DialogTitle } from "@novadeck/toolkit/Dialog"
import { X } from "lucide-react"

import { CopyCommand } from "./CopyCommand"
import { machineActionClasses } from "./settings"

// Setup runs on the other computer. These commands are copied, never executed by this app.
export const ServerSetup = ({ close }: { readonly close: () => void }): React.JSX.Element => (
  <Dialog
    open
    label="Set up a remote runner"
    onOpenChange={(open) => {
      if (!open) close()
    }}
    backdropClassName="overlay fixed inset-0 z-50"
    positionerClassName="fixed inset-0 z-50 flex items-center justify-center p-4"
    className="modal flex max-h-[calc(100dvh-32px)] w-[min(520px,calc(100vw-32px))] flex-col overflow-hidden"
  >
    <header className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-5 py-3">
      <DialogTitle className="modal-title m-0 text-heading font-medium">
        Set up a remote runner
      </DialogTitle>
      <button
        type="button"
        className={machineActionClasses}
        onClick={close}
        aria-label="Close server setup"
      >
        <X size={16} aria-hidden />
      </button>
    </header>
    <div className="flex min-h-0 flex-col gap-5 overflow-y-auto p-5 text-control">
      <div className="flex min-w-0 flex-col gap-2">
        <h3 className="m-0 text-control font-medium">1. Install Novadeck on your Linux server</h3>
        <p className="settings-description m-0 leading-5">
          Run this on the server. When prompted, enter an HTTPS address this computer can reach. Use
          Tailscale or a reverse proxy for HTTPS.
        </p>
        <CopyCommand
          ghost
          wrap
          command="curl -fsSL https://github.com/novadeck-org/novadeck/releases/latest/download/install-server.sh | sh"
          label="Server install command"
        />
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <h3 className="m-0 text-control font-medium">2. Get an invite code</h3>
        <p className="settings-description m-0 leading-5">
          Run this on the server, then paste the code into Linked machines. The code works once and
          expires in ten minutes.
        </p>
        <CopyCommand ghost command="novadeck-server invite" label="Server invite command" />
      </div>
      <div className="flex justify-end">
        <button type="button" className={machineActionClasses} onClick={close}>
          Back to Linked machines
        </button>
      </div>
    </div>
  </Dialog>
)
