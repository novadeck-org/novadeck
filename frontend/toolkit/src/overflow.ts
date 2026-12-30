import { useLayoutEffect, useState } from "react"

/**
 * Whether an element holds more than it shows, so it scrolls: only then is it made a Tab stop, for
 * the keyboard to scroll it. The setter goes on the element's `ref`. Read again as the element's
 * size changes, and as its owner draws it again, as with other content.
 */
export const useOverflow = (): readonly [(element: HTMLElement | null) => void, boolean] => {
  const [element, setElement] = useState<HTMLElement | null>(null)
  const [scrolls, setScrolls] = useState(false)
  // After every draw: other content can overflow an element that keeps its size.
  useLayoutEffect(() => {
    if (!element) return undefined
    const measure = (): void => setScrolls(element.scrollHeight > element.clientHeight)
    measure()
    if (typeof ResizeObserver === "undefined") return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  })
  return [setElement, scrolls]
}
