import { Minus, Plus } from "lucide-react"
import { useEffect, useRef } from "react"

import { fontSizeRange, stepFontSize } from "./settings"

// How long a held − or + waits before it repeats, then how often it steps.
const holdDelay = 400
const holdEvery = 60

// The terminal text size as a pick: − and + a pixel at a time around the size, said in pixels,
// with Reset once it is off the default. The size itself is the spin button screen readers and
// the keyboard use (arrows a step, Page Up and Down four, Home and End the ends); − and + are
// for the pointer, and repeat while held.
export const SizeStepper = ({
  labelledBy,
  value,
  onChange,
}: {
  readonly labelledBy: string
  readonly value: number
  readonly onChange: (size: number) => void
}): React.JSX.Element => {
  // The size a held button steps from, as renders between its steps would read an old one.
  const latest = useRef(value)
  // The latest render's onChange, so a held button saves into what the page holds now.
  const changed = useRef(onChange)
  useEffect(() => {
    latest.current = value
    changed.current = onChange
  }, [value, onChange])
  const size = useRef<HTMLSpanElement>(null)
  const held = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const release = (): void => {
    clearTimeout(held.current)
    clearInterval(held.current)
    held.current = undefined
  }
  // A button held as the stepper goes away stops with it.
  useEffect(() => {
    const timer = held
    return () => clearInterval(timer.current)
  }, [])
  const step = (steps: number): void => {
    const next = stepFontSize(latest.current, steps)
    // At an end, a held button stops: once disabled, it may hear no pointer up.
    if (next === latest.current) return release()
    latest.current = next
    changed.current(next)
  }
  const hold = (steps: number): void => {
    release()
    step(steps)
    held.current = setTimeout(() => {
      held.current = setInterval(() => step(steps), holdEvery)
    }, holdDelay)
  }
  const keys = (): Readonly<Record<string, number>> => ({
    ArrowUp: 1,
    ArrowRight: 1,
    ArrowDown: -1,
    ArrowLeft: -1,
    PageUp: 4,
    PageDown: -4,
    Home: fontSizeRange.min - latest.current,
    End: fontSizeRange.max - latest.current,
  })
  const button = (steps: 1 | -1): React.JSX.Element => {
    const Icon = steps > 0 ? Plus : Minus
    const end = steps > 0 ? fontSizeRange.max : fontSizeRange.min
    return (
      <button
        type="button"
        className="settings-stepper-step flex w-8 items-center justify-center"
        // The spin button takes the keyboard; these are for the pointer.
        tabIndex={-1}
        aria-label={steps > 0 ? "Larger text" : "Smaller text"}
        disabled={value === end}
        onPointerDown={(event) => {
          if (event.button !== 0) return
          event.preventDefault()
          hold(steps)
        }}
        // A click with no pointer behind it, as a screen reader's or voice control's, steps once.
        onClick={(event) => {
          if (event.detail === 0) step(steps)
        }}
        onPointerUp={release}
        onPointerLeave={release}
        onPointerCancel={release}
      >
        <Icon size={14} aria-hidden="true" />
      </button>
    )
  }
  return (
    <span className="flex shrink-0 items-center gap-3">
      {value !== fontSizeRange.fallback && (
        <button
          type="button"
          className="button link addon-action !mt-0 text-control"
          aria-label={`Reset text size to ${fontSizeRange.fallback}px`}
          onClick={() => {
            onChange(fontSizeRange.fallback)
            // Reset goes once the size is back: its focus moves to the size.
            size.current?.focus()
          }}
        >
          Reset
        </button>
      )}
      <span className="field settings-stepper flex h-8 items-stretch overflow-hidden p-0">
        {button(-1)}
        <span
          ref={size}
          role="spinbutton"
          tabIndex={0}
          aria-labelledby={labelledBy}
          aria-valuemin={fontSizeRange.min}
          aria-valuemax={fontSizeRange.max}
          aria-valuenow={value}
          aria-valuetext={`${value}px`}
          className="settings-stepper-value flex min-w-14 items-center justify-center text-control tabular-nums"
          onKeyDown={(event) => {
            const steps = keys()[event.key]
            if (steps === undefined) return
            event.preventDefault()
            step(steps)
          }}
        >
          {value}px
        </span>
        {button(1)}
      </span>
    </span>
  )
}
