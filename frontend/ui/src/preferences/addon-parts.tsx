import { Progress } from "@novadeck/toolkit/Progress"

import { settingRowClasses } from "./settings"

// What the addon cards in Preferences' Addons tab share: their rows, an install under way,
// and a failure's note.

export const addonRowClasses = `preference-row ${settingRowClasses}`
export const addonNoteClasses = "settings-description text-control leading-5"

// A setting's row in an addon's card. `scope` names the addon, so the label and its
// description get ids no other card's row has.
export const AddonRow = ({
  scope,
  icon,
  id,
  label,
  description,
  note,
  children,
}: {
  readonly icon?: React.ReactNode
  readonly scope: string
  readonly id: string
  readonly label: string
  readonly description?: React.ReactNode
  readonly note?: React.ReactNode
  readonly children?: React.ReactNode
}): React.JSX.Element => (
  <div className={icon ? `${addonRowClasses} gap-y-1` : addonRowClasses}>
    <div className={icon ? "flex min-w-0 flex-[1_1_15rem] items-center gap-3" : "min-w-0"}>
      {icon && (
        <span
          aria-hidden="true"
          className="choice-card-tile settings-row-tile flex size-7 flex-none items-center justify-center"
        >
          {icon}
        </span>
      )}
      <div className="flex min-w-0 flex-col gap-1">
        <span className={icon ? "settings-label" : undefined} id={`${scope}-${id}`}>
          {label}
        </span>
        {description && (
          <div id={`${scope}-${id}-description`} className={addonNoteClasses}>
            {description}
          </div>
        )}
        {note}
      </div>
    </div>
    {children}
  </div>
)

// An install under way: its step and size beside Cancel, and the step's progress. `title`
// says what the step fetches, `detail` how much of it is there; a check has no size.
export const InstallProgress = ({
  title,
  detail,
  label,
  received,
  total,
  indeterminate = false,
  onCancel,
}: {
  readonly title: string
  readonly detail?: string
  // The progress bar's name.
  readonly label: string
  readonly received: number
  readonly total: number
  // Work with no size to show, as the check: the bar moves instead of standing empty.
  readonly indeterminate?: boolean
  readonly onCancel: () => void
}): React.JSX.Element => (
  <div
    className={`${addonRowClasses} flex-col items-stretch gap-2.5`}
    role="group"
    aria-label="Installing"
  >
    <div className="flex items-center justify-between gap-6">
      <span className="flex min-w-0 flex-col gap-1">
        <span>{title}</span>
        {detail && <span className={addonNoteClasses}>{detail}</span>}
      </span>
      <button
        type="button"
        className="button min-h-8 shrink-0 px-3 text-control"
        onClick={onCancel}
      >
        Cancel
      </button>
    </div>
    <Progress label={label} value={indeterminate ? null : received} max={total} />
  </div>
)

// Why an install or a change failed, in the card.
export const AddonFailure = ({ children }: { readonly children: string }): React.JSX.Element => (
  <p className="settings-note m-0 px-4 py-3 text-control leading-5" data-tone="danger" role="alert">
    {children}
  </p>
)

// Why an addon can't run on this computer, behind a disclosure: the words are technical.
export const AddonDetails = ({
  children,
  action,
}: {
  readonly children: string
  // A quiet action under the reason, as "Check again".
  readonly action?: {
    readonly label: string
    readonly onClick: () => void
    readonly disabled?: boolean
  }
}): React.JSX.Element => (
  <details className={`${addonNoteClasses} px-4 pb-3`}>
    <summary className="cursor-pointer select-none">Details</summary>
    <p className="m-0 mt-1 break-words">{children}</p>
    {action && (
      <button
        type="button"
        className="button link addon-action"
        disabled={action.disabled ?? false}
        onClick={action.onClick}
      >
        {action.label}
      </button>
    )}
  </details>
)
