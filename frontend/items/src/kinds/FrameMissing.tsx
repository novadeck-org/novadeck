import { useEffect, useMemo } from "react"

// A file whose viewer runs in the frame page the relay serves, on a relay without this release's
// frame (architecture/tunnel-design.md, §6: an old self-hosted relay). Nothing here can show it,
// so the pane says the relay needs an update, and offers the file as it is, by its own name.
export const FrameMissing = ({
  name,
  bytes,
}: {
  readonly name: string
  readonly bytes: Blob
}): React.JSX.Element => {
  const url = useMemo(() => URL.createObjectURL(bytes), [bytes])
  useEffect(() => () => URL.revokeObjectURL(url), [url])
  return (
    <div className="artifact-unavailable" data-reason="relay-outdated">
      <p>This relay needs an update to show {name} here. You can download it instead.</p>
      <div className="artifact-unavailable-actions">
        <a className="artifact-open" href={url} download={name}>
          Download
        </a>
      </div>
    </div>
  )
}
