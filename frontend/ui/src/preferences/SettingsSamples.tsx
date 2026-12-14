// What Terminal's text settings look like before the person picks: a few lines of terminal
// text. A picture only (aria-hidden): the rows under it say the same in words.

// Lines a terminal might show, with an arrow and an inequality that ligatures join, and a prompt
// waiting under them.
const sampleLines = (
  <>
    <span className="settings-sample-muted">~/novadeck</span>{" "}
    <span className="settings-sample-accent">main</span>
    {"\n"}
    <span className="settings-sample-accent">❯</span> pnpm test{" "}
    <span className="settings-sample-muted">--filter runner</span>
    {"\n"}
    <span className="settings-sample-keyword">const</span>
    {" ok = (a, b) => a !== b "}
    <span className="settings-sample-muted">{"// 0O 1lI"}</span>
    {"\n"}
    <span className="settings-sample-accent">❯</span> <span className="settings-sample-cursor" />
  </>
)

// The width of the pane the width strip stands for, in columns: wider than any width
// Preferences offers, so each stops short of its edge.
const stripColumns = 240

// An agent's reply, long enough to fill the strip's rows at any width it shows.
const stripText = [
  "Read the terminal screens and their fit. A frame wider than the measure keeps its lines at the measure, and the rest of the pane stays empty.",
  "Ran the screens' tests: 24 passed. The open screens fit again when the width changes, once the steps pause, so the shells hear the first size and the last.",
  "Next: the Preferences row, then a check in the demo at a wide window, with the narrowest width, the default and a pane filled edge to edge.",
]
  .join(" ")
  .concat(" ")
  .repeat(5)

// The terminal text as Terminal's settings draw it: its font, its size in CSS pixels, and
// whether pairs such as => join, under a caption that names them. `font` is the font's name as
// the font list shows it.
export const TerminalSample = ({
  family,
  font,
  size,
  ligatures,
  columns,
}: {
  readonly family: string
  readonly font: string
  readonly size: number
  readonly ligatures: boolean
  readonly columns: number | "fill"
}): React.JSX.Element => {
  const share = columns === "fill" ? "100%" : `${(columns / stripColumns) * 100}%`
  return (
    <div className="settings-sample" aria-hidden="true">
      <div className="settings-sample-caption flex justify-between gap-4 px-4 pt-2.5">
        <span>Sample</span>
        <span className="truncate">
          {size}px · {font} · ligatures {ligatures ? "on" : "off"} ·{" "}
          {columns === "fill" ? "fills the pane" : `${columns} columns`}
        </span>
      </div>
      <pre
        className="m-0 overflow-hidden px-4 pt-1.5 pb-3 whitespace-pre"
        style={{ fontFamily: `"${family}", var(--font-mono)`, fontSize: `${size}px` }}
        data-ligatures={ligatures ? "on" : "off"}
      >
        {sampleLines}
      </pre>
      {/* A wide pane in miniature, its lines stopping at the width, or reaching its edge. */}
      <div className="settings-sample-strip mx-4 mb-3">
        <p
          className="settings-sample-strip-lines m-0"
          data-columns={columns}
          style={{ fontFamily: `"${family}", var(--font-mono)`, width: share }}
        >
          {stripText}
        </p>
      </div>
    </div>
  )
}
