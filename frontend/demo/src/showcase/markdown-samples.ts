import type { FilePart } from "@novadeck/core/items"

import { fileLines, studio, type SampleArtifact } from "./artifacts"
import { panel } from "./html-samples"

// A Markdown file an agent shows with pictures in it, as a sheet of screenshots is: three beside
// it, side by side, one by an absolute path, one on the web and one not saved yet, which show
// their words. Read as the runner reads them: the file's lines, and each picture by the name the
// file writes, in parts.

const folder = `${studio}/notes`
const text = (value: string): Uint8Array<ArrayBuffer> =>
  new TextEncoder().encode(value) as Uint8Array<ArrayBuffer>

/** Where the sheet's one picture by an absolute path is. */
export const farPicture = "/tmp/shots/sun.svg"

const pictures = (sky: string): ReadonlyMap<string, Uint8Array<ArrayBuffer>> =>
  new Map([
    ["X1/load.svg", text(panel(sky, "#7d8454", "#f1c27d"))],
    ["X1/started.svg", text(panel("#e8c9bf", "#6b7148", "#e0ac69"))],
    ["X1/playing.svg", text(panel("#d9d2f0", "#7d8454", "#c68642"))],
    [
      farPicture,
      text(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60"><rect width="100" height="60" fill="#2d2a24"/><circle cx="50" cy="30" r="22" fill="#e8b04a"/></svg>',
      ),
    ],
  ])

const sheet: readonly string[] = [
  "# Closing shots",
  "",
  "Each run's last three screens, side by side.",
  "",
  "## X1",
  "",
  "![X1 load](X1/load.svg) ![X1 started](X1/started.svg) ![X1 playing](X1/playing.svg)",
  "",
  "## From elsewhere",
  "",
  `![The sun](${farPicture})`,
  "",
  "## Not shown",
  "",
  "![A chart on the web](https://example.com/chart.png) ![X2 load](X2/load.svg)",
]

// Each picture by the name the file writes, `delay` ms each; a name not among them is missing.
const readOf =
  (beside: ReadonlyMap<string, Uint8Array<ArrayBuffer>>, delay = 0) =>
  async (name: string, offset: number): Promise<FilePart> => {
    const bytes = beside.get(name)
    if (!bytes) return { state: "unavailable", reason: "missing" }
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
    return { state: "part", bytes: bytes.slice(offset, offset + 2 * 1024 * 1024) }
  }

const sample = (
  sky: string,
  {
    stamp = "1",
    delay = 0,
    name = "sheet.md",
    id = "studio-sheet",
    detail = "Markdown, 4 pictures",
    lines = sheet,
  } = {},
): SampleArtifact => ({
  item: {
    id,
    kind: "file",
    name,
    detail,
    path: `${folder}/${name}`,
    url: null,
    lines: null,
    secret: false,
  },
  content: {
    state: "ready",
    stamp,
    content: fileLines(`${folder}/${name}`, lines, { from: 1, to: lines.length }),
  },
  file: { read: async () => text(lines.join("\n")), beside: readOf(pictures(sky), delay) },
})

/** The sky of the sheet's first picture, as first shown. */
export const sheetSky = "#bfd8e8"

/** The sheet again, as its first picture was saved again: a new stamp, and that picture's sky another colour. */
export const sheetAgain = (stamp: string, sky: string): SampleArtifact => sample(sky, { stamp })

// A guide with links in it: a contents table whose cells link to its sections, beside bold and
// inline code; and in its text, links to a section, a web page, a file beside it, one by a label,
// one the browser isn't asked for and one to a section it doesn't have.
const guide: readonly string[] = [
  "# Studio guide",
  "",
  "| Section | What's in it |",
  "| --- | --- |",
  "| [Getting started](#getting-started) | Install with `pnpm install`, **once** |",
  "| [Shots & takes](#shots--takes) | How a take is named |",
  "| [Handing over](#handing-over) | See [the sheet](sheet.md) and [the brand voice][voice] |",
  "",
  'Start at [Getting started](#getting-started), or read [the *whole* story](https://example.com/story "The story").',
  "",
  "## Getting started",
  "",
  ...Array.from(
    { length: 24 },
    (_, step) => `${step + 1}. Step ${step + 1} of setting the studio up.`,
  ),
  "",
  "## Shots & takes",
  "",
  "Every take goes in [the sheet](sheet.md). The web's own: <https://example.com/takes>.",
  "",
  ...Array.from({ length: 24 }, (_, take) => `- Take ${take + 1}`),
  "",
  "## Handing over",
  "",
  "Write to [the studio](mailto:studio@example.com), or go [nowhere](#nowhere).",
  "",
  "[voice]: ../docs/brand-voice.md 'How the studio sounds'",
]

export const markdownSamples = {
  linked: sample(sheetSky, {
    name: "guide.md",
    id: "studio-guide",
    detail: "Markdown, with links",
    lines: guide,
  }),
  shown: sample(sheetSky),
  // Its pictures come a moment apart: each shows its words faintly until it's in.
  slow: sample(sheetSky, { delay: 900, name: "slow-sheet.md", id: "studio-sheet-slow" }),
}
