import { useEffect, useState } from "react"

const copiedMs = 1500

type Copy = "idle" | "copied" | "failed"

// A command to run in a terminal: selectable text, and a button that puts it on the
// clipboard and says so for a moment, or says it could not, then the text asks to be
// selected by hand.
export const CopyCommand = ({
  command,
  label,
  wrap = false,
  ghost = false,
}: {
  readonly command: string
  // What the command is, for the person who cannot see it.
  readonly label: string
  // Breaks a long unbroken run (a link) anywhere, so all of it shows, rather than scrolling it.
  readonly wrap?: boolean
  readonly ghost?: boolean
}): React.JSX.Element => {
  const [copy, setCopy] = useState<Copy>("idle")
  useEffect(() => {
    // A failure stays, with its hint, until the next try.
    if (copy !== "copied") return
    const timer = setTimeout(() => setCopy("idle"), copiedMs)
    return () => clearTimeout(timer)
  }, [copy])
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-w-0 items-center gap-2">
        <code
          className="settings-command flex-1"
          data-wrap={wrap || undefined}
          // A long unbroken run scrolls sideways, so the keyboard needs to reach it.
          tabIndex={0}
          role="group"
          aria-label={label}
        >
          {command}
        </code>
        <button
          type="button"
          className={`button min-h-8 shrink-0 px-3 text-control${ghost ? " ghost" : ""}`}
          onClick={() => {
            const write = navigator.clipboard?.writeText(command)
            if (!write) return setCopy("failed")
            void write.then(
              () => setCopy("copied"),
              () => setCopy("failed"),
            )
          }}
        >
          {copy === "copied" ? "Copied" : copy === "failed" ? "Copy failed" : "Copy"}
        </button>
      </div>
      <span aria-live="polite" aria-atomic className="sr-only">
        {copy === "failed"
          ? "Copy failed. Select the command and copy it yourself."
          : copy === "copied"
            ? "Copied"
            : ""}
      </span>
      {copy === "failed" && (
        <span className="settings-note text-caption">Select it and copy it yourself.</span>
      )}
    </div>
  )
}
