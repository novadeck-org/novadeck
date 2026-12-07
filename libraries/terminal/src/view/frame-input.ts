// Which element around a screen's container takes its drags and wheel turns: the frame the owner
// draws around it (`selector`, as `[data-terminal-content]`), padding and all, or the container
// alone where none holds it. The owner may move the container into another frame without placing
// it again, as the UI does when a companion pane remounts the terminal's content, so the frame is
// found again wherever the screen is placed, as its size changes, and as a press or a wheel
// reaches the container, before that event reaches the frame.

// Takes input over `frame` until the returned undo.
export type TakeInput = (frame: HTMLElement) => () => void

export type FrameInput = {
  // Finds the frame again, and moves the input to it where it changed.
  readonly reframe: () => void
  readonly dispose: () => void
}

export const frameInput = (
  container: HTMLElement,
  selector: string | undefined,
  take: TakeInput,
): FrameInput => {
  const frameOf = (): HTMLElement => {
    const around = selector === undefined ? null : container.closest(selector)
    return around instanceof HTMLElement ? around : container
  }
  let framed = { frame: container as HTMLElement, undo: take(container) }
  const reframe = (): void => {
    const frame = frameOf()
    if (frame === framed.frame) return
    framed.undo()
    framed = { frame, undo: take(frame) }
  }
  // The frame's listeners are found as the event reaches it, after the container's capture.
  const early = ["touchstart", "wheel", "pointerdown"] as const
  for (const type of early)
    container.addEventListener(type, reframe, { capture: true, passive: true })
  reframe()
  return {
    reframe,
    dispose: () => {
      for (const type of early) container.removeEventListener(type, reframe, { capture: true })
      framed.undo()
    },
  }
}
