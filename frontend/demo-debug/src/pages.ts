import type { Backend } from "@novadeck/core/port"
import { htmlSamples, stripAgain } from "@novadeck/demo/showcase/html-samples"
import { markdownSamples, sheetAgain } from "@novadeck/demo/showcase/markdown-samples"
import { isShowcase } from "@novadeck/demo/showcase/simulation"
import { terminalOf } from "@novadeck/demo/workspace"

import type { DemoAction, DemoActionGroup } from "./types"

// What the pane can be in for an HTML file, shown on the selected terminal's bar as an agent's
// `show` would: each action shows a sample page of its own, drawn as a page in a sandboxed frame
// with the stylesheet and pictures beside it, or why it isn't; the last rewrites the strip's
// stylesheet, as an agent iterating on it would, so the page has another ground. And a Markdown
// file with pictures, drawn in place as a document, whose first picture can be saved again.
export const pageGroups = (companions: Backend["companions"]): readonly DemoActionGroup[] => {
  if (!companions || !isShowcase(companions)) return []
  const show =
    (sample: Parameters<typeof companions.present>[2]): DemoAction["run"] =>
    ({ selected, workspace, note }) => {
      const key = selected()
      if (!key) return note("Select a terminal first.")
      companions.present(key, terminalOf(workspace(), key)?.handle ?? "", sample)
    }
  // How many times the strip's stylesheet was rewritten: each a stamp of its own, on the next ground.
  let rewrites = 0
  // How many times the sheet's first picture was saved again: each a stamp of its own, another sky.
  let resaves = 0
  const skies = ["#f1d3a1", "#c9e4c5", "#e8c9bf", "#bfd8e8"]
  const grounds = ["#dfe9f3", "#e5efe0", "#f1e0e8", "#f6f1e7"]
  return [
    {
      section: "Agents",
      title: "Web page",
      actions: [
        {
          label: "Show a web page",
          hint: "The pane opens strip.html drawn as a page: a cream three-panel comic strip, its stylesheet and pictures read from beside it, with a Show source switch in the pane's row",
          run: show(htmlSamples.shown),
        },
        {
          label: "Show a web page that loads slowly",
          hint: "The pane opens slow-strip.html blank and busy for about 1 s while its stylesheet and pictures are read, then draws the strip",
          run: show(htmlSamples.slow),
        },
        {
          label: "Show a web page whose files are missing",
          hint: "The pane opens bare-strip.html drawn plain: its stylesheet and pictures aren't beside it, so it has no styles and no pictures",
          run: show(htmlSamples.bare),
        },
        {
          label: "Show a web page with no styles",
          hint: "The pane opens hello.html, a heading and a line on white, as a browser draws a bare page",
          run: show(htmlSamples.plain),
        },
        {
          label: "Show a web page too long to draw",
          hint: "The pane opens long-strip.html on its source, with a line above it saying the page is too long to draw",
          run: show(htmlSamples.long),
        },
        {
          label: "Rewrite the page's stylesheet",
          hint: "strip.css is written again with another ground for the page: the pane draws the strip again on it, as it does when an agent saves a stylesheet",
          run: (context) => {
            rewrites += 1
            return show(
              stripAgain(`rewritten-${rewrites}`, grounds[(rewrites - 1) % grounds.length]!),
            )(context)
          },
        },
        {
          label: "Stop the page viewer",
          hint: "The page showing in the pane says The page viewer stopped., as when its frame loads another page than its own",
          // The frame sent elsewhere, as only a script in it could do.
          run: ({ note }) => {
            const frames = [...document.querySelectorAll<HTMLIFrameElement>("iframe.html-frame")]
            if (frames.length === 0) return note("Show a web page first.")
            for (const frame of frames) frame.src = "about:blank"
          },
        },
      ],
    },
    {
      section: "Agents",
      title: "Markdown document",
      actions: [
        {
          label: "Show a Markdown file with pictures",
          hint: "The pane opens sheet.md as a document: three panels side by side under X1, a sun read by an absolute path, and two pictures that show their words in a dashed frame (one on the web, one not saved)",
          run: show(markdownSamples.shown),
        },
        {
          label: "Show a Markdown file with links",
          hint: "The pane opens guide.md: links read as their words, underlined, in the text and in the table, whose other cells show bold and code. One to a section scrolls there, the brand voice opens in its tab, the sheet says it couldn't be opened until it has been shown, and the mail address reads as plain words",
          run: show(markdownSamples.linked),
        },
        {
          label: "Show a Markdown file whose pictures load slowly",
          hint: "The pane opens slow-sheet.md with each picture's words showing faintly for about 1 s while it's read, then the pictures",
          run: show(markdownSamples.slow),
        },
        {
          label: "Save the sheet's first picture again",
          hint: "X1/load.svg is written again with another sky: the pane draws that picture again in place, the others stay, as when an agent saves a screenshot again",
          run: (context) => {
            resaves += 1
            return show(sheetAgain(`resaved-${resaves}`, skies[(resaves - 1) % skies.length]!))(
              context,
            )
          },
        },
      ],
    },
  ]
}
