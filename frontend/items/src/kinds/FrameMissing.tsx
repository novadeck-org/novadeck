// A file whose viewer runs in the frame page the relay serves, on a relay without this release's
// frame (architecture/tunnel-design.md, §6: an old self-hosted relay). Nothing here can show it,
// so the pane says the relay needs an update, and offers the file as it is, by its own name, with
// any files beside it the viewer would have read (a model's textures, say).
export const FrameMissing = ({
  name,
  files,
}: {
  readonly name: string
  readonly files: readonly { readonly name: string; readonly bytes: Blob }[]
}): React.JSX.Element => (
  <div className="artifact-unavailable" data-reason="relay-outdated">
    <p>This relay needs an update to show {name} here. You can download it instead.</p>
    <div className="artifact-unavailable-actions">
      {files.map((file) => (
        <button
          key={file.name}
          type="button"
          className="artifact-open"
          onClick={() => save(file.name, file.bytes)}
        >
          {files.length > 1 ? file.name : "Download"}
        </button>
      ))}
    </div>
  </div>
)

// How long a download's address lives: past the browser's start of the download.
const keepMs = 60_000

// The file saved by its own name, from an address made for the press, let go of once it's taken.
const save = (name: string, bytes: Blob): void => {
  const url = URL.createObjectURL(bytes)
  const link = document.createElement("a")
  link.href = url
  link.download = name.split("/").pop() ?? name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), keepMs)
}
