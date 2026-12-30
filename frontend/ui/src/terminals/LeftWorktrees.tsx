import type { Leaves } from "@novadeck/core/works"
import { Checkbox } from "@novadeck/toolkit/Checkbox"
import { ModalList } from "@novadeck/toolkit/ModalList"

// The worktrees a close leaves, each with what it holds, and the choice to trash them too.
// Nothing where there are none.
export const LeftWorktrees = ({
  left,
  trash,
  onTrash,
}: {
  readonly left: Leaves
  readonly trash: boolean
  readonly onTrash: (trash: boolean) => void
}): React.JSX.Element | null => {
  if (left === "checking") return <p className="close-team-note">Checking for worktrees…</p>
  if (left === "unknown")
    return (
      <p className="close-team-note">
        Novadeck couldn’t check for worktrees. Any with work that’s only there stay.
      </p>
    )
  if (left.length === 0) return null
  return (
    <div className="close-left">
      <p className="close-team-note">
        {left.length === 1
          ? "Its worktree has work that’s only there, so it stays."
          : "These worktrees have work that’s only there, so they stay."}
      </p>
      <ModalList className="close-left-list" label="Worktrees that stay">
        {left.map((each) => (
          <li key={each.root}>
            <span className="close-left-name">{each.title ?? each.branch ?? each.root}</span>
            <span className="close-left-holds">{each.holds}</span>
          </li>
        ))}
      </ModalList>
      <label className="flex cursor-pointer items-center gap-2.5 text-body">
        <Checkbox checked={trash} onChange={onTrash} aria-describedby="close-left-kept" />
        {left.length === 1 ? "Trash it too" : "Trash them too"}
      </label>
      {trash && (
        <p id="close-left-kept" className="close-team-note pl-6.5">
          Novadeck saves uncommitted files under refs/novadeck/kept/. Ignored files, such as .env,
          are lost.
        </p>
      )}
    </div>
  )
}
