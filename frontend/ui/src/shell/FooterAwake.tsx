import type { AwakeFor } from "@novadeck/core/desktop/keep-awake"
import { ContextMenu, type ContextMenuAction } from "@novadeck/toolkit/ContextMenu"
import { useEffect, useState } from "react"

const hour = 3_600_000

// The choices that keep the computer awake whatever agents do, for how long.
const timed = [
  { hours: 1, label: "For 1 hour" },
  { hours: 3, label: "For 3 hours" },
] as const

/** Minutes left to `until` as the menu says them: "42 min left", "2 h 5 min left", "3 h left". */
export const timeLeft = (ms: number): string => {
  const minutes = Math.max(1, Math.ceil(ms / 60_000))
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}

// The tooltip, by what the cup says: the choice, else whether agents at work hold it now.
const tooltip = (choice: AwakeFor | null, holding: boolean, left: number): string => {
  if (choice === null)
    return holding
      ? "Keeping this computer awake while agents work."
      : "Awake while agents work. None is working now."
  if (choice.until === null) return "Awake until you turn it off."
  const minutes = Math.max(1, Math.ceil(left / 60_000))
  if (minutes < 60) return `Awake for ${minutes} more ${minutes === 1 ? "minute" : "minutes"}.`
  return `Awake for ${timeLeft(left)} more.`
}

// Now, kept current while a timed choice runs: at each minute its time left changes, and when it
// ends. Nothing ticks without one.
const useNow = (until: number | null): number => {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (until === null) return
    let timer: ReturnType<typeof setTimeout>
    // At once for a new end, as a choice just made, then at each minute's edge or the end, if
    // that comes first: at most a timer's reach.
    const wait = (ms: number): void => {
      timer = setTimeout(() => {
        const at = Date.now()
        setNow(at)
        if (until > at) wait(Math.min((until - at) % 60_000 || 60_000, 2 ** 31 - 1) + 50)
      }, ms)
    }
    wait(0)
    return () => clearTimeout(timer)
  }, [until])
  return now
}

// The cup, drawn to sit as the feedback bubble does: its body fills the same box, its steam rises
// above it and its handle reaches the right. Steam shows only while a choice holds the computer
// awake, breathing (footer-awake.css); nothing moves position.
const Cup = ({ steam }: { readonly steam: boolean }): React.JSX.Element => (
  <svg
    width={12}
    height={12}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.75}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {steam && (
      <>
        <path className="awake-steam" d="M7 1.25v1.75" />
        <path className="awake-steam" d="M10.5 1.25v1.75" />
        <path className="awake-steam" d="M14 1.25v1.75" />
      </>
    )}
    <path d="M2.5 5.5h15.5v10a5 5 0 0 1-5 5h-5.5a5 5 0 0 1-5-5z" />
    <path d="M18 8h.75a3.75 3.75 0 0 1 0 7.5H18" />
  </svg>
)

/**
 * The footer's coffee cup, before the feedback button, shown while Keep awake is on: a chip like
 * it, pressed while its menu is open. Agents at work always keep the computer awake, which needs
 * no choice: with none (`choice` null) the cup is as quiet as its neighbours, with no steam. Its
 * menu opens above it to keep the computer awake whatever agents do, for an hour, three, or
 * until the person turns it off; while one of those holds, the cup is in the page's ink with its
 * steam breathing. Picking the checked one again clears it. `holding` is whether the app keeps the
 * computer awake right now, as the app says, which the tooltip tells. A timed choice that has run
 * out reads as none at once; `onChoose` hears each pick.
 */
export const FooterAwake = ({
  choice,
  holding,
  onChoose,
}: {
  readonly choice: AwakeFor | null
  readonly holding: boolean
  readonly onChoose: (choice: AwakeFor | null) => void
}): React.JSX.Element => {
  const now = useNow(choice?.until ?? null)
  const over = choice?.until != null && choice.until <= now
  const current = over ? null : choice
  // Never more than the length picked: a choice just made is read against the clock a moment
  // later, and until then `now` may be an old one.
  const left =
    current?.until == null
      ? 0
      : Math.min(current.until - now, current.hours === undefined ? Infinity : current.hours * hour)
  const items: readonly ContextMenuAction[] = [
    ...timed.map((each): ContextMenuAction => {
      const checked = current?.hours === each.hours
      return {
        value: `${each.hours}h`,
        label: each.label,
        checked,
        clears: true,
        ...(checked ? { detail: `${timeLeft(left)} left` } : {}),
        onSelect: () =>
          onChoose(checked ? null : { until: Date.now() + each.hours * hour, hours: each.hours }),
      }
    }),
    (() => {
      const checked = current !== null && current.until === null
      return {
        value: "always",
        label: "Until you turn it off",
        checked,
        clears: true,
        onSelect: () => onChoose(checked ? null : { until: null }),
      }
    })(),
  ]
  return (
    <ContextMenu
      label="Keep awake"
      title="Keep this computer awake"
      opensOn="click"
      tooltip={tooltip(current, holding, left)}
      items={items}
      trigger={
        <button
          type="button"
          className="footer-update footer-awake cursor-pointer"
          data-chosen={current === null ? undefined : ""}
          aria-label="Keep awake"
        >
          <Cup steam={current !== null} />
        </button>
      }
    />
  )
}
