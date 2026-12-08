import { useEffect, useState } from "react"

// A pairing link as a QR code a phone's camera reads: dark modules on white in every theme, with
// the quiet margin scanners need. The encoder loads when a code first shows, so the app's own
// bundle doesn't carry it.

// The path that draws each dark module as a 1×1 square, row by row.
export const qrPath = (modules: readonly (readonly boolean[])[]): string => {
  let path = ""
  modules.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) path += `M${x} ${y}h1v1h-1z`
    }),
  )
  return path
}

export const TunnelQr = ({
  url,
  label,
}: {
  readonly url: string
  // What the code is, for the person who can't see it.
  readonly label: string
}): React.JSX.Element => {
  const [modules, setModules] = useState<readonly (readonly boolean[])[] | null>(null)
  useEffect(() => {
    let live = true
    import("uqr").then(
      ({ encode }) => {
        if (live) setModules(encode(url, { ecc: "M", border: 0 }).data)
      },
      // Where the encoder doesn't load, the link beside it still pairs.
      () => {},
    )
    return () => {
      live = false
    }
  }, [url])
  const size = modules?.length ?? 0
  return (
    <div className="tunnel-qr" data-ready={modules !== null || undefined}>
      {modules && (
        <svg
          role="img"
          aria-label={label}
          // The four modules of white around it that scanners need.
          viewBox={`-4 -4 ${size + 8} ${size + 8}`}
          shapeRendering="crispEdges"
        >
          <rect x={-4} y={-4} width={size + 8} height={size + 8} fill="#fff" />
          <path d={qrPath(modules)} fill="#000" />
        </svg>
      )}
    </div>
  )
}
