import type { FileContent } from "@novadeck/core/items"
import { createKept, type Kept, type ViewerState } from "@novadeck/viewers"
import { outline } from "@novadeck/viewers/text"
import { useMemo, useRef, useState } from "react"

import type { MarkdownEditorHandle, PictureSource } from "../../document/editor/MarkdownEditor"
import { MarkdownDocument } from "../../document/MarkdownDocument"
import type { OpenBeside, ReadBeside } from "./previews"

// Where each file's editor was left, by the item showing it, with the file it showed: the
// same item shown another file, as the project window's is when the person opens one, opens
// that one at its top, as the code viewer does. Apart from the plans', so browsing files
// never pushes a plan's history out.
const savedFiles = createKept<{ readonly path: string; readonly state: ViewerState }>(12)

// The files' store as an editor showing `path` keeps it.
const keptFor = (path: string): Kept<ViewerState> => ({
  get: (id) => {
    const saved = savedFiles.get(id)
    return saved?.path === path ? saved.state : undefined
  },
  keep: (id, state) => savedFiles.keep(id, { path, state }),
})

// A Markdown file the agent showed, as a document, read-only: formatted, with its outline and
// the pictures it shows, which the backend reads from where the file names them (`beside`).
// It's the agent's file, not something to edit or note. A link to another file opens it
// (`openBeside`), and says so where it can't.
export const DocumentViewer = ({
  id,
  name,
  content,
  beside,
  openBeside,
}: {
  // The item showing it, whose editor opens again as it was left, while it shows this file.
  id: string
  // The item's name, which labels the document: it reads as the file.
  name: string
  content: FileContent
  // Reads a picture the file shows; absent where the backend can't, when they read as text.
  beside?: ReadBeside | undefined
  openBeside?: OpenBeside | undefined
}): React.JSX.Element => {
  const editor = useRef<MarkdownEditorHandle | null>(null)
  const kept = useMemo(() => keptFor(content.path), [content.path])
  // Each load of the file reads its pictures again: the backend loads it again as one changes.
  const pictures = useMemo(
    (): PictureSource | undefined => beside && { read: beside, loaded: content },
    [beside, content],
  )
  const text = content.lines.join("\n")
  const headings = outline(text)
  // The file a link couldn't open, until the next link pressed or another file shown.
  const [problem, setProblem] = useState<{ readonly path: string; readonly name: string }>()
  return (
    <div className="pane-reader artifact-document">
      {problem?.path === content.path && (
        <div className="pane-notice" data-tone="danger" role="alert">
          <p>{problem.name} couldn't be opened.</p>
        </div>
      )}
      <div className="pane-reader-body" data-outline={headings.length > 0}>
        {headings.length > 0 && (
          <nav className="spine" aria-label="Document outline">
            <p className="spine-label">Contents</p>
            <ul className="spine-context">
              {headings.map((heading) => (
                <li key={heading.at}>
                  <button onClick={() => editor.current?.jumpTo(heading.at)}>
                    <span>{heading.text}</span>
                  </button>
                </li>
              ))}
            </ul>
          </nav>
        )}
        <div className="pane-document-scroll">
          <MarkdownDocument
            id={id}
            kept={kept}
            readOnly
            text={text}
            label={name}
            pictures={pictures}
            onOpenFile={
              openBeside &&
              ((linked) => {
                setProblem(undefined)
                openBeside(linked).catch(() => setProblem({ path: content.path, name: linked }))
              })
            }
            onReady={(handle) => {
              editor.current = handle
            }}
          />
          {content.truncated && (
            <p className="artifact-cut">It's long, so only its start is shown.</p>
          )}
        </div>
      </div>
    </div>
  )
}
