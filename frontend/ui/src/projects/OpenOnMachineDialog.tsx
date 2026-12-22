import { Dialog, DialogDescription, DialogTitle } from "@novadeck/toolkit/Dialog"
import { SubjectBar, SubjectName, SubjectSide } from "@novadeck/toolkit/SubjectBar"
import { Server } from "lucide-react"
import { useRef, useState } from "react"

// A machine a folder can be opened on from here: its runner's id and its word.
export type OpenOn = { readonly id: string; readonly word: string }

// Whether the path typed is a full one: from the root, as `/srv/api`, a drive, as `C:\code`, or a
// share, as `\\srv\code`.
// The runner takes it as it is, so `~` and a path from nowhere in particular mean nothing there.
export const fullPath = (path: string): boolean => /^(\/|[A-Za-z]:[\\/]|\\\\)/.test(path)

const machineBar = (machine: OpenOn): React.JSX.Element => (
  <SubjectBar>
    <SubjectSide>
      <Server size={14} strokeWidth={1.5} aria-hidden="true" />
      <SubjectName>{machine.word}</SubjectName>
    </SubjectSide>
  </SubjectBar>
)

// Opens a folder on another machine as a project there (architecture/multi-runner-frontend.md,
// 5): the folder picker shows only this computer's folders, so its path is typed.
export const OpenOnMachineDialog = ({
  machine,
  onOpen,
  onCancel,
  returnFocus,
}: {
  // The machine asked about, or null while none is.
  readonly machine: OpenOn | null
  // Opens it; rejects with what to tell the person where it couldn't.
  readonly onOpen: (machine: OpenOn, directory: string) => Promise<void>
  readonly onCancel: () => void
  readonly returnFocus?: () => HTMLElement | null
}): React.JSX.Element => {
  const [path, setPath] = useState("")
  const [failure, setFailure] = useState<string | null>(null)
  const [opening, setOpening] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  // Each machine asked about starts empty, with the path field focused.
  const [asked, setAsked] = useState(machine)
  if (machine !== asked) {
    setAsked(machine)
    if (machine !== null) {
      setPath("")
      setFailure(null)
      setOpening(false)
    }
  }
  const typed = path.trim()
  const open = (): void => {
    if (machine === null || opening || !typed) return
    if (!fullPath(typed)) {
      setFailure(`Type the folder's full path on ${machine.word}, from / or a drive.`)
      return
    }
    setOpening(true)
    onOpen(machine, typed).then(
      () => setOpening(false),
      (error: unknown) => {
        setOpening(false)
        setFailure(error instanceof Error ? error.message : "Novadeck couldn't open it.")
      },
    )
  }
  // The machine shown, kept while the dialog animates out.
  const [shown, setShown] = useState(machine)
  if (machine !== null && machine !== shown) setShown(machine)
  const title = shown === null ? "" : `Open a folder on ${shown.word}`
  return (
    <Dialog
      open={machine !== null}
      role="dialog"
      closeOnInteractOutside
      // Held open while the machine makes the project: closed then, it would still open.
      onOpenChange={(isOpen) => {
        if (!isOpen && !opening) onCancel()
      }}
      label={title}
      initialFocusEl={() => input.current}
      {...(returnFocus && { finalFocusEl: returnFocus })}
      backdropClassName="overlay fixed inset-0 z-50"
      positionerClassName="fixed inset-0 z-50 flex items-center justify-center px-5"
      className="modal w-[min(440px,calc(100vw-32px))] flex flex-col gap-2 p-5"
    >
      {shown !== null && (
        <form
          className="flex flex-col gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            open()
          }}
        >
          {machineBar(shown)}
          <DialogTitle className="modal-title m-0 text-heading font-medium">{title}</DialogTitle>
          <DialogDescription className="modal-description m-0 text-body">
            {`Your terminals run on ${shown.word}. Type the folder's full path on that computer.`}
          </DialogDescription>
          <label className="field mt-1 flex min-h-8 min-w-0 items-center px-2.5">
            <input
              ref={input}
              className="field-input min-w-0 flex-1 text-control"
              aria-label={`Folder on ${shown.word}`}
              placeholder="/home/you/project"
              spellCheck={false}
              autoComplete="off"
              value={path}
              onChange={(event) => {
                setPath(event.target.value)
                setFailure(null)
              }}
            />
          </label>
          {failure && (
            <p className="m-0 text-control" data-tone="danger" role="alert">
              {failure}
            </p>
          )}
          <div className="mt-3 flex justify-end gap-2">
            <button type="button" className="button" disabled={opening} onClick={onCancel}>
              Cancel
            </button>
            <button type="submit" className="button primary" disabled={opening || !typed}>
              Open
            </button>
          </div>
        </form>
      )}
    </Dialog>
  )
}
