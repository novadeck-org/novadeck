import type { Project } from "@novadeck/core/types"
import { ConfirmDialog } from "@novadeck/toolkit/ConfirmDialog"
import { Popover } from "@novadeck/toolkit/Popover"
import { SubjectBar, SubjectDetail, SubjectName, SubjectSide } from "@novadeck/toolkit/SubjectBar"
import { Tooltip } from "@novadeck/toolkit/Tooltip"
import { ChevronDown, Folder, FolderOpen, Server } from "lucide-react"
import { useRef, useState } from "react"

import { OpenOnMachineDialog, type OpenOn } from "./OpenOnMachineDialog"
import type { ProjectArrangement } from "./project-arrangement"
import { elsewhereStatus, statusText, type ProjectStatus } from "./project-status"
import { ProjectList } from "./ProjectList"

// The project a removal asks about, as a window header names it: its folder and where it is.
const removeBar = (shown: Project): React.JSX.Element => (
  <SubjectBar>
    <SubjectSide>
      <Folder size={14} strokeWidth={1.5} aria-hidden="true" />
      <SubjectName>{shown.name}</SubjectName>
    </SubjectSide>
    <SubjectDetail end>{shown.directory}</SubjectDetail>
  </SubjectBar>
)

// A project on a machine that can't be reached, as the switcher lists it: its name, and where it
// is and why it can't open, as "on vps · can't be reached".
export type AwayRow = { readonly id: string; readonly name: string; readonly note: string }

const noAway: readonly AwayRow[] = []
const noMachines: readonly OpenOn[] = []

type WorkspaceSwitcherProps = {
  projects: Project[]
  // Projects on machines that can't be reached (machines.ts): listed greyed under the others,
  // each with where it is, and never opened from here.
  away?: readonly AwayRow[] | undefined
  current: Project
  // What each project's terminals show, by its id, where they show anything, and what they
  // ask of the person, where they ask anything (`projectAsks`), which the button's dot reads.
  statuses: Readonly<Record<string, ProjectStatus>>
  asks: Readonly<Record<string, ProjectStatus>>
  // How the person arranged the projects, and how each change is asked for: `onMove` puts
  // a project at a place in the list (pinned ones first), `onStep` moves it one place,
  // pinning or unpinning it where it crosses the rule.
  arrangement: ProjectArrangement
  // Projects the button's dot leaves out, as the header shows their status itself.
  dotIgnores: readonly string[]
  onSelect: (id: string) => void
  onMove: (id: string, index: number) => void
  onStep: (id: string, by: -1 | 1) => void
  onTogglePin: (id: string) => void
  // Absent where no folder can be opened, which disables "Open folder…".
  onOpenFolder?: (() => void) | undefined
  // The other machines a folder can be opened on now, each offered under "Open folder…", and
  // opening one there; none while the person doesn't see machines.
  openOn?: readonly OpenOn[] | undefined
  onOpenOn?: ((machine: string, directory: string) => Promise<void>) | undefined
  // Removes a project after the person confirms; absent where projects can't be removed.
  onRemove?: ((id: string) => void) | undefined
}

export const WorkspaceSwitcher = ({
  projects,
  away = noAway,
  current,
  statuses,
  asks,
  arrangement,
  dotIgnores,
  onSelect,
  onMove,
  onStep,
  onTogglePin,
  onOpenFolder,
  openOn = noMachines,
  onOpenOn,
  onRemove,
}: WorkspaceSwitcherProps): React.JSX.Element => {
  const [open, setOpen] = useState(false)
  // Another project becoming current, by a shortcut or a pin, closes the menu.
  const [seen, setSeen] = useState(current.id)
  if (seen !== current.id) {
    setSeen(current.id)
    setOpen(false)
  }
  // The project waiting on the person's answer to removing it.
  const [removing, setRemoving] = useState<Project | null>(null)
  // The machine a folder is being typed for.
  const [typing, setTyping] = useState<OpenOn | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  // The last project stays: the workspace always has one.
  const removable = Boolean(onRemove) && projects.length > 1
  // What another project has waiting on the person, marked on the button.
  const elsewhere = elsewhereStatus(asks, current.id, dotIgnores)
  return (
    <div className="workspace-switcher relative min-w-0 w-fit max-w-[200px] flex-[0_1_auto] max-[700px]:max-w-[130px]">
      <Popover
        tooltip={current.directory}
        label="Switch workspace"
        open={open}
        onOpenChange={setOpen}
        className="workspace-switcher-menu w-[min(280px,calc(100vw-24px))]"
        trigger={
          <button
            ref={trigger}
            className="button ghost workspace-switcher-trigger relative inline-flex min-h-9 min-w-0 w-full max-w-full items-center justify-start gap-1.5 px-[9px] text-body font-medium"
            type="button"
            aria-label="Switch workspace"
            aria-description={elsewhere && `Another project: ${statusText[elsewhere]}`}
            data-project-status={elsewhere}
          >
            {elsewhere && (
              <span aria-hidden="true" className="attention-dot workspace-switcher-dot" />
            )}
            <Folder aria-hidden="true" className="shrink-0" size={14} strokeWidth={1.55} />
            <span className="min-w-0 flex-1 truncate">{current.name}</span>
            <ChevronDown aria-hidden="true" className="shrink-0" size={14} strokeWidth={1.75} />
          </button>
        }
      >
        <ProjectList
          projects={projects}
          current={current.id}
          statuses={statuses}
          arrangement={arrangement}
          removable={removable}
          onSelect={(id) => {
            onSelect(id)
            setOpen(false)
          }}
          onMove={onMove}
          onStep={onStep}
          onTogglePin={onTogglePin}
          onRemove={(project) => {
            setOpen(false)
            setRemoving(project)
          }}
        />
        {away.length > 0 && (
          <div
            className="workspace-switcher-away flex flex-col gap-1 px-[5px] pb-[5px]"
            role="group"
            aria-label="On other machines"
          >
            {away.map((each) => (
              <div
                key={each.id}
                className="item standalone workspace-switcher-project workspace-switcher-away-project flex w-full min-w-0 flex-col gap-1 px-2.5 py-[9px]"
                aria-disabled="true"
                data-away-project={each.id}
              >
                <strong className="truncate text-body font-medium">{each.name}</strong>
                <small className="item-detail truncate text-caption">{each.note}</small>
              </div>
            ))}
          </div>
        )}
        {/* A disabled button takes no pointer, so its footer says why it's unavailable. */}
        <Tooltip content="Unavailable" disabled={Boolean(onOpenFolder)}>
          <div className="workspace-switcher-footer p-[5px]">
            <button
              className="button quiet workspace-switcher-new h-auto w-full justify-start gap-2.25 px-[9px] py-2 text-left text-control disabled:cursor-not-allowed"
              type="button"
              disabled={!onOpenFolder}
              onClick={() => {
                setOpen(false)
                onOpenFolder?.()
              }}
            >
              <FolderOpen aria-hidden="true" className="shrink-0" size={14} strokeWidth={1.65} />
              <span>Open folder…</span>
            </button>
          </div>
        </Tooltip>
        {onOpenOn && openOn.length > 0 && (
          <div
            className="workspace-switcher-footer flex flex-col gap-1 px-[5px] pb-[5px]"
            role="group"
            aria-label="Open a folder on another machine"
          >
            {openOn.map((machine) => (
              <button
                key={machine.id}
                className="button quiet workspace-switcher-new h-auto w-full justify-start gap-2.25 px-[9px] py-2 text-left text-control"
                type="button"
                onClick={() => {
                  setOpen(false)
                  setTyping(machine)
                }}
              >
                <Server aria-hidden="true" className="shrink-0" size={14} strokeWidth={1.65} />
                <span className="min-w-0 truncate">{`Open folder on ${machine.word}…`}</span>
              </button>
            ))}
          </div>
        )}
      </Popover>
      {onOpenOn && (
        <OpenOnMachineDialog
          machine={typing}
          onOpen={async (machine, directory) => {
            await onOpenOn(machine.id, directory)
            // Only its own question: the person may have moved on to another meanwhile.
            setTyping((now) => (now === machine ? null : now))
          }}
          onCancel={() => setTyping(null)}
          returnFocus={() => trigger.current}
        />
      )}
      <ConfirmDialog
        subject={removing}
        bar={removeBar}
        title={() => "Remove this project?"}
        description={() => "Its terminals close. The folder on disk stays as it is."}
        confirmLabel="Remove project"
        cancelLabel="Cancel"
        onConfirm={() => {
          if (removing) onRemove?.(removing.id)
          setRemoving(null)
        }}
        onCancel={() => setRemoving(null)}
        returnFocus={() => trigger.current}
        widthClassName="w-[min(360px,calc(100vw-32px))]"
      />
    </div>
  )
}
