import type { ImageContent, Item, UnavailableReason } from "@novadeck/core/items"
import { mountImage } from "@novadeck/viewers/image"
import { useEffect, useMemo, useState } from "react"

import { Unavailable, type ArtifactBodyProps } from "../../ArtifactViewer"
import { loadParts } from "../../parts/load"
import { useRevealed } from "../../store/use-item-store"
import { useViewerSlot } from "../../ViewerSlot"
import { loadingText } from "../video/format"
import { imagePreview, imageStill, maxStillBytes } from "./preview"

// Another file under the item opens fitted, not at the last one's zoom.
const Picture = ({ item, src }: { item: Item; src: string }) => {
  const content = useMemo(() => ({ src, alt: item.name }), [src, item.name])
  const { ref } = useViewerSlot(mountImage, {
    id: `${item.id}\n${item.path}`,
    content,
    label: item.name,
  })
  return <div ref={ref} className="artifact-image" />
}

type Props = Omit<ArtifactBodyProps<"image">, "trouble">
type Parts = Exclude<ImageContent, { src: string }>
type Read = { src: string } | { loaded: number } | { problem: UnavailableReason | "failed" }

// An image in parts, only read while shown, for the stamp its content named. A newer
// stamp starts another read, dropping the old bytes and any decoder still working.
const Streamed = ({
  item,
  stamp,
  itemStore,
  target,
  content: { size, mime },
  thumb,
}: Props & { content: Parts; thumb: boolean }) => {
  const { part } = itemStore
  const reveal = useRevealed(itemStore, item)
  const [read, setRead] = useState<Read>({ loaded: 0 })
  const { id } = item
  const { projectId, workspaceSessionId } = target
  useEffect(() => {
    if (!part) return
    const stop = new AbortController()
    const { signal } = stop
    let url: string | undefined
    const load = async () => {
      const result = await loadParts({
        read: (offset) => part({ projectId, workspaceSessionId }, id, { stamp, offset, reveal }),
        size,
        mime,
        signal,
        progress: (loaded) => setRead({ loaded }),
      })
      if (signal.aborted || result.state === "changed" || result.state === "stopped") return
      if (result.state !== "ready") {
        setRead({ problem: result.state === "failed" ? "failed" : result.reason })
        return
      }
      const picture = thumb
        ? (await imageStill(result.blob, signal))?.blob
        : await imagePreview(result.blob, signal)
      if (signal.aborted) return
      if (!picture) return setRead({ problem: "failed" })
      url = URL.createObjectURL(picture)
      setRead({ src: url })
    }
    void load().catch(() => {
      if (!signal.aborted) setRead({ problem: "failed" })
    })
    return () => {
      stop.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [part, projectId, workspaceSessionId, id, stamp, reveal, size, mime, thumb])
  if ("src" in read)
    return thumb ? <img src={read.src} alt="" /> : <Picture item={item} src={read.src} />
  if (thumb) return null
  if (!part || "problem" in read) {
    if ("problem" in read && read.problem !== "failed")
      return (
        <Unavailable
          item={item}
          reason={read.problem}
          size={size}
          onReveal={() => itemStore.reveal(id, item.path)}
        />
      )
    return (
      <div className="artifact-status" role="alert">
        {item.name} couldn't be previewed.
      </div>
    )
  }
  return (
    <div className="artifact-status" role="status">
      {read.loaded < size ? loadingText(read.loaded, size) : "Decoding image…"}
    </div>
  )
}

const ImageBody = (props: Props & { thumb: boolean }) => {
  const { item, content, stamp, thumb } = props
  if ("src" in content)
    return thumb ? <img src={content.src} alt="" /> : <Picture item={item} src={content.src} />
  if (thumb && content.size > maxStillBytes)
    return <span className="peek-held">Open to preview</span>
  return <Streamed {...props} key={`${item.id}\n${item.path}\n${stamp}`} content={content} />
}

export const ImageViewer = (props: ArtifactBodyProps<"image">): React.JSX.Element => (
  <ImageBody {...props} thumb={false} />
)
export const ImageThumb = (props: Props): React.JSX.Element => <ImageBody {...props} thumb />
